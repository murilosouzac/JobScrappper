import type { Logger } from '../utils/logger.js';
import { FiasulScraper } from './fiasul/scraper.js';
import { InsideScraper } from './inside/scraper.js';
import { ToledoAgencyScraper } from './toledo-agency/scraper.js';
import type { JobScraper } from './scraper.interface.js';

export interface ScraperFactoryContext {
  timeoutMs: number;
  logger: Logger;
  diagnosticsDir: string;
  browserHeadless: boolean;
  browserCdpUrl: string | null;
}

export interface CompanyScraperDefinition {
  /** Identificador curto estável usado em ENABLED_COMPANIES (ex.: "fiasul"). */
  id: string;
  /** Nome oficial da empresa salvo no banco e exibido nas notificações. */
  company: string;
  /** URL pública padrão da página de vagas. */
  defaultUrl: string;
  /** Define se a empresa participa das varreduras automáticas por padrão. */
  enabledByDefault: boolean;
  /** Motivo pelo qual a empresa está desabilitada por padrão, quando aplicável. */
  disabledReason?: string;
  /** Fábrica do scraper da empresa. */
  createScraper: (context: ScraperFactoryContext, targetUrl?: string) => JobScraper;
}

/**
 * Catálogo central de empresas monitoráveis.
 *
 * Para adicionar uma nova empresa no futuro:
 *  1. Implemente `JobScraper` em `src/scrapers/<empresa>/scraper.ts`;
 *  2. Adicione uma entrada neste array.
 */
export const COMPANY_SCRAPER_REGISTRY: readonly CompanyScraperDefinition[] = [
  {
    id: 'fiasul',
    company: 'Fiasul',
    defaultUrl: 'https://www.fiasul.com.br/trabalhe-conosco',
    enabledByDefault: true,
    createScraper: (context, targetUrl) =>
      new FiasulScraper({
        targetUrl: targetUrl ?? 'https://www.fiasul.com.br/trabalhe-conosco',
        company: 'Fiasul',
        timeoutMs: context.timeoutMs,
        logger: context.logger,
        diagnosticsDir: context.diagnosticsDir,
      }),
  },
  {
    id: 'inside',
    company: 'Inside Systems',
    defaultUrl: 'https://talentus.insidesistemas.ai/carreiras',
    enabledByDefault: false,
    disabledReason:
      'Desabilitada por padrão devido ao bloqueio Cloudflare na página pública.',
    createScraper: (context, targetUrl) =>
      new InsideScraper({
        targetUrl: targetUrl ?? 'https://talentus.insidesistemas.ai/carreiras',
        company: 'Inside Systems',
        timeoutMs: context.timeoutMs,
        logger: context.logger,
        diagnosticsDir: context.diagnosticsDir,
        browserHeadless: context.browserHeadless,
        browserCdpUrl: context.browserCdpUrl,
      }),
  },
  {
    id: 'toledo-agency',
    company: 'Agência do Trabalhador de Toledo',
    defaultUrl:
      'https://www.toledo.pr.gov.br/servicos/cidadao/agencia_do_trabalhador/vagas-de-emprego-disponiveis',
    enabledByDefault: true,
    createScraper: (context, targetUrl) =>
      new ToledoAgencyScraper({
        targetUrl:
          targetUrl ??
          'https://www.toledo.pr.gov.br/servicos/cidadao/agencia_do_trabalhador/vagas-de-emprego-disponiveis',
        timeoutMs: context.timeoutMs,
      }),
  },
];

export function listRegisteredCompanyIds(): string[] {
  return COMPANY_SCRAPER_REGISTRY.map((entry) => entry.id);
}

export function findCompanyDefinition(
  id: string,
): CompanyScraperDefinition | undefined {
  const normalized = id.trim().toLowerCase();
  return COMPANY_SCRAPER_REGISTRY.find((entry) => entry.id === normalized);
}

export interface ResolveScrapersOptions {
  enabledCompanyIds: readonly string[] | null;
  context: ScraperFactoryContext;
  /** Sobrescrita opcional de URL por empresa (ex.: TARGET_URL quando há 1 empresa). */
  urlOverrides?: Readonly<Record<string, string>>;
}

export function resolveEnabledScrapers(
  options: ResolveScrapersOptions,
): JobScraper[] {
  const definitions =
    options.enabledCompanyIds && options.enabledCompanyIds.length > 0
      ? options.enabledCompanyIds.map((id) => {
          const found = findCompanyDefinition(id);
          if (!found) {
            throw new Error(
              `Empresa desconhecida em ENABLED_COMPANIES: "${id}". Valores disponíveis: ${listRegisteredCompanyIds().join(', ')}.`,
            );
          }
          return found;
        })
      : COMPANY_SCRAPER_REGISTRY.filter((entry) => entry.enabledByDefault);

  return definitions.map((definition) =>
    definition.createScraper(
      options.context,
      options.urlOverrides?.[definition.id],
    ),
  );
}
