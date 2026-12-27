import type { JobOpportunity } from '../../domain/job.js';
import type { JobScraper, ScrapeResult } from '../scraper.interface.js';
import { fetchToledoAgencyPage } from './http.js';
import { parseAgencyListing } from './parser.js';

export interface ToledoAgencyScraperOptions {
  targetUrl: string;
  timeoutMs: number;
  fetchPage?: typeof fetchToledoAgencyPage;
}

export class ToledoAgencyScraper implements JobScraper {
  readonly company = 'Agência do Trabalhador de Toledo';

  private readonly targetUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchPage: typeof fetchToledoAgencyPage;

  constructor(options: ToledoAgencyScraperOptions) {
    this.targetUrl = options.targetUrl;
    this.timeoutMs = options.timeoutMs;
    this.fetchPage = options.fetchPage ?? fetchToledoAgencyPage;
  }

  async scrape(): Promise<ScrapeResult> {
    const page = await this.fetchPage(this.targetUrl, this.timeoutMs);
    const listing = parseAgencyListing(page.html);
    const jobs: JobOpportunity[] = listing.jobs.map((item) => {
      // A prefeitura não publica links por cargo; este parâmetro preserva URLs
      // únicas no banco e continua abrindo a listagem oficial completa.
      const jobUrl = new URL(this.targetUrl);
      jobUrl.searchParams.set('jobwatcher_position', item.slug);
      return {
        title: item.title,
        url: jobUrl.toString(),
        company: this.company,
        sourceUrl: this.targetUrl,
        location: 'Toledo/PR',
        description: [
          `Quantidade divulgada pela Agência do Trabalhador: ${item.count}.`,
          item.note,
          'A página municipal não fornece link individual por cargo; abra a listagem oficial para confirmar disponibilidade e candidatura.',
        ].filter(Boolean).join(' '),
        externalId: `toledo-agency:${item.slug}`,
      };
    });

    return {
      jobs,
      source: 'toledo-agency-page',
      pageState: listing.pageState,
      cardsFound: jobs.length,
    };
  }
}
