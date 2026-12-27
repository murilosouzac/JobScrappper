import type { ScanStatus } from '../domain/job.js';
import { ScrapeError } from '../scrapers/errors.js';
import type { JobScraper, ScrapeResult } from '../scrapers/scraper.interface.js';
import type { Logger } from '../utils/logger.js';
import { classifyJobOpportunity } from './it-classifier.service.js';
import {
  NoValidJobsError,
  type JobService,
  type ReconcileResult,
} from './job.service.js';
import type { NotificationService } from './notification.service.js';

export type ScanResultStatus = Exclude<ScanStatus, 'running'> | 'skipped';

export interface ScanSummary {
  scanId: number | null;
  status: ScanResultStatus;
  jobsFound: number;
  newJobs: number;
  jobsInserted: number;
  /** Notificações despachadas (Telegram ou fallback de log). */
  notificationsSent: number;
  notificationErrors: number;
  errorMessage: string | null;
  reconciliation: ReconcileResult | null;
}

export interface ScanServiceOptions {
  scraper: JobScraper;
  jobs: JobService;
  notifications: NotificationService;
  logger: Logger;
  now?: () => Date;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function classifyScrapeFailure(error: unknown): {
  scrapeError: ScrapeError;
  status: 'error' | 'extraction_error';
  logMessage: string;
} {
  const scrapeError =
    error instanceof ScrapeError
      ? error
      : new ScrapeError('network', describeError(error), {
          cause: error,
          stage: 'load',
        });

  const isExtractionError =
    scrapeError.kind === 'extraction' ||
    scrapeError.stage === 'structure' ||
    scrapeError.stage === 'extract';

  if (!isExtractionError) {
    return {
      scrapeError,
      status: 'error',
      logMessage: `Falha ao carregar página: ${scrapeError.message}`,
    };
  }

  if (scrapeError.stage === 'structure') {
    const logMessage = scrapeError.message.startsWith(
      'Estrutura da página não identificada',
    )
      ? scrapeError.message
      : `Estrutura da página não identificada: ${scrapeError.message}`;
    return { scrapeError, status: 'extraction_error', logMessage };
  }

  const logMessage = scrapeError.message.startsWith('Erro de extração')
    ? scrapeError.message
    : `Erro de extração: ${scrapeError.message}`;
  return { scrapeError, status: 'extraction_error', logMessage };
}

/**
 * Orquestra uma verificação completa:
 *  1. adquire lock lógico (sem execuções simultâneas);
 *  2. registra o início em `scan_runs`;
 *  3. consulta o scraper; falhas são registradas sem tocar em vagas;
 *  4. reconcilia as vagas em transação (baseline/novas/atualizadas/indisponíveis);
 *  5. envia notificações pendentes (retry automático na próxima consulta);
 *  6. encerra o registro da execução com o resultado final.
 */
export class ScanService {
  private readonly scraper: JobScraper;
  private readonly jobs: JobService;
  private readonly notifications: NotificationService;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private running = false;

  constructor(options: ScanServiceOptions) {
    this.scraper = options.scraper;
    this.jobs = options.jobs;
    this.notifications = options.notifications;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  isRunning(): boolean {
    return this.running;
  }

  async runScan(trigger = 'manual'): Promise<ScanSummary> {
    if (this.running) {
      this.logger.warn('Verificação ignorada: já existe uma consulta em andamento.', {
        trigger,
      });
      return {
        scanId: null,
        status: 'skipped',
        jobsFound: 0,
        newJobs: 0,
        jobsInserted: 0,
        notificationsSent: 0,
        notificationErrors: 0,
        errorMessage: null,
        reconciliation: null,
      };
    }

    this.running = true;
    try {
      return await this.executeScan(trigger);
    } finally {
      this.running = false;
    }
  }

  private async executeScan(trigger: string): Promise<ScanSummary> {
    const company = this.scraper.company;
    const isBaseline = !await this.jobs.hasCompletedScan(company);
    const scanId = await this.jobs.startScan({
      company,
      startedAt: this.now().toISOString(),
    });

    this.logger.info(`Consultando ${company}.`, {
      company,
      scanId,
      trigger,
      baseline: isBaseline,
    });

    // ---------------------------------------------------------------------
    // 1. Consulta ao site. Qualquer falha encerra a execução sem tocar em vagas.
    // ---------------------------------------------------------------------
    let scrapeResult: ScrapeResult;
    try {
      scrapeResult = await this.scraper.scrape();
    } catch (error) {
      const { scrapeError, status, logMessage } = classifyScrapeFailure(error);

      await this.finishFailedScan(scanId, isBaseline, status, scrapeError.message);

      this.logger.error(logMessage, {
        company,
        scanId,
        kind: scrapeError.kind,
        ...(scrapeError.stage !== undefined ? { stage: scrapeError.stage } : {}),
        ...(scrapeError.code !== undefined ? { code: scrapeError.code } : {}),
      });
      this.logger.warn('As vagas existentes não foram alteradas por causa da falha.', {
        company,
        scanId,
      });

      return {
        scanId,
        status,
        jobsFound: 0,
        newJobs: 0,
        jobsInserted: 0,
        notificationsSent: 0,
        notificationErrors: 0,
        errorMessage: scrapeError.message,
        reconciliation: null,
      };
    }

    const classifiedJobs = scrapeResult.jobs.map((job) => {
      const result = classifyJobOpportunity(job);
      return {
        ...job,
        classification: result.classification,
        category:
          result.classification === 'IT'
            ? result.category
            : (job.category ?? result.category),
        classificationReason: result.reason,
      };
    });
    const eligibleJobs = classifiedJobs.filter((job) => job.classification === 'IT').length;

    if (scrapeResult.jobs.length === 0) {
      this.logger.info('Página sem vagas: nenhuma vaga encontrada.', {
        company,
        scanId,
        source: scrapeResult.source,
        pageState: scrapeResult.pageState,
        cardsFound: scrapeResult.cardsFound,
        eligibleITJobs: 0,
      });
    } else {
      this.logger.info(
        `${scrapeResult.jobs.length} vaga(s) encontrada(s); ${eligibleJobs} elegível(is) para notificação de TI em Toledo/PR ou remoto.`,
        { company, scanId, source: scrapeResult.source, cardsFound: scrapeResult.cardsFound, eligibleITJobs: eligibleJobs },
      );
    }

    // ---------------------------------------------------------------------
    // 2. Persistência transacional do resultado.
    // ---------------------------------------------------------------------
    const scannedAt = this.now().toISOString();
    let reconciliation: ReconcileResult;
    try {
      reconciliation = await this.jobs.reconcileSuccessfulScan({
        company,
        jobs: classifiedJobs,
        scannedAt,
        isBaseline,
      });
    } catch (error) {
      const message = describeError(error);
      const status: ScanResultStatus =
        error instanceof NoValidJobsError ? 'extraction_error' : 'error';

      await this.finishFailedScan(scanId, isBaseline, status, message);
      const prefix =
        status === 'extraction_error'
          ? 'Erro de extração'
          : 'Falha ao salvar o resultado da consulta';
      this.logger.error(`${prefix}: ${message}`, { company, scanId });
      this.logger.warn('As vagas existentes não foram alteradas por causa da falha.', {
        company,
        scanId,
      });

      return {
        scanId,
        status,
        jobsFound: 0,
        newJobs: 0,
        jobsInserted: 0,
        notificationsSent: 0,
        notificationErrors: 0,
        errorMessage: message,
        reconciliation: null,
      };
    }

    const jobsInserted = reconciliation.inserted.length;
    const newJobs = isBaseline ? 0 : jobsInserted;

    for (const insertedJob of reconciliation.inserted) {
      if (!isBaseline) {
        this.logger.info(`Nova vaga encontrada: ${insertedJob.title}`, {
          company,
          scanId,
          jobId: insertedJob.id,
          url: insertedJob.url,
          externalId: insertedJob.externalId,
        });
      }
      this.logger.info(`Vaga salva: ${insertedJob.title}`, {
        company,
        scanId,
        jobId: insertedJob.id,
        url: insertedJob.url,
        externalId: insertedJob.externalId,
        baseline: isBaseline,
      });
    }

    if (isBaseline) {
      this.logger.info(
        `Primeira leitura concluída: ${jobsInserted} vaga(s) registrada(s) como baseline; nenhuma notificação foi enviada.`,
        {
          company,
          scanId,
          baselineJobs: jobsInserted,
          jobsUpdated: reconciliation.updated.length,
          jobsUnavailable: reconciliation.unavailable.length,
        },
      );
    } else {
      this.logger.info(`${jobsInserted} nova(s) oportunidade(s) identificada(s).`, {
        company,
        scanId,
        newJobs,
        jobsUpdated: reconciliation.updated.length,
        jobsUnavailable: reconciliation.unavailable.length,
        pendingResolved: reconciliation.pendingResolved,
      });
    }

    for (const update of reconciliation.updated) {
      this.logger.debug('Vaga existente atualizada.', {
        company,
        jobId: update.job.id,
        title: update.job.title,
        changes: update.changes,
      });
    }

    if (reconciliation.unavailable.length > 0) {
      this.logger.info(
        `${reconciliation.unavailable.length} vaga(s) marcada(s) como indisponível.`,
        {
          company,
          scanId,
          jobIds: reconciliation.unavailable.map((job) => job.id),
          titles: reconciliation.unavailable.map((job) => job.title),
        },
      );
    }

    if (reconciliation.pendingResolved > 0) {
      this.logger.info(
        'Notificação pendente resolvida sem envio porque a vaga ficou indisponível.',
        { company, scanId, pendingResolved: reconciliation.pendingResolved },
      );
    }

    // ---------------------------------------------------------------------
    // 3. Notificações. Na baseline não há pendências; nas demais, cada falha
    //    mantém a vaga pendente para nova tentativa na próxima verificação.
    // ---------------------------------------------------------------------
    let notificationsSent = 0;
    let notificationErrors = 0;
    let notificationsPending = 0;

    if (!isBaseline) {
      const pending = await this.jobs.getPendingNotifications(company);
      for (const job of pending) {
        try {
          const result = await this.notifications.notifyNewJob(job, job.firstSeenAt);
          if (result.channel === 'telegram') {
            // Só marca como enviada após confirmação da Bot API do Telegram.
            await this.jobs.markNotified(job.id, this.now().toISOString());
            notificationsSent += 1;
          } else {
            // Sem Telegram configurado a notificação continua pendente para
            // que possa ser enviada quando o canal for configurado.
            notificationsPending += 1;
          }
        } catch (error) {
          notificationErrors += 1;
          const reason = describeError(error);
          await this.jobs.markNotificationFailed(job.id, this.now().toISOString(), reason);
          this.logger.warn(
            'Notificação permanece pendente e será tentada novamente na próxima verificação.',
            { company, scanId, jobId: job.id, reason },
          );
        }
      }
      if (notificationsPending > 0) {
        this.logger.info(
          'Notificações mantidas pendentes porque o Telegram não está configurado.',
          { company, scanId, pending: notificationsPending },
        );
      }
    }

    // ---------------------------------------------------------------------
    // 4. Fechamento do registro da execução.
    // ---------------------------------------------------------------------
    const status: ScanResultStatus =
      reconciliation.uniqueJobs > 0 ? 'success' : 'empty';
    const jobsFound = reconciliation.uniqueJobs;

    await this.jobs.finishScan({
      id: scanId,
      finishedAt: this.now().toISOString(),
      status,
      jobsFound,
      newJobs,
      jobsInserted,
      isBaseline,
      notificationErrors,
      errorMessage: null,
    });

    this.logger.info(
      notificationErrors > 0
        ? 'Verificação concluída com falhas de notificação.'
        : 'Verificação concluída.',
      {
        company,
        scanId,
        status,
        jobsFound,
        newJobs,
        jobsInserted,
        notificationsSent,
        notificationsPending,
        notificationErrors,
        baseline: isBaseline,
      },
    );

    return {
      scanId,
      status,
      jobsFound,
      newJobs,
      jobsInserted,
      notificationsSent,
      notificationErrors,
      errorMessage: null,
      reconciliation,
    };
  }

  /**
   * Falhas nunca viram baseline: `is_baseline` fica falso e o status é `error`
   * ou `extraction_error`. Nenhuma vaga é alterada.
   */
  private async finishFailedScan(
    scanId: number,
    _isBaseline: boolean,
    status: 'error' | 'extraction_error',
    errorMessage: string,
  ): Promise<void> {
    await this.jobs.finishScan({
      id: scanId,
      finishedAt: this.now().toISOString(),
      status,
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      isBaseline: false,
      notificationErrors: 0,
      errorMessage,
    });
  }
}
