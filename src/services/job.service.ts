import type { DbConnection } from '../database/client.js';
import type { JobRepository } from '../database/job.repository.js';
import type {
  FinishScanInput,
  ScanRepository,
  StartScanInput,
} from '../database/scan.repository.js';
import type {
  JobChange,
  JobOpportunity,
  JobRecord,
  NormalizedJobOpportunity,
} from '../domain/job.js';
import { ComparisonService } from './comparison.service.js';

export const PENDING_UNAVAILABLE_REASON =
  'Vaga ficou indisponível antes do envio da notificação.';

/**
 * Lançado quando um lote com itens brutos não produz nenhuma vaga válida após
 * a normalização. Nesse caso o resultado é rejeitado como erro de extração,
 * pois tratá-lo como "zero vagas" marcaria indevidamente as vagas ativas como
 * indisponíveis.
 */
export class NoValidJobsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoValidJobsError';
  }
}

export interface ReconcileInput {
  company: string;
  jobs: readonly JobOpportunity[];
  scannedAt: string;
  /** Primeira leitura concluída da empresa: salva vagas sem notificar. */
  isBaseline: boolean;
}

export interface JobUpdate {
  job: JobRecord;
  changes: JobChange[];
}

export interface ReconcileResult {
  /** Vagas válidas e únicas consideradas na leitura. */
  uniqueJobs: number;
  inserted: JobRecord[];
  updated: JobUpdate[];
  /** Vagas que estavam ativas e não apareceram nesta leitura bem-sucedida. */
  unavailable: JobRecord[];
  /** Pendências de notificação encerradas sem envio por indisponibilidade. */
  pendingResolved: number;
}

/**
 * Aplica uma leitura bem-sucedida sobre o banco em transação. Todas as vagas
 * permanecem disponíveis para auditoria; somente registros classificados como
 * TI e elegíveis por localidade podem entrar na fila de notificações.
 */
export class JobService {
  constructor(
    private readonly db: DbConnection,
    private readonly jobs: JobRepository,
    private readonly scans: ScanRepository,
    private readonly comparison: ComparisonService = new ComparisonService(),
  ) {}

  async reconcileSuccessfulScan(input: ReconcileInput): Promise<ReconcileResult> {
    const { company, scannedAt, isBaseline } = input;
    const normalized = this.comparison.deduplicateJobs(input.jobs);

    if (input.jobs.length > 0 && normalized.length === 0) {
      throw new NoValidJobsError(
        'Nenhuma vaga válida restou após a normalização; o resultado da extração foi rejeitado para não marcar as vagas existentes como indisponíveis.',
      );
    }

    return this.db.transaction(async (tx): Promise<ReconcileResult> => {
      const jobs = this.jobs.withConnection(tx);
      const working: JobRecord[] = await jobs.findByCompany(company);
      const seenIds = new Set<number>();
      const inserted: JobRecord[] = [];
      const updated: JobUpdate[] = [];

      for (const candidate of normalized) {
        const match = this.comparison.findMatch(working, candidate);
        const classification = candidate.classification ?? 'non_IT';
        const category = candidate.category ?? 'Não TI';
        const classificationReason = candidate.classificationReason ?? 'Classificação ausente.';
        const sourceUrl = candidate.sourceUrl ?? null;

        if (!match) {
          const shouldNotify = !isBaseline && classification === 'IT';
          const created = await jobs.insert({
            company,
            sourceUrl,
            title: candidate.title,
            url: candidate.url,
            urlNormalized: candidate.urlNormalized,
            externalId: candidate.externalId ?? null,
            description: candidate.description ?? null,
            location: candidate.location ?? null,
            modality: candidate.modality ?? null,
            contractType: candidate.contractType ?? null,
            category,
            classification,
            classificationReason,
            publishedAt: candidate.publishedAt ?? null,
            firstSeenAt: scannedAt,
            lastSeenAt: scannedAt,
            status: 'active',
            closedAt: null,
            notifiedAt: shouldNotify ? null : scannedAt,
            notificationStatus: shouldNotify ? 'pending' : 'not_required',
            notificationAttempts: 0,
            lastNotificationError: null,
            updatedAt: scannedAt,
          });
          inserted.push(created);
          working.push(created);
          seenIds.add(created.id);
          continue;
        }

        seenIds.add(match.id);
        const effective: NormalizedJobOpportunity = { ...candidate };

        const urlOwner = working.find(
          (job) => job.id !== match.id && job.urlNormalized === candidate.urlNormalized,
        );
        if (urlOwner) {
          effective.url = match.url;
          effective.urlNormalized = match.urlNormalized;
        } else if (
          effective.urlNormalized === match.urlNormalized &&
          effective.url !== match.url
        ) {
          effective.url = match.url;
        }

        if (candidate.externalId !== undefined) {
          const idOwner = working.find(
            (job) => job.id !== match.id && job.externalId === candidate.externalId,
          );
          if (idOwner) {
            if (match.externalId !== null) {
              effective.externalId = match.externalId;
            } else {
              delete effective.externalId;
            }
          }
        }

        const changes = this.comparison.detectChanges(match, effective);
        const nextExternalId = effective.externalId ?? match.externalId;
        const nextDescription = effective.description ?? match.description;
        const nextLocation = effective.location ?? match.location;
        const nextModality = effective.modality ?? match.modality;
        const nextContractType = effective.contractType ?? match.contractType;
        const nextPublishedAt = effective.publishedAt ?? match.publishedAt;
        const nextSourceUrl = effective.sourceUrl ?? match.sourceUrl;
        const nextCategory = effective.category ?? match.category;
        const nextClassification = effective.classification ?? match.classification;
        const nextClassificationReason =
          effective.classificationReason ?? match.classificationReason;

        let notificationStatus = match.notificationStatus;
        let notifiedAt = match.notifiedAt;
        const hasLegacyUnclassifiedRow = match.classificationReason === null;
        if (nextClassification !== 'IT') {
          if (notificationStatus === 'pending' || notificationStatus === 'failed') {
            notificationStatus = 'not_required';
            notifiedAt ??= scannedAt;
          }
        } else if (hasLegacyUnclassifiedRow) {
          // Não anunciar em lote os registros anteriores à implantação do filtro.
          if (notificationStatus === 'pending' || notificationStatus === 'failed') {
            notificationStatus = 'not_required';
            notifiedAt ??= scannedAt;
          }
        } else if (
          !isBaseline &&
          match.classification !== 'IT' &&
          match.notificationAttempts === 0 &&
          notificationStatus !== 'sent'
        ) {
          notificationStatus = 'pending';
          notifiedAt = null;
        }

        await jobs.updateSeen({
          id: match.id,
          sourceUrl: nextSourceUrl,
          title: effective.title,
          url: effective.url,
          urlNormalized: effective.urlNormalized,
          externalId: nextExternalId,
          description: nextDescription,
          location: nextLocation,
          modality: nextModality,
          contractType: nextContractType,
          category: nextCategory,
          classification: nextClassification,
          classificationReason: nextClassificationReason,
          publishedAt: nextPublishedAt,
          lastSeenAt: scannedAt,
          updatedAt: scannedAt,
        });

        // Persistência do estado de notificação fica separada para preservar
        // contagem de tentativas e o histórico já enviado.
        if (
          notificationStatus !== match.notificationStatus ||
          notifiedAt !== match.notifiedAt
        ) {
          await tx.query(
            `UPDATE jobs SET notification_status = $2, notified_at = $3,
               last_notification_error = CASE WHEN $2 = 'not_required' THEN NULL ELSE last_notification_error END
             WHERE id = $1`,
            [match.id, notificationStatus, notifiedAt],
          );
        }

        const refreshed: JobRecord = {
          ...match,
          sourceUrl: nextSourceUrl,
          title: effective.title,
          url: effective.url,
          urlNormalized: effective.urlNormalized,
          externalId: nextExternalId,
          description: nextDescription,
          location: nextLocation,
          modality: nextModality,
          contractType: nextContractType,
          category: nextCategory,
          classification: nextClassification,
          classificationReason: nextClassificationReason,
          publishedAt: nextPublishedAt,
          lastSeenAt: scannedAt,
          updatedAt: scannedAt,
          status: 'active',
          closedAt: null,
          notificationStatus,
          notifiedAt,
        };

        const index = working.findIndex((job) => job.id === match.id);
        if (index >= 0) working[index] = refreshed;
        if (changes.length > 0) updated.push({ job: refreshed, changes });
      }

      const unavailable: JobRecord[] = [];
      for (const job of working) {
        if (job.status === 'active' && !seenIds.has(job.id)) {
          await jobs.markUnavailable(job.id, scannedAt);
          unavailable.push({
            ...job,
            status: 'unavailable',
            closedAt: scannedAt,
            updatedAt: scannedAt,
          });
        }
      }

      const pendingResolved = await jobs.resolvePendingForUnavailable(
        company,
        scannedAt,
        PENDING_UNAVAILABLE_REASON,
      );

      return {
        uniqueJobs: normalized.length,
        inserted,
        updated,
        unavailable,
        pendingResolved,
      };
    });
  }

  hasCompletedScan(company: string): Promise<boolean> {
    return this.scans.hasCompletedScan(company);
  }

  startScan(input: StartScanInput): Promise<number> {
    return this.scans.start(input);
  }

  finishScan(input: FinishScanInput): Promise<void> {
    return this.scans.finish(input);
  }

  failStaleRunningScans(now: string): Promise<number> {
    return this.scans.failStaleRunning(now);
  }

  getPendingNotifications(company: string): Promise<JobRecord[]> {
    return this.jobs.getPendingNotifications(company);
  }

  markNotified(id: number, at: string): Promise<void> {
    return this.jobs.markNotified(id, at);
  }

  markNotificationFailed(id: number, at: string, errorMessage: string): Promise<void> {
    return this.jobs.markNotificationFailed(id, at, errorMessage);
  }
}
