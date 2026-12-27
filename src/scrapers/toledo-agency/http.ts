import axios from 'axios';
import { ScrapeError, toScrapeError } from '../errors.js';
import { detectBlockedPage } from '../inside/browser.js';
import type { FetchedPage } from '../fiasul/http.js';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
} as const;

export async function fetchToledoAgencyPage(
  url: string,
  timeoutMs: number,
): Promise<FetchedPage> {
  let status: number;
  let html: string;
  let finalUrl: string;

  try {
    const response = await axios.get<string>(url, {
      timeout: timeoutMs,
      responseType: 'text',
      headers: HEADERS,
      validateStatus: () => true,
    });
    status = response.status;
    html = typeof response.data === 'string' ? response.data : '';
    finalUrl =
      (response.request as { res?: { responseUrl?: string } } | undefined)?.res
        ?.responseUrl ?? url;
  } catch (error) {
    throw toScrapeError(error, 'carregar a página da Agência do Trabalhador de Toledo', 'load');
  }

  const blockedReason = detectBlockedPage(html, status);
  if (blockedReason) {
    throw new ScrapeError(
      'blocked',
      `Acesso automatizado bloqueado ou limitado (${blockedReason}) na Agência do Trabalhador de Toledo.`,
      { stage: 'load', code: status },
    );
  }
  if (status >= 400) {
    throw new ScrapeError(
      'http',
      `Resposta HTTP ${status} ao carregar as vagas da Agência do Trabalhador de Toledo.`,
      { stage: 'load', code: status },
    );
  }

  return { html, url: finalUrl, status };
}
