import type { JobOpportunity } from '../../domain/job.js';
import type { Logger } from '../../utils/logger.js';
import { normalizeUrl } from '../../utils/normalize-url.js';
import { ScrapeError, toScrapeError } from '../errors.js';
import { saveScrapeDiagnostics } from '../inside/diagnostics.js';
import type { JobScraper, ScrapeResult } from '../scraper.interface.js';
import { fetchFiasulPage, type FiasulPageFetcher } from './http.js';
import {
  cardToJob,
  parseDetailPage,
  parseListingPage,
  type DetailPageData,
  type ListingCard,
} from './parser.js';

export interface FiasulScraperOptions {
  targetUrl: string;
  company: string;
  timeoutMs: number;
  logger: Logger;
  diagnosticsDir: string;
  fetchPage?: FiasulPageFetcher;
  detailConcurrency?: number;
}

const DEFAULT_DETAIL_CONCURRENCY = 3;

export class FiasulScraper implements JobScraper {
  readonly company: string;

  private readonly targetUrl: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private readonly diagnosticsDir: string;
  private readonly fetchPage: FiasulPageFetcher;
  private readonly detailConcurrency: number;

  constructor(options: FiasulScraperOptions) {
    this.company = options.company;
    this.targetUrl = options.targetUrl;
    this.timeoutMs = options.timeoutMs;
    this.logger = options.logger;
    this.diagnosticsDir = options.diagnosticsDir;
    this.fetchPage = options.fetchPage ?? fetchFiasulPage;
    this.detailConcurrency = Math.max(
      1,
      options.detailConcurrency ?? DEFAULT_DETAIL_CONCURRENCY,
    );
  }

  async scrape(): Promise<ScrapeResult> {
    let lastHtml: string | null = null;
    let lastUrl: string | null = this.targetUrl;

    try {
      const listing = await this.fetchPage(this.targetUrl, this.timeoutMs);
      lastHtml = listing.html;
      lastUrl = listing.url;

      const parsed = parseListingPage(listing.html, listing.url || this.targetUrl);

      if (parsed.pageState === 'empty') {
        return {
          jobs: [],
          source: 'fiasul-page',
          pageState: 'empty',
          cardsFound: 0,
        };
      }

      const jobs = await this.collectDetails(parsed.cards);
      const uniqueJobs = this.deduplicateJobs(jobs);

      return {
        jobs: uniqueJobs,
        source: 'fiasul-page',
        pageState: 'jobs',
        cardsFound: parsed.cards.length,
      };
    } catch (error) {
      const scrapeError = toScrapeError(
        error,
        'extrair dados da página de vagas da Fiasul',
        'extract',
      );
      if (this.shouldSaveDiagnostics(scrapeError)) {
        saveScrapeDiagnostics({
          directory: this.diagnosticsDir,
          error: scrapeError,
          targetUrl: this.targetUrl,
          capture: {
            html: lastHtml,
            screenshot: null,
            pageUrl: lastUrl,
          },
          logger: this.logger,
        });
      }
      throw scrapeError;
    }
  }

  private shouldSaveDiagnostics(error: ScrapeError): boolean {
    return (
      error.kind === 'extraction' ||
      error.kind === 'blocked' ||
      error.kind === 'http'
    );
  }

  private async collectDetails(
    cards: readonly ListingCard[],
  ): Promise<JobOpportunity[]> {
    const results: JobOpportunity[] = new Array(cards.length);
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < cards.length) {
        const currentIndex = cursor;
        cursor += 1;
        const card = cards[currentIndex];
        if (!card) {
          continue;
        }
        const detail = await this.fetchDetailSafely(card);
        results[currentIndex] = {
          ...cardToJob(card, this.company, detail),
          sourceUrl: this.targetUrl,
          category: detail.area ?? card.area,
        };
      }
    };

    const workers = Array.from(
      { length: Math.min(this.detailConcurrency, cards.length) },
      () => worker(),
    );
    await Promise.all(workers);
    return results;
  }

  private async fetchDetailSafely(card: ListingCard): Promise<DetailPageData> {
    try {
      const page = await this.fetchPage(card.url, this.timeoutMs);
      return parseDetailPage(page.html);
    } catch (error) {
      this.logger.warn(
        'Não foi possível carregar os detalhes da vaga da Fiasul; usando dados da listagem.',
        {
          title: card.title,
          url: card.url,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return {};
    }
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
