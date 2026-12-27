import { describe, expect, it } from 'vitest';
import { createTestDatabase } from './db.js';
import { JobRepository } from '../src/database/job.repository.js';
import { ScanRepository } from '../src/database/scan.repository.js';
import { ScrapeError } from '../src/scrapers/errors.js';
import { resolveEnabledScrapers } from '../src/scrapers/registry.js';
import type { JobScraper } from '../src/scrapers/scraper.interface.js';
import { ComparisonService } from '../src/services/comparison.service.js';
import { JobService } from '../src/services/job.service.js';
import { MultiScanService } from '../src/services/multi-scan.service.js';
import { NotificationService } from '../src/services/notification.service.js';
import { createLogger } from '../src/utils/logger.js';

describe('Company registry e MultiScanService', () => {
  it('habilita Fiasul e a Agência do Trabalhador por padrão (Inside Systems desabilitada por Cloudflare)', () => {
    const scrapers = resolveEnabledScrapers({
      enabledCompanyIds: null,
      context: {
        timeoutMs: 5000,
        logger: createLogger('silent'),
        diagnosticsDir: './data/diagnostics',
        browserHeadless: true,
        browserCdpUrl: null,
      },
    });

    expect(scrapers.map((s) => s.company)).toEqual([
      'Fiasul',
      'Agência do Trabalhador de Toledo',
    ]);
  });

  it('isola falha de uma empresa sem impedir a varredura das demais', async () => {
    const db = await createTestDatabase();
    try {
      const logger = createLogger('silent');
      const jobs = new JobService(
        db,
        new JobRepository(db),
        new ScanRepository(db),
        new ComparisonService(),
      );
      const notifications = new NotificationService(logger, null, 'America/Sao_Paulo');

      const failingScraper: JobScraper = {
        company: 'Empresa Com Falha',
        scrape: async () => {
          throw new ScrapeError('blocked', 'Bloqueio Cloudflare', {
            stage: 'load',
            code: 403,
          });
        },
      };

      const healthyScraper: JobScraper = {
        company: 'Fiasul',
        scrape: async () => ({
          source: 'fiasul-page',
          pageState: 'jobs',
          cardsFound: 1,
          jobs: [
            {
              title: 'Analista de Suporte JR',
              url: 'https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21',
              company: 'Fiasul',
              externalId: '21',
              location: 'Toledo/PR',
            },
          ],
        }),
      };

      const runner = new MultiScanService({
        scrapers: [failingScraper, healthyScraper],
        jobs,
        notifications,
        logger,
      });

      const summary = await runner.runAll('manual');
      expect(summary.totalCompanies).toBe(2);
      expect(summary.failedCompanies).toBe(1);
      expect(summary.succeededCompanies).toBe(1);
      expect(summary.totalJobsFound).toBe(1);
      expect(summary.results.map((r) => r.company)).toEqual([
        'Empresa Com Falha',
        'Fiasul',
      ]);
    } finally {
      await db.close();
    }
  });
});
