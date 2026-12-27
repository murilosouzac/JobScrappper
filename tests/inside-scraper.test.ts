import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScrapeError, toScrapeError } from '../src/scrapers/errors.js';
import {
  detectBlockedPage,
  type BrowserSessionFactory,
  type BrowserSessionOptions,
  type DiagnosticsCapture,
  type InsideBrowserSession,
  type RenderedPage,
} from '../src/scrapers/inside/browser.js';
import {
  InsideScraper,
  type InsideScraperOptions,
} from '../src/scrapers/inside/scraper.js';
import type { ScrapeResult } from '../src/scrapers/scraper.interface.js';
import { createTestLogger, type TestLogger } from './helpers.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

const TARGET_URL = 'https://talentus.insidesistemas.ai/carreiras';
const COMPANY = 'Inside Systems';

const FULL_DESCRIPTION = [
  'Venha fazer parte do nosso time!',
  '• Desenvolver APIs em Node.js;',
  '• Participar de revisões de código.',
  'Requisitos:',
  'TypeScript e SQL.',
  'Modalidade de trabalho: Híbrido.',
  'Modalidade de Contratação: CLT.',
  'Salário: A combinar.',
].join('\n');

type PageStep = RenderedPage | Error | (() => RenderedPage | Promise<RenderedPage>);

interface FakeSessionConfig {
  listing: PageStep;
  details: Record<number, PageStep>;
  diagnostics?: DiagnosticsCapture | Error;
}

class FakeBrowserSession implements InsideBrowserSession {
  calls: string[] = [];
  detailIndexes: number[] = [];
  closed = false;
  diagnosticsCalls = 0;

  constructor(private readonly config: FakeSessionConfig) {}

  calledOrder(): string[] {
    return [...this.calls];
  }

  private async resolve(step: PageStep | undefined, label: string): Promise<RenderedPage> {
    if (step === undefined) {
      throw new Error(`FakeBrowserSession: nenhuma página configurada para ${label}.`);
    }
    if (step instanceof Error) {
      throw step;
    }
    return typeof step === 'function' ? await step() : step;
  }

  async openListing(): Promise<RenderedPage> {
    this.calls.push('openListing');
    return this.resolve(this.config.listing, 'listing');
  }

  async openJobDetail(cardIndex: number): Promise<RenderedPage> {
    this.calls.push(`openJobDetail:${cardIndex}`);
    this.detailIndexes.push(cardIndex);
    return this.resolve(this.config.details[cardIndex], `detalhe ${cardIndex}`);
  }

  async captureDiagnostics(): Promise<DiagnosticsCapture> {
    this.diagnosticsCalls += 1;
    if (this.config.diagnostics instanceof Error) {
      throw this.config.diagnostics;
    }
    return (
      this.config.diagnostics ?? {
        html: null,
        screenshot: null,
        pageUrl: null,
      }
    );
  }

  async close(): Promise<void> {
    this.calls.push('close');
    this.closed = true;
  }
}

interface ScraperHarness {
  scraper: InsideScraper;
  logger: TestLogger;
  session: FakeBrowserSession;
  optionsSeen: BrowserSessionOptions | null;
  diagnosticsDir: string;
}

type ScraperOverrides = Partial<
  Pick<
    InsideScraperOptions,
    'timeoutMs' | 'diagnosticsDir' | 'browserHeadless' | 'browserCdpUrl' | 'now'
  >
>;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

function createTempDiagnosticsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobwatcher-diagnostics-'));
  tempDirs.push(dir);
  return dir;
}

function createHarness(
  config: FakeSessionConfig,
  overrides: ScraperOverrides = {},
): ScraperHarness {
  const logger = createTestLogger();
  const diagnosticsDir = overrides.diagnosticsDir ?? createTempDiagnosticsDir();
  const session = new FakeBrowserSession(config);
  const state: { optionsSeen: BrowserSessionOptions | null } = { optionsSeen: null };

  const browserFactory: BrowserSessionFactory = (options) => {
    state.optionsSeen = options;
    return session;
  };

  const scraper = new InsideScraper({
    targetUrl: TARGET_URL,
    company: COMPANY,
    timeoutMs: 4321,
    logger: logger.logger,
    diagnosticsDir,
    browserHeadless: true,
    browserCdpUrl: null,
    browserFactory,
    now: () => new Date('2026-12-27T12:00:00.000Z'),
    ...overrides,
  });

  return {
    scraper,
    logger,
    session,
    get optionsSeen() {
      return state.optionsSeen;
    },
    diagnosticsDir,
  };
}

function page(html: string, url = TARGET_URL, status: number | null = 200): RenderedPage {
  return { html, url, status };
}

const DETAIL_URLS = {
  0: 'https://talentus.insidesistemas.ai/vaga/vaga-001',
  1: 'https://talentus.insidesistemas.ai/vaga/vaga-002',
  2: 'https://talentus.insidesistemas.ai/vaga/vaga-003',
  3: 'https://talentus.insidesistemas.ai/vaga/vaga-004',
};

function jobsSession(): FakeSessionConfig {
  return {
    listing: page(fixture('listing-jobs.html')),
    details: {
      0: page(fixture('detail-full.html'), DETAIL_URLS[0], null),
      1: page(fixture('detail-support.html'), DETAIL_URLS[1], null),
      2: page(fixture('detail-frontend.html'), DETAIL_URLS[2], null),
      3: page(fixture('detail-no-contract.html'), DETAIL_URLS[3], null),
    },
  };
}

function diagnosticFiles(dir: string): string[] {
  return readdirSync(dir).sort();
}

async function expectScrapeError(promise: Promise<unknown>): Promise<ScrapeError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ScrapeError);
    return error as ScrapeError;
  }
  throw new Error('Esperava que a promessa fosse rejeitada com ScrapeError.');
}

describe('InsideScraper', () => {
  it('extrai todas as vagas renderizadas com os campos disponíveis e URL original', async () => {
    const harness = createHarness(jobsSession());

    const result = await harness.scraper.scrape();

    expect(result).toEqual({
      source: 'inside-page',
      pageState: 'jobs',
      cardsFound: 4,
      jobs: [
        {
          title: 'Pessoa Desenvolvedora Backend Júnior',
          url: DETAIL_URLS[0],
          company: COMPANY,
          sourceUrl: TARGET_URL,
          externalId: 'vaga-001',
          description: FULL_DESCRIPTION,
          location: 'Chapecó - SC',
          modality: 'Híbrido',
          contractType: 'CLT',
          publishedAt: '2026-12-20',
        },
        {
          title: 'Analista de Suporte N1',
          url: DETAIL_URLS[1],
          company: COMPANY,
          sourceUrl: TARGET_URL,
          externalId: 'vaga-002',
          description:
            'Atendimento a clientes e registro de chamados.\nDiferencial: experiência com redes.\nModalidade de trabalho: Remoto.\nModalidade de Contratação: CLT.',
          location: 'Florianópolis - SC',
          modality: 'Remoto',
          contractType: 'CLT',
        },
        {
          title: 'Pessoa Desenvolvedora Front-end',
          url: DETAIL_URLS[2],
          company: COMPANY,
          sourceUrl: TARGET_URL,
          externalId: 'vaga-003',
          description:
            'Desenvolvimento de interfaces web.\nModalidade de trabalho: A combinar.\nModalidade de Contratação: CLT.',
          modality: 'A combinar',
          contractType: 'CLT',
        },
        {
          title: 'Banco de Talentos',
          url: DETAIL_URLS[3],
          company: COMPANY,
          sourceUrl: TARGET_URL,
          externalId: 'vaga-004',
          description: 'Cadastre seu currículo para oportunidades futuras.',
          location: 'Toledo PR',
          modality: 'Presencial',
        },
      ],
    } satisfies ScrapeResult);

    expect(harness.session.calls).toEqual([
      'openListing',
      'openJobDetail:0',
      'openJobDetail:1',
      'openJobDetail:2',
      'openJobDetail:3',
      'close',
    ]);
    expect(harness.session.closed).toBe(true);

    const third = result.jobs[2];
    expect(third).not.toHaveProperty('location');
    expect(third).not.toHaveProperty('publishedAt');
    expect(result.jobs[3]).not.toHaveProperty('contractType');
  });

  it('registra logs claros de acesso, URL final, renderização, cartões e extração', async () => {
    const harness = createHarness(jobsSession());

    await harness.scraper.scrape();

    const logs = harness.logger.text();
    expect(logs).toContain('[INFO] Acessando página de carreiras.');
    expect(logs).toContain(`"url":"${TARGET_URL}"`);
    expect(logs).toContain('[INFO] Página renderizada.');
    expect(logs).toContain(`"finalUrl":"${TARGET_URL}"`);
    expect(logs).toContain('"status":200');
    expect(logs).toContain('[INFO] 4 cartão(ões) de vaga encontrado(s) na página.');
    expect(logs).toContain('"cardsFound":4');
    expect(logs).toContain('[INFO] 4 vaga(s) extraída(s) da página.');
    expect(logs).toContain('"jobsExtracted":4');
    expect(harness.logger.errorLines()).toEqual([]);
  });

  it('passa as opções de navegador e timeout para a fábrica de sessão', async () => {
    const harness = createHarness(jobsSession(), {
      browserHeadless: false,
      browserCdpUrl: 'http://127.0.0.1:9222',
    });

    await harness.scraper.scrape();

    expect(harness.optionsSeen).toMatchObject({
      targetUrl: TARGET_URL,
      timeoutMs: 4321,
      headless: false,
      cdpUrl: 'http://127.0.0.1:9222',
    });
  });

  it('reconhece a mensagem explícita de estado vazio como sucesso com zero vagas', async () => {
    const harness = createHarness({
      listing: page(fixture('listing-empty.html')),
      details: {},
    });

    const result = await harness.scraper.scrape();

    expect(result).toEqual({
      jobs: [],
      source: 'inside-page',
      pageState: 'empty',
      cardsFound: 0,
    });
    expect(harness.session.detailIndexes).toEqual([]);
    expect(harness.session.calledOrder()).toEqual(['openListing', 'close']);
    expect(harness.logger.text()).toContain(
      '[INFO] 0 cartão(ões) de vaga encontrado(s) na página.',
    );
    expect(harness.logger.text()).toContain('[INFO] 0 vaga(s) extraída(s) da página.');
  });

  it.each([
    ['HTML desconhecido', 'listing-unknown.html', /título "Vagas abertas" não encontrado/],
    ['shell sem renderização JS', 'listing-shell.html', /título "Vagas abertas" não encontrado/],
    ['estado vazio apenas por filtro', 'listing-filter-empty.html', /Estrutura da página não identificada/],
  ])(
    'falha em %s como erro de estrutura, sem retornar zero vagas e salvando diagnóstico',
    async (_label, fixtureName, pattern) => {
      const harness = createHarness({
        listing: page(fixture(fixtureName), 'https://talentus.insidesistemas.ai/carreiras?filtro=1'),
        details: {},
        diagnostics: {
          html: '<html><body>evidência</body></html>',
          screenshot: Buffer.from([137, 80, 78, 71]),
          pageUrl: 'https://talentus.insidesistemas.ai/carreiras?filtro=1',
        },
      });

      const error = await expectScrapeError(harness.scraper.scrape());

      expect(error.kind).toBe('extraction');
      expect(error.stage).toBe('structure');
      expect(error.message).toMatch(/Estrutura da página não identificada/);
      expect(error.message).toMatch(pattern);
      expect(harness.session.closed).toBe(true);
      expect(harness.session.detailIndexes).toEqual([]);

      const files = diagnosticFiles(harness.diagnosticsDir);
      expect(files.some((file) => file.endsWith('.html'))).toBe(true);
      expect(files.some((file) => file.endsWith('.png'))).toBe(true);
      const jsonFile = files.find((file) => file.endsWith('.json'));
      expect(jsonFile).toBeDefined();
      const metadata = JSON.parse(
        readFileSync(join(harness.diagnosticsDir, jsonFile ?? ''), 'utf8'),
      ) as Record<string, unknown>;
      expect(metadata).toMatchObject({
        targetUrl: TARGET_URL,
        finalUrl: 'https://talentus.insidesistemas.ai/carreiras?filtro=1',
        stage: 'structure',
        kind: 'extraction',
      });
      expect(harness.logger.text()).toContain('[INFO] Diagnóstico da falha salvo.');
    },
  );

  it('salva diagnóstico também em falha de carregamento (site inacessível)', async () => {
    const harness = createHarness(
      {
        listing: new ScrapeError(
          'network',
          'Falha de conexão ao carregar a página de carreiras: net::ERR_NAME_NOT_RESOLVED',
          { stage: 'load', code: 'ERR_NAME_NOT_RESOLVED' },
        ),
        details: {},
        diagnostics: {
          html: '<html><body>erro de rede</body></html>',
          screenshot: Buffer.from('png'),
          pageUrl: 'chrome-error://chromewebdata/',
        },
      },
      { timeoutMs: 5000 },
    );

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('network');
    expect(error.stage).toBe('load');
    expect(error.message).toContain('ERR_NAME_NOT_RESOLVED');
    expect(harness.session.diagnosticsCalls).toBe(1);
    expect(harness.session.closed).toBe(true);

    const files = diagnosticFiles(harness.diagnosticsDir);
    expect(files).toHaveLength(3);
    const jsonFile = files.find((file) => file.endsWith('.json'));
    const metadata = JSON.parse(
      readFileSync(join(harness.diagnosticsDir, jsonFile ?? ''), 'utf8'),
    ) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      stage: 'load',
      kind: 'network',
      code: 'ERR_NAME_NOT_RESOLVED',
    });
  });

  it('classifica erro genérico de rede ao abrir a página via toScrapeError', async () => {
    const harness = createHarness({
      listing: Object.assign(new Error('getaddrinfo ENOTFOUND talentus.insidesistemas.ai'), {
        code: 'ENOTFOUND',
      }),
      details: {},
    });

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('network');
    expect(error.message).toContain(
      'Falha de conexão ao extrair dados da página de carreiras',
    );
    expect(error.message).toContain('ENOTFOUND');
    expect(error.stage).toBe('extract');
    expect(harness.session.closed).toBe(true);
  });

  it('classifica timeout e falha de navegador como falha de carregamento', async () => {
    const timeoutHarness = createHarness({
      listing: Object.assign(new Error('page.goto: Timeout 4321ms exceeded'), {
        code: 'ETIMEDOUT',
      }),
      details: {},
    });
    const timeoutError = await expectScrapeError(timeoutHarness.scraper.scrape());
    expect(timeoutError.kind).toBe('timeout');

    const browserHarness = createHarness({
      listing: new Error('browserType.launch: Executable doesn\'t exist'),
      details: {},
    });
    const browserError = await expectScrapeError(browserHarness.scraper.scrape());
    expect(browserError.kind).toBe('browser');
  });

  it('salva diagnóstico quando a página de detalhes não tem título reconhecível', async () => {
    const session = jobsSession();
    session.details = {
      0: page(fixture('detail-invalid.html'), DETAIL_URLS[0], null),
    };
    const harness = createHarness(session, {
      diagnostics: {
        html: fixture('detail-invalid.html'),
        screenshot: Buffer.from('png'),
        pageUrl: DETAIL_URLS[0],
      },
    });

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('extraction');
    expect(error.stage).toBe('extract');
    expect(error.message).toContain('Erro de extração: título da vaga não encontrado');
    expect(harness.session.calls).toContain('openJobDetail:0');
    expect(harness.session.closed).toBe(true);
    expect(diagnosticFiles(harness.diagnosticsDir).length).toBeGreaterThan(0);
  });

  it('rejeita URL inválida retornada pela página de detalhes como erro de extração', async () => {
    const harness = createHarness({
      listing: page(fixture('listing-jobs.html')),
      details: {
        0: page(fixture('detail-full.html'), 'ftp://invalido/vaga/abc', null),
      },
    });

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('extraction');
    expect(error.stage).toBe('extract');
    expect(error.message).toContain('URL inválida');
    expect(harness.session.closed).toBe(true);
  });

  it('propaga bloqueio detectado no carregamento sem tentar contornar e com diagnóstico', async () => {
    const harness = createHarness({
      listing: new ScrapeError(
        'blocked',
        'Acesso automatizado bloqueado ou limitado (HTTP 403) ao carregar a página de carreiras. A execução foi interrompida, sem tentativa de contornar a proteção.',
        { stage: 'load', code: 403 },
      ),
      details: {},
      diagnostics: {
        html: '<title>Just a moment...</title>',
        screenshot: Buffer.from('png'),
        pageUrl: TARGET_URL,
      },
    });

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('blocked');
    expect(error.stage).toBe('load');
    expect(error.code).toBe(403);
    expect(error.message).toContain('sem tentativa de contornar');
    expect(diagnosticFiles(harness.diagnosticsDir).length).toBeGreaterThan(0);
  });

  it('remove duplicatas pelo identificador externo e complementa campos ausentes', async () => {
    const listingHtml = `
      <html><body>
        <h5>Vagas abertas</h5>
        <div class="MuiStack-root">
          <div class="MuiCard-root"><h6>Primeira</h6><button>Ver vaga</button></div>
          <div class="MuiCard-root"><h6>Duplicada</h6><button>Ver vaga</button></div>
        </div>
      </body></html>`;
    const firstDetail = `
      <html><body>
        <h5>Pessoa Desenvolvedora Backend Júnior</h5>
        <div data-testid="descricao-vaga"><p>Descrição da vaga.</p></div>
      </body></html>`;
    const secondDetail = `
      <html><body>
        <h5>Pessoa Desenvolvedora Backend Júnior</h5>
        <h6>Inside Sistemas</h6>
        <div data-testid="descricao-vaga"><p>Descrição complementar.</p></div>
        <div class="MuiChip-root MuiChip-filled"><span class="MuiChip-label">Híbrido</span></div>
        <div class="MuiChip-root MuiChip-outlined MuiChip-outlinedDefault"><span class="MuiChip-label">Chapecó - SC</span></div>
      </body></html>`;
    const harness = createHarness({
      listing: page(listingHtml),
      details: {
        0: page(firstDetail, 'https://talentus.insidesistemas.ai/vaga/token-dup?utm_source=a', null),
        1: page(secondDetail, 'https://talentus.insidesistemas.ai/vaga/token-dup?utm_source=b', null),
      },
    });

    const result = await harness.scraper.scrape();

    expect(result.cardsFound).toBe(2);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      title: 'Pessoa Desenvolvedora Backend Júnior',
      externalId: 'token-dup',
      description: 'Descrição da vaga.',
    });
    expect(harness.logger.text()).toContain('Itens duplicados removidos durante a extração.');
    expect(harness.logger.text()).toContain('"duplicatesRemoved":1');
  });

  it('não realiza chamadas HTTP próprias fora da sessão do navegador', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const harness = createHarness(jobsSession());

    const result = await harness.scraper.scrape();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(harness.session.calls).toEqual([
      'openListing',
      'openJobDetail:0',
      'openJobDetail:1',
      'openJobDetail:2',
      'openJobDetail:3',
      'close',
    ]);
    // Os únicos endereços manipulados são a página alvo e as URLs retornadas pela própria página.
    for (const job of result.jobs) {
      expect(new URL(job.url).hostname).toBe('talentus.insidesistemas.ai');
    }
  });

  it('faz apenas uma abertura da listagem mesmo com vários cartões e não navega por paginação', async () => {
    const harness = createHarness(jobsSession());
    await harness.scraper.scrape();

    expect(harness.session.calls.filter((call) => call === 'openListing')).toHaveLength(1);
    expect(harness.session.detailIndexes).toEqual([0, 1, 2, 3]);
  });

  it('avisa e mantém o erro original quando a captura de diagnóstico falha', async () => {
    const harness = createHarness({
      listing: page(fixture('listing-unknown.html')),
      details: {},
      diagnostics: new Error('página já fechada'),
    });

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('extraction');
    expect(error.stage).toBe('structure');
    expect(harness.logger.warningLines().join('\n')).toContain(
      'Falha ao capturar diagnóstico da página.',
    );
    expect(harness.logger.warningLines().join('\n')).toContain('página já fechada');
    expect(harness.session.closed).toBe(true);
  });

  it('avisa e mantém o erro original quando não é possível gravar o diagnóstico', async () => {
    const dir = createTempDiagnosticsDir();
    const notADirectory = join(dir, 'arquivo');
    writeFileSync(notADirectory, 'não é diretório', 'utf8');
    const harness = createHarness(
      {
        listing: page(fixture('listing-unknown.html')),
        details: {},
      },
      { diagnosticsDir: notADirectory },
    );

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('extraction');
    expect(harness.logger.warningLines().join('\n')).toContain(
      'Falha ao salvar diagnóstico da página.',
    );
  });

  it('fecha a sessão mesmo quando ocorre erro ao abrir os detalhes', async () => {
    const harness = createHarness({
      listing: page(fixture('listing-jobs.html')),
      details: {
        0: new ScrapeError('blocked', 'Acesso automatizado bloqueado ou limitado', {
          stage: 'load',
          code: 403,
        }),
      },
    });

    const error = await expectScrapeError(harness.scraper.scrape());

    expect(error.kind).toBe('blocked');
    expect(harness.session.closed).toBe(true);
    expect(harness.session.calls).toContain('close');
  });

  it('propaga erro de fechamento apenas como aviso, sem mascarar o resultado', async () => {
    const harness = createHarness(jobsSession());
    vi.spyOn(harness.session, 'close').mockRejectedValueOnce(new Error('close falhou'));

    const result = await harness.scraper.scrape();

    expect(result.jobs).toHaveLength(4);
    expect(harness.logger.warningLines().join('\n')).toContain(
      'Falha ao fechar o navegador.',
    );
  });
});

describe('detectBlockedPage', () => {
  it.each([403, 429])('reconhece bloqueio pelo status HTTP %i', (status) => {
    expect(detectBlockedPage('<html><body>normal</body></html>', status)).toContain(
      `HTTP ${status}`,
    );
  });

  it.each([
    'Just a moment...',
    'Um momento…',
    'Attention Required! | Cloudflare',
    'Access denied',
  ])('reconhece bloqueio pelo título %s', (title) => {
    const html = `<html><head><title>${title}</title></head><body></body></html>`;
    expect(detectBlockedPage(html, 200)).toContain('título');
  });

  it.each([
    'Checking your browser before accessing',
    'Verifique se você é humano',
    'Enable JavaScript and cookies to continue',
    '_cf_chl_opt',
    'challenge-platform',
  ])('reconhece bloqueio pelo marcador %s', (marker) => {
    const html = `<html><body>${marker}</body></html>`;
    expect(detectBlockedPage(html, 200)).toContain('marcador');
  });

  it('retorna null para páginas normais ou sem HTML', () => {
    expect(detectBlockedPage('<html><body><h5>Vagas abertas</h5></body></html>', 200)).toBeNull();
    expect(detectBlockedPage('', 200)).toBeNull();
    expect(detectBlockedPage('', null)).toBeNull();
  });
});

describe('toScrapeError', () => {
  it('mantém instâncias de ScrapeError sem alteração', () => {
    const original = new ScrapeError('extraction', 'falha');
    expect(toScrapeError(original, 'contexto')).toBe(original);
  });

  it.each(['ECONNABORTED', 'ETIMEDOUT'])('classifica %s como timeout', (code) => {
    const error = Object.assign(new Error(code), { code });
    const converted = toScrapeError(error, 'contexto');
    expect(converted.kind).toBe('timeout');
    expect(converted.code).toBe(code);
  });

  it('classifica mensagem contendo timeout como timeout', () => {
    const error = toScrapeError(new Error('timeout of 500ms exceeded'), 'contexto');
    expect(error.kind).toBe('timeout');
  });

  it.each([
    'browserType.launch: boom',
    'connectOverCDP failed',
    "Executable doesn't exist at /ms-playwright",
    'Failed to launch chromium',
  ])('classifica falha de navegador %s como browser', (message) => {
    expect(toScrapeError(new Error(message), 'contexto').kind).toBe('browser');
  });

  it.each([
    'net::ERR_NAME_NOT_RESOLVED',
    'getaddrinfo ENOTFOUND talentus.insidesistemas.ai',
    'connect ECONNREFUSED 127.0.0.1:443',
  ])('classifica falha de rede %s como network', (message) => {
    const error = toScrapeError(new Error(message), 'contexto');
    expect(error.kind).toBe('network');
  });

  it('classifica erro genérico nas etapas de estrutura/extração como extração', () => {
    expect(toScrapeError(new Error('quebrou'), 'extrair', 'structure').kind).toBe(
      'extraction',
    );
    expect(toScrapeError(new Error('quebrou'), 'extrair', 'extract').kind).toBe(
      'extraction',
    );
    expect(toScrapeError(new Error('quebrou'), 'extrair', 'extract').stage).toBe(
      'extract',
    );
  });

  it('classifica erro genérico de carregamento como network preservando etapa', () => {
    const converted = toScrapeError(new Error('quebrou'), 'carregar', 'load');
    expect(converted.kind).toBe('network');
    expect(converted.message).toContain('Falha ao carregar');
    expect(converted.stage).toBe('load');
  });
});
