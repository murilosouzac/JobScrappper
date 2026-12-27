import type { JobScraper } from '../scrapers/scraper.interface.js';
import type { Logger } from '../utils/logger.js';
import type { JobService } from './job.service.js';
import type { NotificationService } from './notification.service.js';
import { ScanService, type ScanSummary } from './scan.service.js';

export interface CompanyScanResult {
  company: string;
  summary: ScanSummary;
}

export interface MultiScanSummary {
  results: CompanyScanResult[];
  totalCompanies: number;
  succeededCompanies: number;
  failedCompanies: number;
  totalJobsFound: number;
  totalNewJobs: number;
  totalNotificationsSent: number;
  totalNotificationErrors: number;
  skipped: boolean;
}

export interface MultiScanServiceOptions {
  scrapers: readonly JobScraper[];
  jobs: JobService;
  notifications: NotificationService;
  logger: Logger;
  now?: () => Date;
}

/**
 * Orquestra a varredura sequencial de múltiplas empresas.
 *
 * Cada empresa tem seu próprio `ScanService`, histórico em `scan_runs`,
 * baseline e reconciliação de vagas. A falha de uma empresa não interrompe
 * a varredura das demais.
 */
export class MultiScanService {
  private readonly scrapers: readonly JobScraper[];
  private readonly jobs: JobService;
  private readonly notifications: NotificationService;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private running = false;

  constructor(options: MultiScanServiceOptions) {
    this.scrapers = options.scrapers;
    this.jobs = options.jobs;
    this.notifications = options.notifications;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  isRunning(): boolean {
    return this.running;
  }

  async runAll(trigger = 'manual'): Promise<MultiScanSummary> {
    if (this.running) {
      this.logger.warn(
        'Varredura multi-empresa ignorada: já existe uma execução em andamento.',
        { trigger },
      );
      return {
        results: [],
        totalCompanies: this.scrapers.length,
        succeededCompanies: 0,
        failedCompanies: 0,
        totalJobsFound: 0,
        totalNewJobs: 0,
        totalNotificationsSent: 0,
        totalNotificationErrors: 0,
        skipped: true,
      };
    }

    this.running = true;
    try {
      const results: CompanyScanResult[] = [];

      for (const scraper of this.scrapers) {
        const scanService = new ScanService({
          scraper,
          jobs: this.jobs,
          notifications: this.notifications,
          logger: this.logger,
          now: this.now,
        });

        const summary = await scanService.runScan(trigger);
        results.push({ company: scraper.company, summary });
      }

      let succeededCompanies = 0;
      let failedCompanies = 0;
      let totalJobsFound = 0;
      let totalNewJobs = 0;
      let totalNotificationsSent = 0;
      let totalNotificationErrors = 0;

      for (const { summary } of results) {
        if (summary.status === 'success' || summary.status === 'empty') {
          succeededCompanies += 1;
        } else if (summary.status === 'error' || summary.status === 'extraction_error') {
          failedCompanies += 1;
        }
        totalJobsFound += summary.jobsFound;
        totalNewJobs += summary.newJobs;
        totalNotificationsSent += summary.notificationsSent;
        totalNotificationErrors += summary.notificationErrors;
      }

      return {
        results,
        totalCompanies: this.scrapers.length,
        succeededCompanies,
        failedCompanies,
        totalJobsFound,
        totalNewJobs,
        totalNotificationsSent,
        totalNotificationErrors,
        skipped: false,
      };
    } finally {
      this.running = false;
    }
  }
}
