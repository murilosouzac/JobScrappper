import type { JobOpportunity } from '../../domain/job.js';
import type { Logger } from '../../utils/logger.js';
import { normalizeUrl } from '../../utils/normalize-url.js';
import { ScrapeError, toScrapeError } from '../errors.js';
import type { JobScraper, ScrapeResult } from '../scraper.interface.js';
import {
  createInsideBrowser,
  type BrowserSessionFactory,
  type DiagnosticsCapture,
  type InsideBrowserSession,
} from './browser.js';
import { saveScrapeDiagnostics } from './diagnostics.js';
import {
  extractExternalIdFromUrl,
  parseDetailPage,
  parseListingPage,
  type DetailPageData,
  type ListingCard,
} from './parser.js';

export interface InsideScraperOptions {
  targetUrl: string;
  company: string;
  timeoutMs: number;
  logger: Logger;
  diagnosticsDir: string;
  browserHeadless?: boolean;
  browserCdpUrl?: string | null;
  browserFactory?: BrowserSessionFactory;
  now?: () => Date;
}

/**
 * Scraper da página pública de carreiras da Inside Systems.
 *
 * Fluxo:
 *  1. Playwright abre a página pública, aguarda a renderização dinâmica e
 *     devolve o HTML final (sem contornar bloqueios ou desafios).
 *  2. Cheerio interpreta o HTML renderizado da listagem e encontra os cartões.
 *  3. Para cada cartão, o botão "Ver vaga" é acionado na própria interface e a
 *     nova aba de detalhes é renderizada e interpretada pelo Cheerio.
 *  4. A ausência de estrutura reconhecível nunca vira "zero vagas": gera erro
 *     de estrutura/extração com screenshot e HTML salvos para diagnóstico.
 *
 * Nenhuma API interna, endpoint privado ou fonte alternativa é consultado.
 */
export class InsideScraper implements JobScraper {
  readonly company: string;

  private readonly targetUrl: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private readonly diagnosticsDir: string;
  private readonly browserHeadless: boolean;
  private readonly browserCdpUrl: string | null;
  private readonly browserFactory: BrowserSessionFactory;
  private readonly now: () => Date;

  constructor(options: InsideScraperOptions) {
    this.targetUrl = options.targetUrl;
    this.company = options.company;
    this.timeoutMs = options.timeoutMs;
    this.logger = options.logger;
    this.diagnosticsDir = options.diagnosticsDir;
    this.browserHeadless = options.browserHeadless ?? true;
    this.browserCdpUrl = options.browserCdpUrl ?? null;
    this.browserFactory = options.browserFactory ?? createInsideBrowser;
    this.now = options.now ?? (() => new Date());
  }

  private createSession(): InsideBrowserSession {
    return this.browserFactory({
      targetUrl: this.targetUrl,
      timeoutMs: this.timeoutMs,
      headless: this.browserHeadless,
      cdpUrl: this.browserCdpUrl,
      logger: this.logger,
    });
  }

  async scrape(): Promise<ScrapeResult> {
    let session: InsideBrowserSession | null = null;

    try {
      session = this.createSession();

      this.logger.info('Acessando página de carreiras.', { url: this.targetUrl });
      const listing = await session.openListing();
      this.logger.info('Página renderizada.', {
        finalUrl: listing.url,
        status: listing.status,
      });

      const parsedListing = parseListingPage(listing.html);
      const cardsFound = parsedListing.cards.length;
      this.logger.info(
        `${cardsFound} cartão(ões) de vaga encontrado(s) na página.`,
        { cardsFound, pageState: parsedListing.pageState },
      );

      if (parsedListing.pageState === 'empty') {
        this.logger.info('0 vaga(s) extraída(s) da página.', {
          jobsExtracted: 0,
          cardsFound: 0,
        });
        return {
          jobs: [],
          source: 'inside-page',
          pageState: 'empty',
          cardsFound: 0,
        };
      }

      const jobs: JobOpportunity[] = [];
      for (const card of parsedListing.cards) {
        this.logger.debug('Abrindo detalhes da vaga.', {
          cardIndex: card.index,
          title: card.title,
        });
        const detailPage = await session.openJobDetail(card.index);
        const detail = parseDetailPage(detailPage.html);
        jobs.push(this.buildJob(card, detail, detailPage.url));
      }

      const uniqueJobs = this.deduplicateJobs(jobs);
      const duplicatesRemoved = jobs.length - uniqueJobs.length;
      if (duplicatesRemoved > 0) {
        this.logger.debug('Itens duplicados removidos durante a extração.', {
          duplicatesRemoved,
        });
      }

      this.logger.info(`${uniqueJobs.length} vaga(s) extraída(s) da página.`, {
        jobsExtracted: uniqueJobs.length,
        cardsFound,
        duplicatesRemoved,
      });

      return {
        jobs: uniqueJobs,
        source: 'inside-page',
        pageState: 'jobs',
        cardsFound,
      };
    } catch (error) {
      const scrapeError = toScrapeError(
        error,
        'extrair dados da página de carreiras',
        'extract',
      );

      let capture: DiagnosticsCapture = {
        html: null,
        screenshot: null,
        pageUrl: null,
      };
      if (session) {
        try {
          capture = await session.captureDiagnostics();
        } catch (diagnosticsError) {
          this.logger.warn('Falha ao capturar diagnóstico da página.', {
            error:
              diagnosticsError instanceof Error
                ? diagnosticsError.message
                : String(diagnosticsError),
          });
        }
      }

      saveScrapeDiagnostics({
        directory: this.diagnosticsDir,
        error: scrapeError,
        targetUrl: this.targetUrl,
        capture,
        logger: this.logger,
        now: this.now,
      });

      throw scrapeError;
    } finally {
      if (session) {
        await session.close().catch((error: unknown) => {
          this.logger.warn('Falha ao fechar o navegador.', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    }
  }

  private buildJob(
    card: ListingCard,
    detail: DetailPageData,
    detailUrl: string,
  ): JobOpportunity {
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeUrl(detailUrl);
    } catch {
      throw new ScrapeError(
        'extraction',
        `Erro de extração: URL inválida na página de detalhes da vaga "${card.title}".`,
        { stage: 'extract' },
      );
    }

    const job: JobOpportunity = {
      title: detail.title,
      url: detailUrl,
      company: this.company,
      sourceUrl: this.targetUrl,
    };
    if (normalizedUrl === '') {
      // normalizeUrl já valida; a checagem mantém o contrato explícito.
      throw new ScrapeError('extraction', 'Erro de extração: URL vazia.', {
        stage: 'extract',
      });
    }

    const externalId = extractExternalIdFromUrl(detailUrl);
    if (externalId) {
      job.externalId = externalId;
    }
    if (detail.description) {
      job.description = detail.description;
    }
    const location = detail.location ?? card.location;
    if (location) {
      job.location = location;
    }
    const modality = detail.modality ?? card.modality;
    if (modality) {
      job.modality = modality;
    }
    if (detail.contractType) {
      job.contractType = detail.contractType;
    }
    if (detail.publishedAt) {
      job.publishedAt = detail.publishedAt;
    }
    return job;
  }

  private deduplicateJobs(jobs: readonly JobOpportunity[]): JobOpportunity[] {
    const unique: JobOpportunity[] = [];
    const indexById = new Map<string, number>();
    const indexByUrl = new Map<string, number>();

    for (const job of jobs) {
      let urlKey: string;
      try {
        urlKey = normalizeUrl(job.url);
      } catch {
        continue;
      }

      const existingIndex =
        (job.externalId ? indexById.get(job.externalId) : undefined) ??
        indexByUrl.get(urlKey);

      if (existingIndex !== undefined) {
        const existing = unique[existingIndex];
        if (existing) {
          if (!existing.description && job.description) {
            existing.description = job.description;
          }
          if (!existing.location && job.location) {
            existing.location = job.location;
          }
          if (!existing.modality && job.modality) {
            existing.modality = job.modality;
          }
          if (!existing.contractType && job.contractType) {
            existing.contractType = job.contractType;
          }
          if (!existing.publishedAt && job.publishedAt) {
            existing.publishedAt = job.publishedAt;
          }
          if (!existing.externalId && job.externalId) {
            existing.externalId = job.externalId;
          }
          if (job.externalId) {
            indexById.set(job.externalId, existingIndex);
          }
          indexByUrl.set(urlKey, existingIndex);
        }
        continue;
      }

      const index = unique.length;
      unique.push({ ...job });
      if (job.externalId) {
        indexById.set(job.externalId, index);
      }
      indexByUrl.set(urlKey, index);
    }

    return unique;
  }
}

export { toScrapeError };
