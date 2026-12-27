import { afterEach, describe, expect, it } from 'vitest';
import type { DbConnection } from '../src/database/client.js';
import { createTestDatabase } from './db.js';
import { JobRepository } from '../src/database/job.repository.js';
import { ScanRepository } from '../src/database/scan.repository.js';
import type { JobOpportunity } from '../src/domain/job.js';
import {
  NotificationError,
  type TelegramSender,
} from '../src/notifications/telegram.js';
import { ScrapeError } from '../src/scrapers/errors.js';
import { ComparisonService } from '../src/services/comparison.service.js';
import { JobService } from '../src/services/job.service.js';
import { NotificationService } from '../src/services/notification.service.js';
import { ScanService } from '../src/services/scan.service.js';
import {
  createAdvancingClock,
  createFakeTelegram,
  createTestLogger,
  deferred,
  FakeScraper,
  scrapeResult,
  type FakeScraperStep,
  type FakeTelegram,
  type TestLogger,
} from './helpers.js';

const COMPANY = 'Inside Systems';
const BASE = 'https://talentus.insidesistemas.ai';

const JOB_A: JobOpportunity = {
  title: 'Desenvolvedor(a) Backend Júnior',
  url: `${BASE}/vaga/900001?utm_source=alertas`,
  description: 'Descrição da vaga A.',
  location: 'Toledo - PR',
  modality: 'Híbrido',
  contractType: 'CLT',
  publishedAt: '2026-12-20',
  company: COMPANY,
  externalId: '900001',
};

const JOB_B: JobOpportunity = {
  title: 'Analista de Suporte N1',
  url: `${BASE}/vaga/900002`,
  description: 'Descrição da vaga B.',
  location: 'Florianópolis - SC',
  modality: 'Remoto',
  contractType: 'CLT',
  company: COMPANY,
  externalId: '900002',
};

const JOB_C: JobOpportunity = {
  title: 'Pessoa Desenvolvedora Front-end',
  url: `${BASE}/vaga/900003`,
  location: 'Toledo/PR',
  company: COMPANY,
  externalId: '900003',
};

interface HarnessOptions {
  steps: FakeScraperStep[];
  /** undefined = cria um fake; null = Telegram desconfigurado. */
  telegram?: TelegramSender | null;
  db?: DbConnection;
  logger?: TestLogger;
  clock?: () => Date;
}

interface Harness {
  db: DbConnection;
  jobRepository: JobRepository;
  scanRepository: ScanRepository;
  jobService: JobService;
  notificationService: NotificationService;
  scanService: ScanService;
  scraper: FakeScraper;
  logger: TestLogger;
  telegram: FakeTelegram | null;
}

const openDbs: Array<DbConnection & { open?: boolean }> = [];

afterEach(async () => {
  for (const db of openDbs) {
    if (db.open !== false) {
      await db.close();
    }
  }
  openDbs.length = 0;
});

async function createHarness(options: HarnessOptions): Promise<Harness> {
  const logger = options.logger ?? createTestLogger();
  const db = options.db ?? await createTestDatabase();
  openDbs.push(db);

  const jobRepository = new JobRepository(db);
  const scanRepository = new ScanRepository(db);
  const jobService = new JobService(
    db,
    jobRepository,
    scanRepository,
    new ComparisonService(),
  );

  const telegram =
    options.telegram === undefined ? createFakeTelegram() : options.telegram;
  const notificationService = new NotificationService(
    logger.logger,
    telegram,
    'America/Sao_Paulo',
  );

  const scraper = new FakeScraper(COMPANY, options.steps);
  const clock = options.clock ?? createAdvancingClock();
  const scanService = new ScanService({
    scraper,
    jobs: jobService,
    notifications: notificationService,
    logger: logger.logger,
    now: clock,
  });

  return {
    db,
    jobRepository,
    scanRepository,
    jobService,
    notificationService,
    scanService,
    scraper,
    logger,
    telegram,
  };
}

async function jobByExternalId(harness: Harness, externalId: string) {
  const job = (await harness.jobRepository.findByCompany(COMPANY))
    .find((candidate) => candidate.externalId === externalId);
  if (!job) {
    throw new Error(`Vaga com externalId ${externalId} não encontrada no banco.`);
  }
  return job;
}

describe('ScanService (fluxo completo com Postgres)', () => {
  it('primeira execução salva as vagas como baseline e não envia notificações', async () => {
    const harness = await createHarness({ steps: [scrapeResult([JOB_A, JOB_B])] });

    const summary = await harness.scanService.runScan('manual');

    expect(summary).toMatchObject({
      status: 'success',
      jobsFound: 2,
      newJobs: 0,
      jobsInserted: 2,
      notificationsSent: 0,
      notificationErrors: 0,
      errorMessage: null,
    });
    expect(summary.scanId).not.toBeNull();
    expect(harness.telegram?.attempts).toEqual([]);
    expect(harness.telegram?.delivered).toEqual([]);

    const jobs = (await harness.jobRepository.findByCompany(COMPANY));
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job.status).toBe('active');
      expect(job.firstSeenAt).not.toBeNull();
      expect(job.notifiedAt).not.toBeNull();
      expect(job.notificationStatus).toBe('not_required');
      expect(job.closedAt).toBeNull();
      expect(job.notificationAttempts).toBe(0);
      expect(job.lastNotificationError).toBeNull();
    }

    const jobA = (await jobByExternalId(harness, '900001'));
    expect(jobA).toMatchObject({
      title: JOB_A.title,
      url: JOB_A.url,
      urlNormalized: `${BASE}/vaga/900001`,
      description: 'Descrição da vaga A.',
      location: 'Toledo - PR',
      modality: 'Híbrido',
      contractType: 'CLT',
      publishedAt: '2026-12-20',
      firstSeenAt: jobA.lastSeenAt,
      updatedAt: jobA.lastSeenAt,
    });

    expect((await harness.jobService.getPendingNotifications(COMPANY))).toEqual([]);

    const scans = (await harness.scanRepository.listByCompany(COMPANY));
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({
      id: summary.scanId,
      company: COMPANY,
      status: 'success',
      jobsFound: 2,
      newJobs: 0,
      jobsInserted: 2,
      isBaseline: true,
      notificationErrors: 0,
      errorMessage: null,
    });
    expect(scans[0]?.finishedAt).not.toBeNull();

    const logs = harness.logger.text();
    expect(logs).toContain(`[INFO] Consultando ${COMPANY}.`);
    expect(logs).toContain('2 vaga(s) encontrada(s); 2 elegível(is) para notificação de TI');
    expect(logs).toContain(
      'Primeira leitura concluída: 2 vaga(s) registrada(s) como baseline; nenhuma notificação foi enviada.',
    );
    expect(logs).not.toContain('Notificação enviada.');
    expect(logs).not.toContain('Nova vaga encontrada!');
    expect(harness.logger.errorLines()).toEqual([]);
  });

  it('segunda consulta notifica apenas a vaga nova e a terceira não repete a notificação', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A, JOB_B]),
        scrapeResult([JOB_A, JOB_B, JOB_C]),
        scrapeResult([JOB_A, JOB_B, JOB_C]),
      ],
    });

    await harness.scanService.runScan('manual');
    expect(harness.telegram?.attempts).toEqual([]);

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 3,
      newJobs: 1,
      jobsInserted: 1,
      notificationsSent: 1,
      notificationErrors: 0,
    });
    expect(harness.telegram?.attempts).toHaveLength(1);
    expect(harness.telegram?.delivered).toHaveLength(1);

    const message = harness.telegram?.delivered[0] ?? '';
    expect(message).toContain('Nova vaga encontrada!');
    expect(message).toContain('Cargo: Pessoa Desenvolvedora Front-end');
    expect(message).toContain(`Empresa: ${COMPANY}`);
    expect(message).toContain('Localização: Toledo/PR');
    expect(message).toContain(`Link: ${JOB_C.url}`);
    expect(message).toContain('Data: 27/12/2026');
    expect(message).not.toContain(JOB_A.title);
    expect(message).not.toContain(JOB_B.title);

    const jobC = (await jobByExternalId(harness, '900003'));
    expect(jobC.notifiedAt).not.toBeNull();
    expect(jobC.notificationStatus).toBe('sent');
    expect(jobC.notificationAttempts).toBe(1);
    expect(jobC.lastNotificationError).toBeNull();

    expect((await harness.scanRepository.findById(second.scanId ?? -1))).toMatchObject({
      status: 'success',
      isBaseline: false,
      jobsFound: 3,
      newJobs: 1,
      jobsInserted: 1,
      notificationErrors: 0,
      errorMessage: null,
    });
    expect(harness.logger.text()).toContain(
      '[INFO] 1 nova(s) oportunidade(s) identificada(s).',
    );
    expect(harness.logger.text()).toContain('[INFO] Notificação enviada.');
    expect(harness.logger.text()).toContain(
      '[INFO] Nova vaga encontrada: Pessoa Desenvolvedora Front-end',
    );
    expect(harness.logger.text()).toContain(
      '[INFO] Vaga salva: Pessoa Desenvolvedora Front-end',
    );

    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      status: 'success',
      jobsFound: 3,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(harness.telegram?.attempts).toHaveLength(1);
    expect(harness.telegram?.delivered).toHaveLength(1);
    expect(harness.logger.text()).toContain(
      '[INFO] 0 nova(s) oportunidade(s) identificada(s).',
    );
    expect((await harness.jobRepository.findByCompany(COMPANY))).toHaveLength(3);
    expect((await harness.scanRepository.findById(third.scanId ?? -1))).toMatchObject({
      newJobs: 0,
      jobsInserted: 0,
      isBaseline: false,
      notificationErrors: 0,
    });
  });

  it('primeira consulta vazia cria baseline e a vaga seguinte é notificada', async () => {
    const harness = await createHarness({
      steps: [scrapeResult([], { pageState: 'empty' }), scrapeResult([JOB_A])],
    });

    const first = await harness.scanService.runScan('manual');

    expect(first).toMatchObject({
      status: 'empty',
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(harness.telegram?.attempts).toEqual([]);
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(true);
    expect((await harness.scanRepository.findById(first.scanId ?? -1))).toMatchObject({
      status: 'empty',
      isBaseline: true,
      jobsFound: 0,
      jobsInserted: 0,
      newJobs: 0,
    });
    expect(harness.logger.text()).toContain(
      '[INFO] Página sem vagas: nenhuma vaga encontrada.',
    );
    expect(harness.logger.text()).toContain(
      'Primeira leitura concluída: 0 vaga(s) registrada(s) como baseline; nenhuma notificação foi enviada.',
    );

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 1,
      newJobs: 1,
      jobsInserted: 1,
      notificationsSent: 1,
      notificationErrors: 0,
    });
    expect(harness.telegram?.delivered).toHaveLength(1);
    expect(harness.telegram?.delivered[0]).toContain(`Link: ${JOB_A.url}`);
    expect((await jobByExternalId(harness, '900001')).notifiedAt).not.toBeNull();
    expect((await jobByExternalId(harness, '900001')).notificationAttempts).toBe(1);
    expect((await harness.scanRepository.findById(second.scanId ?? -1))).toMatchObject({
      isBaseline: false,
      newJobs: 1,
      jobsFound: 1,
      status: 'success',
    });
  });

  it('vaga desaparecida vira unavailable sem exclusão e é reativada quando volta, sem nova notificação', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A, JOB_B]),
        scrapeResult([JOB_B]),
        scrapeResult([JOB_A, JOB_B, JOB_C]),
      ],
    });

    await harness.scanService.runScan('manual');

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 1,
      newJobs: 0,
      notificationsSent: 0,
    });
    expect((await harness.jobRepository.findByCompany(COMPANY))).toHaveLength(2);

    const jobAUnavailable = (await jobByExternalId(harness, '900001'));
    expect(jobAUnavailable.status).toBe('unavailable');
    expect(jobAUnavailable.closedAt).not.toBeNull();
    expect(second.reconciliation?.unavailable.map((job) => job.id)).toEqual([
      jobAUnavailable.id,
    ]);

    const jobB = (await jobByExternalId(harness, '900002'));
    expect(jobB.status).toBe('active');
    expect(jobB.closedAt).toBeNull();

    expect(harness.logger.text()).toContain(
      '[INFO] 1 vaga(s) marcada(s) como indisponível.',
    );
    expect(harness.telegram?.attempts).toEqual([]);

    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      status: 'success',
      jobsFound: 3,
      newJobs: 1,
      jobsInserted: 1,
      notificationsSent: 1,
      notificationErrors: 0,
    });

    const jobAReactivated = (await jobByExternalId(harness, '900001'));
    expect(jobAReactivated.status).toBe('active');
    expect(jobAReactivated.closedAt).toBeNull();
    expect(jobAReactivated.notifiedAt).not.toBeNull();

    const reactivation = third.reconciliation?.updated.find(
      (update) => update.job.id === jobAReactivated.id,
    );
    expect(reactivation?.changes).toContain('reactivated');

    // Somente a vaga C (inédita) é notificada; A reativada não gera notificação.
    expect(harness.telegram?.attempts).toHaveLength(1);
    expect(harness.telegram?.delivered).toHaveLength(1);
    expect(harness.telegram?.delivered[0]).toContain(
      'Cargo: Pessoa Desenvolvedora Front-end',
    );
    expect(harness.telegram?.delivered[0]).not.toContain(JOB_A.title);
    expect((await harness.jobRepository.findByCompany(COMPANY))).toHaveLength(3);
    expect(harness.logger.text()).toContain('[DEBUG] Vaga existente atualizada.');
    expect(harness.logger.text()).toContain('reactivated');
  });

  it('consulta vazia bem-sucedida marca todas as vagas ativas como indisponíveis', async () => {
    const harness = await createHarness({
      steps: [scrapeResult([JOB_A, JOB_B]), scrapeResult([]), scrapeResult([JOB_A])],
    });

    await harness.scanService.runScan('manual');

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'empty',
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(second.reconciliation?.unavailable).toHaveLength(2);
    expect((await harness.jobRepository.findByCompany(COMPANY))).toHaveLength(2);
    for (const externalId of ['900001', '900002']) {
      const job = (await jobByExternalId(harness, externalId));
      expect(job.status).toBe('unavailable');
      expect(job.closedAt).not.toBeNull();
    }
    expect(harness.telegram?.attempts).toEqual([]);

    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      status: 'success',
      jobsFound: 1,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
    });
    expect((await jobByExternalId(harness, '900001')).status).toBe('active');
    expect((await jobByExternalId(harness, '900001')).closedAt).toBeNull();
    expect((await jobByExternalId(harness, '900002')).status).toBe('unavailable');
    expect(harness.telegram?.attempts).toEqual([]);
  });

  it('falha de conexão após a baseline não altera vagas, não notifica e registra erro', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A, JOB_B]),
        new ScrapeError(
          'network',
          'Falha de conexão ao carregar a página de carreiras: ECONNREFUSED',
          { code: 'ECONNREFUSED', stage: 'load' },
        ),
        scrapeResult([JOB_A, JOB_B]),
      ],
    });

    await harness.scanService.runScan('manual');
    const snapshot = (await harness.jobRepository.findByCompany(COMPANY));

    const failed = await harness.scanService.runScan('scheduled');

    expect(failed).toMatchObject({
      status: 'error',
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
      reconciliation: null,
    });
    expect(failed.errorMessage).toContain('ECONNREFUSED');
    expect((await harness.jobRepository.findByCompany(COMPANY))).toEqual(snapshot);
    expect(harness.telegram?.attempts).toEqual([]);
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(true);

    const scan = (await harness.scanRepository.findById(failed.scanId ?? -1));
    expect(scan).toMatchObject({
      status: 'error',
      isBaseline: false,
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      notificationErrors: 0,
    });
    expect(scan?.errorMessage).toContain('ECONNREFUSED');
    expect(scan?.finishedAt).not.toBeNull();

    const errorLogs = harness.logger.errorLines().join('\n');
    expect(errorLogs).toContain('[ERROR] Falha ao carregar página:');
    expect(errorLogs).toContain('ECONNREFUSED');
    expect(harness.logger.text()).toContain(
      'As vagas existentes não foram alteradas por causa da falha.',
    );

    // A execução seguinte volta ao normal, sem notificar vagas já conhecidas.
    const next = await harness.scanService.runScan('scheduled');
    expect(next).toMatchObject({
      status: 'success',
      jobsFound: 2,
      newJobs: 0,
      notificationsSent: 0,
    });
    expect(harness.telegram?.attempts).toEqual([]);
  });

  it('falha na primeira consulta não cria baseline; a próxima leitura bem-sucedida vira baseline sem notificar', async () => {
    const harness = await createHarness({
      steps: [
        new ScrapeError(
          'timeout',
          'Tempo limite excedido ao carregar a página de carreiras.',
          { code: 'ECONNABORTED', stage: 'load' },
        ),
        scrapeResult([JOB_A]),
      ],
    });

    const failed = await harness.scanService.runScan('manual');

    expect(failed.status).toBe('error');
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(false);
    expect((await harness.jobRepository.findByCompany(COMPANY))).toEqual([]);
    expect((await harness.scanRepository.findById(failed.scanId ?? -1))).toMatchObject({
      status: 'error',
      isBaseline: false,
      jobsFound: 0,
      jobsInserted: 0,
    });

    const retry = await harness.scanService.runScan('scheduled');

    expect(retry).toMatchObject({
      status: 'success',
      jobsFound: 1,
      jobsInserted: 1,
      newJobs: 0,
      notificationsSent: 0,
    });
    expect((await harness.scanRepository.findById(retry.scanId ?? -1))).toMatchObject({
      status: 'success',
      isBaseline: true,
      jobsInserted: 1,
      newJobs: 0,
    });
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(true);
    expect((await jobByExternalId(harness, '900001')).notifiedAt).not.toBeNull();
    expect(harness.telegram?.attempts).toEqual([]);
  });

  it('erro de extração não altera vagas nem cria baseline', async () => {
    const harness = await createHarness({
      steps: [
        new ScrapeError(
          'extraction',
          'Estrutura da página não identificada: título "Vagas abertas" não encontrado.',
          { stage: 'structure' },
        ),
        scrapeResult([JOB_A]),
        new ScrapeError(
          'extraction',
          'Erro de extração: título da vaga não encontrado na página de detalhes.',
          { stage: 'extract' },
        ),
      ],
    });

    const first = await harness.scanService.runScan('manual');

    expect(first).toMatchObject({
      status: 'extraction_error',
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(false);
    expect((await harness.jobRepository.findByCompany(COMPANY))).toEqual([]);
    expect((await harness.scanRepository.findById(first.scanId ?? -1))).toMatchObject({
      status: 'extraction_error',
      isBaseline: false,
      jobsInserted: 0,
    });
    expect(harness.logger.errorLines().join('\n')).toContain(
      '[ERROR] Estrutura da página não identificada:',
    );

    const baseline = await harness.scanService.runScan('scheduled');
    expect(baseline).toMatchObject({
      status: 'success',
      newJobs: 0,
      notificationsSent: 0,
    });
    expect((await harness.scanRepository.findById(baseline.scanId ?? -1))).toMatchObject({
      isBaseline: true,
      jobsInserted: 1,
    });

    const snapshot = (await harness.jobRepository.findByCompany(COMPANY));
    const failed = await harness.scanService.runScan('scheduled');

    expect(failed.status).toBe('extraction_error');
    expect(failed.errorMessage).toContain('título da vaga não encontrado');
    expect((await harness.jobRepository.findByCompany(COMPANY))).toEqual(snapshot);
    expect((await jobByExternalId(harness, '900001')).status).toBe('active');
    expect(harness.telegram?.attempts).toEqual([]);
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(true);
    expect((await harness.jobService.getPendingNotifications(COMPANY))).toEqual([]);
    expect((await harness.scanRepository.findById(failed.scanId ?? -1))).toMatchObject({
      status: 'extraction_error',
      isBaseline: false,
    });
    expect(harness.logger.errorLines().join('\n')).toContain(
      '[ERROR] Erro de extração: título da vaga não encontrado',
    );
  });

  it('lote em que nenhuma vaga é válida é rejeitado como erro de extração sem marcar vagas como indisponíveis', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A]),
        scrapeResult([
          { title: '   ', url: 'ftp://invalida', company: COMPANY },
          { title: 'Sem URL', url: '', company: COMPANY, externalId: '123' },
        ]),
      ],
    });

    await harness.scanService.runScan('manual');
    const snapshot = (await harness.jobRepository.findByCompany(COMPANY));

    const failed = await harness.scanService.runScan('scheduled');

    expect(failed).toMatchObject({
      status: 'extraction_error',
      reconciliation: null,
      notificationsSent: 0,
    });
    expect(failed.errorMessage).toMatch(/Nenhuma vaga válida/);
    expect((await harness.jobRepository.findByCompany(COMPANY))).toEqual(snapshot);
    expect((await jobByExternalId(harness, '900001')).status).toBe('active');
    expect((await harness.scanRepository.findById(failed.scanId ?? -1))).toMatchObject({
      status: 'extraction_error',
      isBaseline: false,
      jobsFound: 0,
      jobsInserted: 0,
    });
    expect(harness.logger.errorLines().join('\n')).toContain(
      '[ERROR] Erro de extração:',
    );
  });

  it('falha no Telegram mantém a vaga pendente e a próxima consulta reenvia somente o que faltou', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A]),
        scrapeResult([JOB_A, JOB_B, JOB_C]),
        scrapeResult([JOB_A, JOB_B, JOB_C]),
        scrapeResult([JOB_A, JOB_B, JOB_C]),
      ],
    });

    await harness.scanService.runScan('manual'); // baseline com A

    // A primeira vaga nova (B) falha; a segunda (C) é entregue normalmente.
    harness.telegram?.failures.push(
      new NotificationError('Telegram respondeu HTTP 500: falha simulada'),
    );

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 3,
      newJobs: 2,
      jobsInserted: 2,
      notificationsSent: 1,
      notificationErrors: 1,
    });
    expect(harness.telegram?.attempts).toHaveLength(2);
    expect(harness.telegram?.delivered).toHaveLength(1);
    expect(harness.telegram?.attempts[0]).toContain(JOB_B.title);
    expect(harness.telegram?.attempts[1]).toContain(JOB_C.title);
    expect(harness.telegram?.delivered[0]).toContain(JOB_C.title);

    const jobBPending = (await jobByExternalId(harness, '900002'));
    expect(jobBPending.notifiedAt).toBeNull();
    expect(jobBPending.notificationAttempts).toBe(1);
    expect(jobBPending.lastNotificationError).toBe(
      'Telegram respondeu HTTP 500: falha simulada',
    );

    const jobC = (await jobByExternalId(harness, '900003'));
    expect(jobC.notifiedAt).not.toBeNull();
    expect(jobC.notificationStatus).toBe('sent');
    expect(jobC.notificationAttempts).toBe(1);
    expect(jobC.lastNotificationError).toBeNull();

    expect(
      (await harness.jobService.getPendingNotifications(COMPANY)).map((job) => job.externalId),
    ).toEqual(['900002']);
    expect((await harness.scanRepository.findById(second.scanId ?? -1))).toMatchObject({
      notificationErrors: 1,
      newJobs: 2,
      jobsInserted: 2,
      status: 'success',
    });

    const errorLogs = harness.logger.errorLines();
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0]).toContain(
      '[ERROR] Erro de notificação: Telegram respondeu HTTP 500: falha simulada',
    );
    expect(harness.logger.warningLines().join('\n')).toContain(
      'Notificação permanece pendente e será tentada novamente na próxima verificação.',
    );

    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      status: 'success',
      jobsFound: 3,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 1,
      notificationErrors: 0,
    });
    expect(harness.telegram?.attempts).toHaveLength(3);
    expect(harness.telegram?.delivered).toHaveLength(2);
    expect(harness.telegram?.delivered[1]).toContain(JOB_B.title);
    expect(harness.telegram?.delivered[1]).toContain(`Link: ${JOB_B.url}`);

    const jobBRetried = (await jobByExternalId(harness, '900002'));
    expect(jobBRetried.notifiedAt).not.toBeNull();
    expect(jobBRetried.notificationStatus).toBe('sent');
    expect(jobBRetried.notificationAttempts).toBe(2);
    expect(jobBRetried.lastNotificationError).toBeNull();
    expect((await harness.scanRepository.findById(third.scanId ?? -1))).toMatchObject({
      notificationErrors: 0,
      newJobs: 0,
      jobsInserted: 0,
    });

    const fourth = await harness.scanService.runScan('scheduled');
    expect(fourth).toMatchObject({
      newJobs: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(harness.telegram?.attempts).toHaveLength(3);
    expect(harness.telegram?.delivered).toHaveLength(2);
  });

  it('vaga que fica indisponível antes do envio tem a pendência resolvida sem notificação', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A]),
        scrapeResult([JOB_A, JOB_B]),
        scrapeResult([JOB_A]),
      ],
    });

    await harness.scanService.runScan('manual'); // baseline com A

    harness.telegram?.failures.push(new Error('Telegram indisponível'));
    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      newJobs: 1,
      notificationsSent: 0,
      notificationErrors: 1,
    });
    expect((await jobByExternalId(harness, '900002')).notifiedAt).toBeNull();
    expect(
      (await harness.jobService.getPendingNotifications(COMPANY)).map((job) => job.externalId),
    ).toEqual(['900002']);

    // B desaparece antes de qualquer reenvio.
    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      status: 'success',
      jobsFound: 1,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(third.reconciliation?.pendingResolved).toBe(1);

    const jobB = (await jobByExternalId(harness, '900002'));
    expect(jobB.status).toBe('unavailable');
    expect(jobB.closedAt).not.toBeNull();
    expect(jobB.notifiedAt).not.toBeNull();
    expect(jobB.notificationStatus).toBe('not_required');
    expect(jobB.lastNotificationError).toContain('indisponível');
    expect(jobB.lastNotificationError).toContain('antes do envio da notificação');

    expect((await harness.jobService.getPendingNotifications(COMPANY))).toEqual([]);
    // Apenas a tentativa falha da segunda consulta; nenhum envio para B.
    expect(harness.telegram?.attempts).toHaveLength(1);
    expect(harness.telegram?.delivered).toEqual([]);
    expect(harness.logger.text()).toContain(
      'Notificação pendente resolvida sem envio porque a vaga ficou indisponível.',
    );
  });

  it('não cria duplicatas para a mesma vaga com URL normalizada equivalente', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A, JOB_B]),
        scrapeResult([
          { ...JOB_A, url: `${BASE}/vaga/900001?utm_source=outro&utm_medium=email#apply` },
          {
            ...JOB_A,
            title: 'Título de duplicata que deve ser ignorado',
            externalId: '999999',
            url: `${BASE}/vaga/900001/?utm_source=x`,
          },
          { ...JOB_B, url: `${BASE}/vaga/900002/#topo` },
        ]),
        scrapeResult([
          {
            title: JOB_A.title,
            url: `${BASE}/vaga/900001/?utm_campaign=abc`,
            company: COMPANY,
            location: 'Chapecó - SC',
          },
          {
            title: 'Analista de Suporte Jr',
            url: `${BASE}/vaga/900004`,
            company: COMPANY,
            location: 'Toledo/PR',
            externalId: '900004',
          },
        ]),
      ],
    });

    await harness.scanService.runScan('manual'); // baseline A, B

    const duplicateScan = await harness.scanService.runScan('scheduled');

    expect(duplicateScan).toMatchObject({
      status: 'success',
      jobsFound: 2,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(duplicateScan.reconciliation?.updated).toEqual([]);
    expect((await harness.jobRepository.findByCompany(COMPANY))).toHaveLength(2);
    expect(harness.telegram?.attempts).toEqual([]);

    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      status: 'success',
      jobsFound: 2,
      newJobs: 1,
      jobsInserted: 1,
      notificationsSent: 1,
      notificationErrors: 0,
    });
    expect(third.reconciliation?.updated).toMatchObject([
      { changes: ['location', 'classification'] },
    ]);
    expect(third.reconciliation?.inserted.map((job) => job.externalId)).toEqual([
      '900004',
    ]);
    const jobs = (await harness.jobRepository.findByCompany(COMPANY));
    expect(jobs).toHaveLength(3);
    expect(
      jobs.filter((job) => job.externalId === '900001'),
    ).toHaveLength(1);
    // A vaga A, que chegou sem externalId, manteve o ID já conhecido.
    expect((await jobByExternalId(harness, '900001')).urlNormalized).toBe(
      `${BASE}/vaga/900001`,
    );
    expect(harness.telegram?.attempts).toHaveLength(1);
    expect(harness.telegram?.delivered[0]).toContain('Cargo: Analista de Suporte Jr');
  });

  it('atualiza campos alterados sem notificar e preserva descrição/localização quando o candidato não as traz', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A]),
        scrapeResult([
          {
            ...JOB_A,
            title: 'Desenvolvedor(a) Backend Pleno',
            url: `${BASE}/vaga/900001?origem=site`,
            description: 'Descrição atualizada.',
            location: 'Chapecó - SC (Híbrido)',
          },
        ]),
        scrapeResult([
          {
            title: 'Desenvolvedor(a) Backend Pleno',
            url: `${BASE}/vaga/900001?origem=site`,
            company: COMPANY,
            externalId: '900001',
          },
        ]),
      ],
    });

    await harness.scanService.runScan('manual');

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 1,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect(second.reconciliation?.updated).toHaveLength(1);
    expect(second.reconciliation?.updated[0]?.changes).toEqual([
      'title',
      'url',
      'description',
      'location',
      'classification',
    ]);

    let jobA = (await jobByExternalId(harness, '900001'));
    expect(jobA).toMatchObject({
      title: 'Desenvolvedor(a) Backend Pleno',
      url: `${BASE}/vaga/900001?origem=site`,
      urlNormalized: `${BASE}/vaga/900001?origem=site`,
      description: 'Descrição atualizada.',
      location: 'Chapecó - SC (Híbrido)',
    });
    expect(jobA.notifiedAt).not.toBeNull();
    expect(harness.telegram?.attempts).toEqual([]);
    expect(harness.logger.text()).toContain('[DEBUG] Vaga existente atualizada.');
    expect(harness.logger.text()).toContain(
      '"changes":["title","url","description","location","classification"]',
    );

    const third = await harness.scanService.runScan('scheduled');

    expect(third).toMatchObject({
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
    });
    expect(third.reconciliation?.updated).toEqual([]);
    jobA = (await jobByExternalId(harness, '900001'));
    expect(jobA.description).toBe('Descrição atualizada.');
    expect(jobA.location).toBe('Chapecó - SC (Híbrido)');
    expect(jobA.modality).toBe('Híbrido');
    expect(jobA.contractType).toBe('CLT');
    expect(jobA.publishedAt).toBe('2026-12-20');
    expect(harness.telegram?.attempts).toEqual([]);
  });

  it('sem Telegram configurado, registra a notificação completa no log e mantém a vaga pendente para envio futuro', async () => {
    const harness = await createHarness({
      steps: [
        scrapeResult([JOB_A]),
        scrapeResult([JOB_A, JOB_B]),
        scrapeResult([JOB_A, JOB_B]),
      ],
      telegram: null,
    });

    await harness.scanService.runScan('manual');
    const second = await harness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 2,
      newJobs: 1,
      jobsInserted: 1,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    const jobB = (await jobByExternalId(harness, '900002'));
    expect(jobB.notifiedAt).toBeNull();
    expect(jobB.notificationStatus).toBe('pending');
    expect(jobB.notificationAttempts).toBe(0);
    expect((await harness.jobService.getPendingNotifications(COMPANY)).map((job) => job.id)).toEqual([
      jobB.id,
    ]);

    const logs = harness.logger.text();
    expect(logs).toContain(
      'Telegram não configurado; notificação registrada apenas no log e mantida pendente.',
    );
    expect(logs).toContain(
      'Notificações mantidas pendentes porque o Telegram não está configurado.',
    );
    expect(logs).toContain('[INFO] Nova vaga encontrada!');
    expect(logs).toContain('Cargo: Analista de Suporte N1');
    expect(logs).toContain(`Empresa: ${COMPANY}`);
    expect(logs).toContain('Localização: Florianópolis - SC');
    expect(logs).toContain(`Link: ${JOB_B.url}`);
    expect(logs).toContain('Data: 27/12/2026');
    expect(logs).not.toContain('[INFO] Notificação enviada.');
    expect(harness.logger.errorLines()).toEqual([]);

    // Numa execução seguinte, sem vaga nova, a pendência continua registrada no log.
    const third = await harness.scanService.runScan('scheduled');
    expect(third).toMatchObject({
      status: 'success',
      newJobs: 0,
      notificationsSent: 0,
      notificationErrors: 0,
    });
    expect((await jobByExternalId(harness, '900002')).notificationStatus).toBe('pending');
  });

  it('persistência: histórico e baseline sobrevivem entre execuções', async () => {
    const db1 = await createTestDatabase();
    const firstHarness = await createHarness({ db: db1, steps: [scrapeResult([JOB_A])] });
    const first = await firstHarness.scanService.runScan('manual');
    expect(first).toMatchObject({ status: 'success', jobsInserted: 1, newJobs: 0 });
    expect((await firstHarness.jobRepository.findByCompany(COMPANY))).toHaveLength(1);

    // Novos serviços sobre o mesmo banco, como numa nova execução do workflow.
    const secondHarness = await createHarness({
      db: db1,
      steps: [scrapeResult([JOB_A, JOB_B])],
    });

    expect((await secondHarness.jobService.hasCompletedScan(COMPANY))).toBe(true);
    expect((await secondHarness.jobRepository.findByCompany(COMPANY))).toHaveLength(1);
    expect((await secondHarness.scanRepository.listByCompany(COMPANY))).toHaveLength(1);

    const second = await secondHarness.scanService.runScan('scheduled');

    expect(second).toMatchObject({
      status: 'success',
      jobsFound: 2,
      newJobs: 1,
      jobsInserted: 1,
      notificationsSent: 1,
      notificationErrors: 0,
    });
    expect((await secondHarness.jobRepository.findByCompany(COMPANY))).toHaveLength(2);
    expect((await secondHarness.scanRepository.listByCompany(COMPANY))).toHaveLength(2);
    expect(secondHarness.telegram?.delivered).toHaveLength(1);
    expect(secondHarness.telegram?.delivered[0]).toContain(JOB_B.title);
    expect((await jobByExternalId(secondHarness, '900001')).notifiedAt).not.toBeNull();
    expect((await jobByExternalId(secondHarness, '900001')).notificationStatus).toBe(
      'not_required',
    );
    expect((await jobByExternalId(secondHarness, '900002')).notifiedAt).not.toBeNull();
    expect((await jobByExternalId(secondHarness, '900002')).notificationStatus).toBe('sent');
  });

  it('impede execuções simultâneas no próprio ScanService', async () => {
    const gate = deferred<void>();
    const harness = await createHarness({
      steps: [
        async () => {
          await gate.promise;
          return scrapeResult([JOB_A]);
        },
      ],
    });

    const firstPromise = harness.scanService.runScan('manual');
    expect(harness.scanService.isRunning()).toBe(true);

    const second = await harness.scanService.runScan('scheduled');

    expect(second).toEqual({
      scanId: null,
      status: 'skipped',
      jobsFound: 0,
      newJobs: 0,
      jobsInserted: 0,
      notificationsSent: 0,
      notificationErrors: 0,
      errorMessage: null,
      reconciliation: null,
    });
    expect(harness.logger.warningLines().join('\n')).toContain(
      'Verificação ignorada: já existe uma consulta em andamento.',
    );

    gate.resolve();
    const first = await firstPromise;
    expect(harness.scraper.callCount).toBe(1);

    expect(first).toMatchObject({
      status: 'success',
      jobsFound: 1,
      jobsInserted: 1,
    });
    expect(harness.scanService.isRunning()).toBe(false);
    expect((await harness.scanRepository.listByCompany(COMPANY))).toHaveLength(1);
  });

  it('erro inesperado do scraper é tratado como falha de consulta, sem alterar vagas', async () => {
    const harness = await createHarness({
      steps: [scrapeResult([JOB_A]), new Error('falha inesperada do scraper')],
    });

    await harness.scanService.runScan('manual');
    const snapshot = (await harness.jobRepository.findByCompany(COMPANY));

    const failed = await harness.scanService.runScan('scheduled');

    expect(failed).toMatchObject({
      status: 'error',
      errorMessage: 'falha inesperada do scraper',
      reconciliation: null,
    });
    expect((await harness.jobRepository.findByCompany(COMPANY))).toEqual(snapshot);
    expect((await harness.scanRepository.findById(failed.scanId ?? -1))?.status).toBe('error');
    expect(harness.logger.errorLines().join('\n')).toContain(
      '[ERROR] Falha ao carregar página: falha inesperada do scraper',
    );
    expect(harness.telegram?.attempts).toEqual([]);
  });

  it('marca execuções órfãs como erro na inicialização, sem criar baseline', async () => {
    const harness = await createHarness({ steps: [] });

    const scanId = (await harness.jobService.startScan({
      company: COMPANY,
      startedAt: '2026-12-27T12:00:00.000Z',
    }));
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(false);

    const changed = (await harness.jobService.failStaleRunningScans(
      '2026-12-27T12:05:00.000Z',
    ));

    expect(changed).toBe(1);
    expect((await harness.scanRepository.findById(scanId))).toMatchObject({
      status: 'error',
      isBaseline: false,
      finishedAt: '2026-12-27T12:05:00.000Z',
      errorMessage: 'Execução interrompida antes da conclusão.',
    });
    expect((await harness.jobService.hasCompletedScan(COMPANY))).toBe(false);
    expect(
      (await harness.jobService.failStaleRunningScans('2026-12-27T12:06:00.000Z')),
    ).toBe(0);
  });
});
