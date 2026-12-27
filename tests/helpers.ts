import type { JobOpportunity, JobRecord } from '../src/domain/job.js';
import type { TelegramSender } from '../src/notifications/telegram.js';
import type { JobScraper, ScrapeResult } from '../src/scrapers/scraper.interface.js';
import {
  createLogger,
  type Logger,
  type LogLevel,
  type LogSink,
} from '../src/utils/logger.js';

export interface CapturedLog {
  level: 'log' | 'warn' | 'error';
  line: string;
}

export interface TestLogger {
  logger: Logger;
  logs: CapturedLog[];
  text(): string;
  infoLines(): string[];
  warningLines(): string[];
  errorLines(): string[];
}

/** Logger real com sink em memória, para inspecionar a saída sem poluir o terminal. */
export function createTestLogger(level: LogLevel = 'debug'): TestLogger {
  const logs: CapturedLog[] = [];
  const sink: LogSink = {
    log: (line) => logs.push({ level: 'log', line }),
    warn: (line) => logs.push({ level: 'warn', line }),
    error: (line) => logs.push({ level: 'error', line }),
  };

  return {
    logger: createLogger(level, sink),
    logs,
    text: () => logs.map((entry) => entry.line).join('\n'),
    infoLines: () =>
      logs.filter((entry) => entry.level === 'log').map((entry) => entry.line),
    warningLines: () =>
      logs.filter((entry) => entry.level === 'warn').map((entry) => entry.line),
    errorLines: () =>
      logs.filter((entry) => entry.level === 'error').map((entry) => entry.line),
  };
}

export interface FakeTelegram extends TelegramSender {
  /** Todas as tentativas de envio, inclusive as que falharam. */
  attempts: string[];
  /** Apenas as mensagens efetivamente entregues. */
  delivered: string[];
  /** Fila de falhas: cada envio consome a próxima, se houver. */
  failures: Error[];
}

export function createFakeTelegram(): FakeTelegram {
  const attempts: string[] = [];
  const delivered: string[] = [];
  const failures: Error[] = [];

  return {
    attempts,
    delivered,
    failures,
    async sendMessage(text: string): Promise<void> {
      attempts.push(text);
      const failure = failures.shift();
      if (failure) {
        throw failure;
      }
      delivered.push(text);
    },
  };
}

export type FakeScraperStep =
  | ScrapeResult
  | Error
  | (() => ScrapeResult | Promise<ScrapeResult>);

export class FakeScraper implements JobScraper {
  readonly company: string;
  callCount = 0;
  private readonly steps: FakeScraperStep[];

  constructor(company: string, steps: FakeScraperStep[]) {
    this.company = company;
    this.steps = [...steps];
  }

  get pendingSteps(): number {
    return this.steps.length;
  }

  async scrape(): Promise<ScrapeResult> {
    this.callCount += 1;
    const step = this.steps.shift();
    if (step === undefined) {
      throw new Error('FakeScraper: nenhum resultado configurado para esta chamada.');
    }
    if (step instanceof Error) {
      throw step;
    }
    if (typeof step === 'function') {
      return await step();
    }
    return step;
  }
}

export function scrapeResult(
  jobs: JobOpportunity[] = [],
  overrides: Partial<ScrapeResult> = {},
): ScrapeResult {
  return {
    jobs,
    source: 'inside-page',
    pageState: jobs.length > 0 ? 'jobs' : 'empty',
    cardsFound: jobs.length,
    ...overrides,
  };
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Relógio determinístico: cada chamada avança um segundo a partir do início. */
export function createAdvancingClock(
  startIso = '2026-12-27T12:00:00.000Z',
  stepMs = 1000,
): () => Date {
  let current = new Date(startIso).getTime();
  return () => {
    const date = new Date(current);
    current += stepMs;
    return date;
  };
}

export function makeJobRecord(overrides: Partial<JobRecord> = {}): JobRecord {
  const now = '2026-12-27T12:00:00.000Z';
  return {
    id: 1,
    company: 'Inside Systems',
    sourceUrl: 'https://talentus.insidesistemas.ai/carreiras',
    title: 'Desenvolvedor(a) Backend Júnior',
    url: 'https://talentus.insidesistemas.ai/vaga/900001',
    urlNormalized: 'https://talentus.insidesistemas.ai/vaga/900001',
    externalId: '900001',
    description: 'Descrição da vaga.',
    location: 'Chapecó - SC',
    modality: 'Híbrido',
    contractType: 'CLT',
    category: 'Desenvolvimento',
    classification: 'IT',
    classificationReason: 'Fixture de teste classificada como TI.',
    publishedAt: null,
    firstSeenAt: now,
    lastSeenAt: now,
    status: 'active',
    closedAt: null,
    notifiedAt: now,
    notificationStatus: 'not_required',
    notificationAttempts: 0,
    lastNotificationError: null,
    updatedAt: now,
    ...overrides,
  };
}
