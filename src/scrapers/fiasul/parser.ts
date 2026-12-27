import * as cheerio from 'cheerio';
import type { JobOpportunity } from '../../domain/job.js';
import { normalizeUrl } from '../../utils/normalize-url.js';
import { ScrapeError } from '../errors.js';
import { cleanInlineText, htmlToPlainText } from '../inside/parser.js';
import { FIASUL_SELECTORS } from './selectors.js';

export interface ListingCard {
  index: number;
  title: string;
  url: string;
  area?: string;
}

export interface ListingParseResult {
  pageState: 'jobs' | 'empty';
  cards: ListingCard[];
}

export interface DetailPageData {
  title?: string;
  description?: string;
  area?: string;
  shift?: string;
  city?: string;
}

function structureError(detail: string): ScrapeError {
  return new ScrapeError(
    'extraction',
    `Estrutura da página não identificada: ${detail}`,
    { stage: 'structure' },
  );
}

/**
 * Interpreta o HTML da página https://www.fiasul.com.br/trabalhe-conosco
 * e extrai os links das vagas abertas.
 *
 * Regras:
 *  - exige a presença de `section.vagas` para não confundir página quebrada com zero vagas;
 *  - cada vaga aparece como um link `<a>` dentro de `section.vagas div.col-12`;
 *  - o título vem da tag `<h3>` dentro do link e a área da tag `<p>`;
 *  - zero links com `section.vagas` presente é interpretado como estado vazio (`empty`).
 */
export function parseListingPage(html: string, baseUrl?: string): ListingParseResult {
  if (typeof html !== 'string' || html.trim() === '') {
    throw structureError('HTML vazio recebido da página de vagas da Fiasul.');
  }

  const $ = cheerio.load(html);
  const section = $(FIASUL_SELECTORS.listingSection);
  if (section.length === 0) {
    throw structureError(
      'seção de vagas da Fiasul (section.vagas) não encontrada no HTML.',
    );
  }

  const cards: ListingCard[] = [];
  const rawLinks = $(FIASUL_SELECTORS.listingCardLink);

  rawLinks.each((index, element) => {
    const link = $(element);
    const title = cleanInlineText(link.find('h3').text());
    const area = cleanInlineText(link.find('p').text());
    const rawUrl = link.attr('href')?.trim();

    if (!title || !rawUrl) {
      return;
    }

    let url = rawUrl;
    if (baseUrl && !/^https?:\/\//i.test(rawUrl)) {
      url = new URL(rawUrl, baseUrl).toString();
    }

    cards.push({
      index,
      title,
      url,
      ...(area ? { area } : {}),
    });
  });

  if (rawLinks.length > 0 && cards.length === 0) {
    throw structureError(
      'links de vagas encontrados na Fiasul, mas nenhum possui título e URL válidos.',
    );
  }

  if (cards.length === 0) {
    return {
      pageState: 'empty',
      cards: [],
    };
  }

  return {
    pageState: 'jobs',
    cards,
  };
}

/**
 * Interpreta o HTML da página de detalhes de uma vaga da Fiasul
 * (`/vaga/<slug>/<id>`), extraindo título, descrição e metadados (Área, Turno, Cidade).
 */
export function parseDetailPage(html: string): DetailPageData {
  if (typeof html !== 'string' || html.trim() === '') {
    return {};
  }

  const $ = cheerio.load(html);
  const title = cleanInlineText($(FIASUL_SELECTORS.detailTitle).first().text());
  const description = htmlToPlainText(
    $(FIASUL_SELECTORS.detailDescription).first().html(),
  );

  let area: string | undefined;
  let shift: string | undefined;
  let city: string | undefined;

  $(FIASUL_SELECTORS.detailInfoColumns).each((_index, element) => {
    const column = $(element);
    const label = cleanInlineText(column.find('span').first().text())?.toLowerCase();
    const value = cleanInlineText(column.find('strong').first().text());
    if (!label || !value) {
      return;
    }

    if (label === 'área' || label === 'area') {
      area = value;
    } else if (label === 'turno') {
      shift = value;
    } else if (label === 'cidade') {
      city = value;
    }
  });

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(area ? { area } : {}),
    ...(shift ? { shift } : {}),
    ...(city ? { city } : {}),
  };
}

/**
 * Extrai o identificador externo da URL de uma vaga da Fiasul
 * (formato /vaga/<slug>/<id>).
 */
export function extractExternalIdFromUrl(url: string): string | undefined {
  try {
    const { pathname } = new URL(url);
    const match = /^\/vaga\/[^/]+\/(\d+)\/?$/.exec(pathname);
    return match?.[1] || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Monta a descrição final combinando metadados (Área, Turno) quando presentes
 * e o texto principal da vaga.
 */
export function formatFiasulDescription(detail: DetailPageData): string | undefined {
  const headerLines: string[] = [];
  if (detail.area) {
    headerLines.push(`Área: ${detail.area}`);
  }
  if (detail.shift) {
    headerLines.push(`Turno: ${detail.shift}`);
  }

  if (headerLines.length === 0) {
    return detail.description;
  }
  if (!detail.description) {
    return headerLines.join('\n');
  }
  return `${headerLines.join('\n')}\n\n${detail.description}`;
}

/**
 * Converte um card da listagem (e seus detalhes opcionais) em um JobOpportunity.
 */
export function cardToJob(
  card: ListingCard,
  company: string,
  detail: DetailPageData = {},
): JobOpportunity {
  let normalizedUrl = card.url;
  try {
    normalizedUrl = normalizeUrl(card.url);
  } catch {
    // URL inválida; a validação/normalização posterior tratará o caso.
  }

  const location = detail.city ?? detail.area ?? card.area;
  const description = formatFiasulDescription({
    ...detail,
    area: detail.area ?? card.area,
  });

  const job: JobOpportunity = {
    title: detail.title ?? card.title,
    url: normalizedUrl,
    company,
  };

  const externalId = extractExternalIdFromUrl(card.url);
  if (externalId) {
    job.externalId = externalId;
  }
  if (location) {
    job.location = location;
  }
  if (description) {
    job.description = description;
  }

  return job;
}
