import { config as loadDotenv } from 'dotenv';
import { loadConfig, type AppConfig } from './config/env.js';
import { openDatabase, type DbConnection } from './database/client.js';
import { JobRepository } from './database/job.repository.js';
import { ScanRepository } from './database/scan.repository.js';
import { TelegramClient, type TelegramSender } from './notifications/telegram.js';
import { Scheduler } from './scheduler/scheduler.js';
import { resolveEnabledScrapers } from './scrapers/registry.js';
import { ComparisonService } from './services/comparison.service.js';
import { JobService } from './services/job.service.js';
import {
  MultiScanService,
  type MultiScanSummary,
} from './services/multi-scan.service.js';
import { NotificationService } from './services/notification.service.js';
import { createLogger, type Logger } from './utils/logger.js';

// Carrega o .env local, se existir, sem poluir a saída com dicas do dotenv.
loadDotenv({ quiet: true });

function isOnceMode(argv: readonly string[]): boolean {
  return argv.includes('--once');
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function logOnceSummary(logger: Logger, summary: MultiScanSummary): void {
  const payload = {
    totalCompanies: summary.totalCompanies,
    succeededCompanies: summary.succeededCompanies,
    failedCompanies: summary.failedCompanies,
    jobsFound: summary.totalJobsFound,
    newJobs: summary.totalNewJobs,
    notificationsSent: summary.totalNotificationsSent,
    notificationErrors: summary.totalNotificationErrors,
  };

  if (summary.failedCompanies === 0) {
    logger.info('Execução única finalizada.', payload);
    return;
  }

  logger.error('Execução única finalizada com erro em uma ou mais empresas.', {
    ...payload,
    errors: summary.results
      .filter((r) => r.summary.status === 'error' || r.summary.status === 'extraction_error')
      .map((r) => ({ company: r.company, error: r.summary.errorMessage })),
  });
}

async function run(): Promise<number> {
  let config: AppConfig;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    console.error(`[ERROR] ${describeError(error)}`);
    return 1;
  }

  const logger = createLogger(config.logLevel);
  for (const warning of config.warnings) {
    logger.warn(warning);
  }

  let db: DbConnection;
  try {
    db = await openDatabase(config.databaseUrl);
  } catch (error) {
    logger.error(`Falha ao conectar ao banco: ${describeError(error)}`);
    return 1;
  }
  let closed = false;
  const closeDb = async (): Promise<void> => {
    if (!closed) {
      closed = true;
      await db.close();
    }
  };

  try {
    const jobRepository = new JobRepository(db);
    const scanRepository = new ScanRepository(db);
    const jobs = new JobService(
      db,
      jobRepository,
      scanRepository,
      new ComparisonService(),
    );

    const staleScans = await jobs.failStaleRunningScans(new Date().toISOString());
    if (staleScans > 0) {
      logger.warn(
        'Execuções que haviam ficado em andamento após uma interrupção foram marcadas como erro.',
        { staleScans },
      );
    }

    const urlOverrides: Record<string, string> = {};
    if (
      config.hasExplicitTargetUrl &&
      config.enabledCompanies &&
      config.enabledCompanies.length === 1 &&
      config.enabledCompanies[0]
    ) {
      urlOverrides[config.enabledCompanies[0]] = config.targetUrl;
    } else if (config.hasExplicitTargetUrl && !config.enabledCompanies) {
      urlOverrides.fiasul = config.targetUrl;
    }

    const scrapers = resolveEnabledScrapers({
      enabledCompanyIds: config.enabledCompanies,
      context: {
        timeoutMs: config.requestTimeoutMs,
        logger,
        diagnosticsDir: config.diagnosticsDir,
        browserHeadless: config.playwrightHeadless,
        browserCdpUrl: config.browserCdpUrl,
      },
      urlOverrides,
    });

    let telegramSender: TelegramSender | null = null;
    if (config.telegram) {
      telegramSender = new TelegramClient({
        botToken: config.telegram.botToken,
        chatId: config.telegram.chatId,
        timeoutMs: config.requestTimeoutMs,
      });
    }

    const notifications = new NotificationService(
      logger,
      telegramSender,
      config.timezone,
    );
    const multiScanService = new MultiScanService({
      scrapers,
      jobs,
      notifications,
      logger,
    });

    logger.info('JobWatcher iniciado.', {
      nodeEnv: config.nodeEnv,
      companies: scrapers.map((scraper) => scraper.company),
      scanIntervalHours: config.scanIntervalHours,
      timezone: config.timezone,
      diagnosticsDir: config.diagnosticsDir,
      requestTimeoutMs: config.requestTimeoutMs,
      telegram: telegramSender ? 'configurado' : 'desconfigurado',
      mode: isOnceMode(process.argv) ? 'once' : 'continuo',
    });

    if (isOnceMode(process.argv)) {
      const summary = await multiScanService.runAll('manual');
      logOnceSummary(logger, summary);
      return summary.failedCompanies > 0 ? 1 : 0;
    }

    const scheduler = new Scheduler({
      intervalHours: config.scanIntervalHours,
      timezone: config.timezone,
      runOnStart: config.runOnStart,
      logger,
      task: (trigger) => multiScanService.runAll(trigger),
    });

    let shuttingDown = false;
    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      logger.info('Encerrando JobWatcher...', { signal });

      try {
        await scheduler.stop();
      } catch (error) {
        logger.warn('Falha ao encerrar o agendador.', { error: describeError(error) });
      }

      try {
        await closeDb();
      } catch {
        // Banco já fechado: nada a fazer no encerramento.
      }

      process.exit(0);
    };

    process.once('SIGINT', () => void shutdown('SIGINT'));
    process.once('SIGTERM', () => void shutdown('SIGTERM'));

    scheduler.start();

    // Mantém o processo vivo enquanto o agendador estiver ativo. O término
    // acontece pelos sinais tratados acima (SIGINT/SIGTERM).
    return await new Promise<number>(() => undefined);
  } catch (error) {
    logger.error(`Falha fatal: ${describeError(error)}`);
    return 1;
  } finally {
    await closeDb();
  }
}

void run()
  .then((exitCode) => {
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  })
  .catch((error: unknown) => {
    console.error(`[ERROR] Falha fatal: ${describeError(error)}`);
    process.exitCode = 1;
  });
