import { describe, expect, it } from 'vitest';
import { JobRepository } from '../src/database/job.repository.js';
import { ScanRepository } from '../src/database/scan.repository.js';
import { createTestDatabase } from './db.js';
import {
  createAdvancingClock,
  createFakeTelegram,
  createTestLogger,
  FakeScraper,
  scrapeResult,
} from './helpers.js';
import { ComparisonService } from '../src/services/comparison.service.js';
import { JobService } from '../src/services/job.service.js';
import { NotificationService } from '../src/services/notification.service.js';
import { ScanService } from '../src/services/scan.service.js';

describe('filtro de notificações de TI', () => {
  it('persiste vagas não-TI sem as notificar e envia apenas novas vagas TI elegíveis', async () => {
    const db = await createTestDatabase();
    try {
      const company = 'Fonte de Teste';
      const baselineJob = {
        title: 'Desenvolvedor Backend',
        url: 'https://jobs.example.test/backend',
        company,
        location: 'Toledo/PR',
        externalId: 'baseline-it',
      };
      const nonItJob = {
        title: 'Auxiliar de Produção',
        url: 'https://jobs.example.test/producao',
        company,
        location: 'Toledo/PR',
        externalId: 'new-non-it',
      };
      const newItJob = {
        title: 'Analista de Suporte N1',
        url: 'https://jobs.example.test/suporte',
        company,
        location: 'Toledo/PR',
        externalId: 'new-it',
      };
      const scraper = new FakeScraper(company, [
        scrapeResult([baselineJob]),
        scrapeResult([baselineJob, nonItJob, newItJob]),
      ]);
      const jobRepository = new JobRepository(db);
      const jobService = new JobService(
        db,
        jobRepository,
        new ScanRepository(db),
        new ComparisonService(),
      );
      const logger = createTestLogger();
      const telegram = createFakeTelegram();
      const notifications = new NotificationService(
        logger.logger,
        telegram,
        'America/Sao_Paulo',
      );
      const scan = new ScanService({
        scraper,
        jobs: jobService,
        notifications,
        logger: logger.logger,
        now: createAdvancingClock(),
      });

      await scan.runScan('manual');
      const result = await scan.runScan('scheduled');

      expect(result).toMatchObject({
        status: 'success',
        jobsFound: 3,
        newJobs: 2,
        jobsInserted: 2,
        notificationsSent: 1,
        notificationErrors: 0,
      });
      const saved = await jobRepository.findByCompany(company);
      expect(saved).toHaveLength(3);
      expect(saved.find((job) => job.externalId === 'new-non-it')).toMatchObject({
        classification: 'non_IT',
        notificationStatus: 'not_required',
      });
      expect(saved.find((job) => job.externalId === 'new-it')).toMatchObject({
        classification: 'IT',
        notificationStatus: 'sent',
      });
      expect(telegram.delivered).toHaveLength(1);
      expect(telegram.delivered[0]).toContain('Analista de Suporte N1');
      expect(telegram.delivered[0]).not.toContain('Auxiliar de Produção');
      expect((await jobService.getPendingNotifications(company))).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
