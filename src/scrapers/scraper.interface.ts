import type { JobOpportunity } from '../domain/job.js';

export type ScrapeSource = 'inside-page' | 'fiasul-page' | 'toledo-agency-page';
export type ScrapePageState = 'jobs' | 'empty';

export interface ScrapeResult {
  jobs: JobOpportunity[];
  /** Fonte efetivamente usada para extrair as vagas: a página pública renderizada. */
  source: ScrapeSource;
  /** "empty" só é retornado quando a página exibe a mensagem explícita de estado vazio. */
  pageState: ScrapePageState;
  /** Quantidade de cartões de vaga encontrados na listagem renderizada. */
  cardsFound: number;
}

export interface JobScraper {
  readonly company: string;
  scrape(): Promise<ScrapeResult>;
}
