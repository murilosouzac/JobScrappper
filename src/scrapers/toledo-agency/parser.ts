import * as cheerio from 'cheerio';
import { cleanInlineText } from '../inside/parser.js';
import { ScrapeError } from '../errors.js';

export interface AgencyListingJob {
  title: string;
  count: number;
  slug: string;
  note?: string;
}

export interface AgencyListingResult {
  pageState: 'jobs' | 'empty';
  jobs: AgencyListingJob[];
}

function structureError(detail: string): ScrapeError {
  return new ScrapeError(
    'extraction',
    `Estrutura da página da Agência do Trabalhador de Toledo não identificada: ${detail}`,
    { stage: 'structure' },
  );
}

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * A página municipal publica uma listagem textual de cargos e quantidades,
 * sem URL individual de candidatura. O parser valida a assinatura da página
 * para que uma mudança de layout nunca seja confundida com lista vazia.
 */
export function parseAgencyListing(html: string): AgencyListingResult {
  if (typeof html !== 'string' || html.trim() === '') {
    throw structureError('HTML vazio recebido.');
  }

  const $ = cheerio.load(html);
  const content = $('.node__content .field--name-body').first();
  if (content.length === 0) {
    throw structureError('conteúdo principal (.node__content .field--name-body) não encontrado.');
  }

  const bodyText = cleanInlineText(content.text()) ?? '';
  const normalizedBodyText = normalizeText(bodyText);
  if (!/vagas disponiveis na agencia do trabalhador de toledo/.test(normalizedBodyText)) {
    throw structureError('título oficial "Vagas disponíveis na Agência do Trabalhador de Toledo" não encontrado.');
  }

  const jobs: AgencyListingJob[] = [];
  content.find('p').each((_paragraphIndex, paragraph) => {
    const rawHtml = $(paragraph).html() ?? '';
    const lines = rawHtml.split(/<br\s*\/?\s*>/i);
    for (const rawLine of lines) {
      const fragment = cheerio.load(`<root>${rawLine}</root>`);
      const line = cleanInlineText(fragment('root').text())?.replace(/\u00a0/g, ' ');
      if (!line || /^vagas disponiveis/i.test(normalizeText(line)) || /^\*/.test(line)) {
        continue;
      }

      const match = /^(.*?)\s+(\d+)\s*$/.exec(line);
      if (!match?.[1] || !match[2]) {
        continue;
      }

      const rawTitle = cleanInlineText(match[1]);
      if (!rawTitle) continue;
      const pcdPrefix = /^\(exclusiva pcd ou reabilitado pelo inss\)\s*/i;
      const hasPcdNote = pcdPrefix.test(rawTitle);
      const title = rawTitle.replace(pcdPrefix, '').trim();
      const slug = slugify(title);
      if (!title || !slug) continue;

      jobs.push({
        title,
        count: Number(match[2]),
        slug,
        ...(hasPcdNote ? { note: 'Vaga exclusiva para PCD ou reabilitado pelo INSS.' } : {}),
      });
    }
  });

  if (jobs.length === 0) {
    if (/nenhuma vaga|sem vagas disponiveis/.test(normalizedBodyText)) {
      return { pageState: 'empty', jobs: [] };
    }
    throw structureError('nenhum cargo com quantidade foi reconhecido no conteúdo.');
  }

  const unique = new Map<string, AgencyListingJob>();
  for (const job of jobs) {
    if (!unique.has(job.slug)) unique.set(job.slug, job);
  }
  return { pageState: 'jobs', jobs: [...unique.values()] };
}
