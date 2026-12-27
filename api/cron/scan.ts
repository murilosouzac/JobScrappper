import { loadConfig } from '../../src/config/env.js';
import { openDatabase } from '../../src/database/client.js';
import { JobRepository } from '../../src/database/job.repository.js';
import { ScanRepository } from '../../src/database/scan.repository.js';
import { TelegramClient, type TelegramSender } from '../../src/notifications/telegram.js';
import { resolveEnabledScrapers } from '../../src/scrapers/registry.js';
import { ComparisonService } from '../../src/services/comparison.service.js';
import { JobService } from '../../src/services/job.service.js';
import { MultiScanService } from '../../src/services/multi-scan.service.js';
import { NotificationService } from '../../src/services/notification.service.js';
import { createLogger } from '../../src/utils/logger.js';

interface VercelRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse {
  status(code: number): VercelResponse;
  json(body: unknown): void;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  if (req.method && req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = req.headers.authorization;
    const token = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (token !== `Bearer ${cronSecret}`) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_PATH: process.env.DATABASE_PATH?.trim() || '/tmp/jobwatcher.sqlite',
    DIAGNOSTICS_DIR: process.env.DIAGNOSTICS_DIR?.trim() || '/tmp/diagnostics',
  };

  const config = loadConfig(env);
  const logger = createLogger(config.logLevel);
  const db = openDatabase(config.databasePath);

  try {
    const jobRepository = new JobRepository(db);
    const scanRepository = new ScanRepository(db);
    const jobs = new JobService(
      db,
      jobRepository,
      scanRepository,
      new ComparisonService(),
    );

    const scrapers = resolveEnabledScrapers({
      enabledCompanyIds: config.enabledCompanies,
      context: {
        timeoutMs: config.requestTimeoutMs,
        logger,
        diagnosticsDir: config.diagnosticsDir,
        browserHeadless: config.playwrightHeadless,
        browserCdpUrl: config.browserCdpUrl,
      },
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

    const summary = await multiScanService.runAll('vercel-cron');
    const statusCode = summary.failedCompanies > 0 ? 500 : 200;

    res.status(statusCode).json({
      ok: summary.failedCompanies === 0,
      ephemeralStorageNotice:
        'Em ambiente serverless Vercel, o SQLite em /tmp é efêmero entre cold starts.',
      summary,
    });
  } finally {
    if (db.open) {
      db.close();
    }
  }
}
