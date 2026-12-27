import * as cheerio from 'cheerio';
import { ScrapeError } from '../errors.js';
import { INSIDE_SELECTORS } from './selectors.js';

export interface ListingCard {
  /** Posição do cartão no DOM da listagem, usada para clicar em "Ver vaga". */
  index: number;
  title: string;
  modality?: string;
  location?: string;
}

export interface ListingParseResult {
  pageState: 'jobs' | 'empty';
  cards: ListingCard[];
}

export interface DetailPageData {
  title: string;
  company?: string;
  description?: string;
  location?: string;
  modality?: string;
  contractType?: string;
  publishedAt?: string;
}

type ChipInfo = {
  modality?: string;
  location?: string;
};

type CheerioSelection = ReturnType<cheerio.CheerioAPI>;

/**
 * Remove tags e normaliza espaços, preservando quebras de linha e itens de lista.
 * Usado para transformar a descrição HTML renderizada em texto legível no banco.
 */
export function htmlToPlainText(html: unknown): string | undefined {
  if (typeof html !== 'string' || html.trim() === '') {
    return undefined;
  }

  const $ = cheerio.load(html);
  $('script, style').remove();
  $('br').replaceWith('\n');
  $('li').each((_index, element) => {
    $(element).prepend('• ').append('\n');
  });
  $('p, div, h1, h2, h3, h4, h5, h6, ul, ol, tr').each((_index, element) => {
    $(element).append('\n');
  });

  const text = $.root()
    .text()
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();

  return text.length > 0 ? text : undefined;
}

export function cleanInlineText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > 0 ? normalized : undefined;
}

function structureError(detail: string): ScrapeError {
  return new ScrapeError(
    'extraction',
    `Estrutura da página não identificada: ${detail}`,
    { stage: 'structure' },
  );
}

function extractionError(detail: string): ScrapeError {
  return new ScrapeError('extraction', `Erro de extração: ${detail}`, {
    stage: 'extract',
  });
}

function extractChipInfo($: cheerio.CheerioAPI, container: CheerioSelection): ChipInfo {
  let modality: string | undefined;
  let location: string | undefined;
  let locationCandidate: string | undefined;

  container.find(INSIDE_SELECTORS.chip).each((_index, chipElement) => {
    const chip = $(chipElement);
    if (chip.hasClass(INSIDE_SELECTORS.chipInfoClass)) {
      return;
    }

    const label =
      cleanInlineText(chip.find(INSIDE_SELECTORS.chipLabel).first().text()) ??
      cleanInlineText(chip.text());
    if (!label) {
      return;
    }

    if (chip.hasClass(INSIDE_SELECTORS.chipFilledClass)) {
      modality ??= label;
      return;
    }

    if (chip.hasClass(INSIDE_SELECTORS.chipPrimaryClass)) {
      // Chip de área na listagem; não é localização nem modalidade.
      return;
    }

    if (chip.find(INSIDE_SELECTORS.locationIcon).length > 0) {
      location ??= label;
      return;
    }

    if (
      location === undefined &&
      locationCandidate === undefined &&
      chip.hasClass(INSIDE_SELECTORS.chipOutlinedDefaultClass)
    ) {
      locationCandidate = label;
    }
  });

  const info: ChipInfo = {};
  if (modality) {
    info.modality = modality;
  }
  const resolvedLocation = location ?? locationCandidate;
  if (resolvedLocation) {
    info.location = resolvedLocation;
  }
  return info;
}

/**
 * Extrai a mensagem de modalidade de trabalho do texto da descrição, usada
 * como fallback quando a página não exibe o chip correspondente.
 */
export function parseModalityFromDescription(
  description: string | undefined,
): string | undefined {
  if (!description) {
    return undefined;
  }
  const match = /Modalidade de trabalho:\s*([^\n]+)/i.exec(description);
  if (!match?.[1]) {
    return undefined;
  }
  return cleanInlineText(match[1])?.replace(/[.;,\s]+$/, '');
}

/**
 * Extrai o tipo de contratação do texto da descrição
 * ("Modalidade de Contratação: CLT.").
 */
export function parseContractTypeFromDescription(
  description: string | undefined,
): string | undefined {
  if (!description) {
    return undefined;
  }
  const match = /Modalidade de Contrata[cç][aã]o:\s*([^\n]+)/i.exec(description);
  if (!match?.[1]) {
    return undefined;
  }
  return cleanInlineText(match[1])?.replace(/[.;,\s]+$/, '');
}

export function extractExternalIdFromUrl(url: string): string | undefined {
  try {
    const { pathname } = new URL(url);
    const match = /^\/vaga\/([^/]+)\/?$/.exec(pathname);
    if (!match?.[1]) {
      return undefined;
    }
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}

/**
 * Interpreta o HTML já renderizado da listagem de carreiras.
 *
 * Regras:
 *  - cartões encontrados dentro do container do título "Vagas abertas" viram vagas;
 *  - zero cartões + mensagem explícita de estado vazio é sucesso sem vagas;
 *  - qualquer outra estrutura (inclusive shell sem renderizar, página de erro
 *    ou mensagem apenas de filtro) é erro de estrutura, nunca "zero vagas".
 */
export function parseListingPage(html: string): ListingParseResult {
  if (typeof html !== 'string' || html.trim() === '') {
    throw structureError('HTML vazio recebido da página de carreiras.');
  }

  const $ = cheerio.load(html);
  const bodyText = cleanInlineText($('body').text()) ?? '';

  const heading = $(INSIDE_SELECTORS.listingHeading)
    .filter(
      (_index, element) =>
        cleanInlineText($(element).text()) === INSIDE_SELECTORS.listingHeadingText,
    )
    .first();

  const cardsContainer = heading.length > 0 ? heading.parent() : null;
  const cardElements = cardsContainer
    ? cardsContainer.find(INSIDE_SELECTORS.jobCard)
    : null;
  const cardsFound = cardElements ? cardElements.length : 0;

  if (cardsFound > 0 && cardElements) {
    const cards: ListingCard[] = [];
    cardElements.each((index, cardElement) => {
      const card = $(cardElement);
      const title = cleanInlineText(
        card.find(INSIDE_SELECTORS.cardTitle).first().text(),
      );
      if (!title) {
        throw extractionError(
          `cartão de vaga na posição ${index} não possui título reconhecível.`,
        );
      }

      const chips = extractChipInfo($, card);
      const listingCard: ListingCard = { index, title };
      if (chips.modality) {
        listingCard.modality = chips.modality;
      }
      if (chips.location) {
        listingCard.location = chips.location;
      }
      cards.push(listingCard);
    });

    return { pageState: 'jobs', cards };
  }

  if (bodyText.includes(INSIDE_SELECTORS.emptyStateText)) {
    return { pageState: 'empty', cards: [] };
  }

  if (heading.length === 0) {
    throw structureError(
      `título "${INSIDE_SELECTORS.listingHeadingText}" não encontrado na página de carreiras. A página pode ter sido bloqueada, reformulada ou não ter renderizado o conteúdo dinâmico.`,
    );
  }

  throw structureError(
    'nenhum cartão de vaga nem mensagem explícita de estado vazio foram encontrados na listagem.',
  );
}

/**
 * Interpreta o HTML já renderizado da página de detalhes de uma vaga.
 * O título é obrigatório; os demais campos são extraídos quando disponíveis.
 */
export function parseDetailPage(html: string): DetailPageData {
  if (typeof html !== 'string' || html.trim() === '') {
    throw extractionError('HTML vazio recebido da página de detalhes da vaga.');
  }

  const $ = cheerio.load(html);
  const titleElement = $(INSIDE_SELECTORS.detailTitle).first();
  const title = cleanInlineText(titleElement.text());
  if (!title) {
    throw extractionError(
      `título da vaga não encontrado na página de detalhes (${INSIDE_SELECTORS.detailTitle}).`,
    );
  }

  const header = titleElement.parent();
  const company = cleanInlineText(
    titleElement.next(INSIDE_SELECTORS.detailCompany).first().text(),
  );
  const chips = extractChipInfo($, header);

  const descriptionElement = $(INSIDE_SELECTORS.detailDescription).first();
  const description =
    descriptionElement.length > 0
      ? htmlToPlainText(descriptionElement.html() ?? descriptionElement.text())
      : undefined;

  let publishedAt = cleanInlineText(
    $(INSIDE_SELECTORS.detailPublishedTime).first().attr('datetime') ??
      $(INSIDE_SELECTORS.detailPublishedTime).first().text(),
  );
  if (!publishedAt) {
    publishedAt = cleanInlineText(
      $(INSIDE_SELECTORS.detailPublishedMeta).first().attr('content'),
    );
  }

  const detail: DetailPageData = { title };
  if (company) {
    detail.company = company;
  }
  if (description) {
    detail.description = description;
  }
  if (chips.location) {
    detail.location = chips.location;
  }
  const modality =
    chips.modality ?? parseModalityFromDescription(description);
  if (modality) {
    detail.modality = modality;
  }
  const contractType = parseContractTypeFromDescription(description);
  if (contractType) {
    detail.contractType = contractType;
  }
  if (publishedAt) {
    detail.publishedAt = publishedAt;
  }
  return detail;
}
