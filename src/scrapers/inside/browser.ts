import * as cheerio from 'cheerio';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Response,
} from 'playwright';
import type { Logger } from '../../utils/logger.js';
import { ScrapeError, toScrapeError } from '../errors.js';
import { INSIDE_SELECTORS } from './selectors.js';

export interface RenderedPage {
  html: string;
  url: string;
  status: number | null;
}

export interface DiagnosticsCapture {
  html: string | null;
  screenshot: Buffer | null;
  pageUrl: string | null;
}

export interface BrowserSessionOptions {
  targetUrl: string;
  timeoutMs: number;
  headless: boolean;
  cdpUrl: string | null;
  logger: Logger;
}

export interface InsideBrowserSession {
  openListing(): Promise<RenderedPage>;
  openJobDetail(cardIndex: number): Promise<RenderedPage>;
  captureDiagnostics(): Promise<DiagnosticsCapture>;
  close(): Promise<void>;
}

export type BrowserSessionFactory = (
  options: BrowserSessionOptions,
) => InsideBrowserSession;

const LISTING_WAIT_MARKERS: readonly string[] = [
  INSIDE_SELECTORS.listingHeadingText,
  INSIDE_SELECTORS.emptyStateText,
  ...INSIDE_SELECTORS.challengeTitleTexts,
  ...INSIDE_SELECTORS.challengeBodyMarkers,
];

const BLOCKED_STATUS_CODES: readonly number[] = INSIDE_SELECTORS.blockedStatusCodes;

function blockedMessage(reason: string, code?: number): string {
  return `Acesso automatizado bloqueado ou limitado (${reason}) ao carregar a página de carreiras. A execução foi interrompida, sem tentativa de contornar a proteção.`;
}

/**
 * Identifica páginas de desafio/bloqueio (Cloudflare e similares) ou respostas
 * HTTP 403/429. Não tenta resolver nem contornar o desafio.
 */
export function detectBlockedPage(html: string, status: number | null): string | null {
  if (status !== null && BLOCKED_STATUS_CODES.includes(status)) {
    return `HTTP ${status}`;
  }

  if (!html) {
    return null;
  }

  const $ = cheerio.load(html);
  const title = $('title').text().trim().toLowerCase();
  for (const marker of INSIDE_SELECTORS.challengeTitleTexts) {
    if (title.includes(marker.toLowerCase())) {
      return `título "${marker}"`;
    }
  }
  for (const marker of INSIDE_SELECTORS.challengeBodyMarkers) {
    if (html.includes(marker)) {
      return `marcador "${marker}"`;
    }
  }
  return null;
}

/**
 * Sessão Playwright que abre a página pública, aguarda a renderização dinâmica
 * e coleta o HTML final. Quando `cdpUrl` é informado, conecta-se a um navegador
 * já aberto pelo usuário em vez de iniciar um novo.
 */
export class InsideBrowser implements InsideBrowserSession {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private popup: Page | null = null;

  constructor(private readonly options: BrowserSessionOptions) {}

  private async ensurePage(): Promise<Page> {
    if (!this.browser) {
      try {
        if (this.options.cdpUrl) {
          this.browser = await chromium.connectOverCDP(this.options.cdpUrl, {
            timeout: this.options.timeoutMs,
          });
          this.context =
            this.browser.contexts()[0] ??
            (await this.browser.newContext({ locale: 'pt-BR' }));
        } else {
          this.browser = await chromium.launch({
            headless: this.options.headless,
            timeout: this.options.timeoutMs,
          });
          this.context = await this.browser.newContext({ locale: 'pt-BR' });
        }
      } catch (error) {
        throw toScrapeError(error, 'iniciar o navegador', 'load');
      }
    }

    if (!this.context) {
      throw new ScrapeError('browser', 'Contexto do navegador não inicializado.', {
        stage: 'load',
      });
    }

    if (!this.page || this.page.isClosed()) {
      this.page = await this.context.newPage();
      this.page.setDefaultNavigationTimeout(this.options.timeoutMs);
      this.page.setDefaultTimeout(this.options.timeoutMs);
    }
    return this.page;
  }

  private async waitForListingRender(page: Page): Promise<void> {
    await page
      .waitForFunction(
        (markers) => {
          const title = document.title ?? '';
          const text = document.body?.innerText ?? '';
          return markers.some(
            (marker) => text.includes(marker) || title.includes(marker),
          );
        },
        [...LISTING_WAIT_MARKERS],
        { timeout: this.options.timeoutMs },
      )
      .catch(() => undefined);
  }

  private assertPageAllowed(html: string, status: number | null): void {
    const blockedReason = detectBlockedPage(html, status);
    if (blockedReason) {
      throw new ScrapeError('blocked', blockedMessage(blockedReason, status ?? undefined), {
        stage: 'load',
        code: status ?? 403,
      });
    }
    if (status !== null && status >= 400) {
      throw new ScrapeError(
        'http',
        `Resposta HTTP ${status} ao carregar a página de carreiras.`,
        { stage: 'load', code: status },
      );
    }
  }

  async openListing(): Promise<RenderedPage> {
    const page = await this.ensurePage();
    await this.closePopup();

    let response: Response | null;
    try {
      response = await page.goto(this.options.targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: this.options.timeoutMs,
      });
    } catch (error) {
      throw toScrapeError(error, 'carregar a página de carreiras', 'load');
    }

    await this.waitForListingRender(page);

    const html = await page.content();
    const url = page.url();
    const status = response?.status() ?? null;
    this.assertPageAllowed(html, status);

    return { html, url, status };
  }

  async openJobDetail(cardIndex: number): Promise<RenderedPage> {
    const page = await this.ensurePage();
    await this.closePopup();

    const timeout = this.options.timeoutMs;
    const heading = page
      .locator(INSIDE_SELECTORS.listingHeading)
      .filter({ hasText: INSIDE_SELECTORS.listingHeadingText })
      .first();
    const cards = heading
      .locator('xpath=..')
      .locator(INSIDE_SELECTORS.jobCard);
    const card = cards.nth(cardIndex);

    if ((await card.count()) === 0) {
      throw new ScrapeError(
        'extraction',
        `Erro de extração: cartão de vaga na posição ${cardIndex} não encontrado na listagem renderizada.`,
        { stage: 'extract' },
      );
    }

    const button = card
      .locator(INSIDE_SELECTORS.cardButton)
      .filter({ hasText: INSIDE_SELECTORS.cardButtonText })
      .first();

    try {
      await card.scrollIntoViewIfNeeded({ timeout });
      const popupPromise = page.waitForEvent('popup', { timeout });
      await button.click({ timeout });
      const popup = await popupPromise;
      this.popup = popup;
      popup.setDefaultNavigationTimeout(timeout);
      popup.setDefaultTimeout(timeout);

      await popup.waitForLoadState('domcontentloaded', { timeout }).catch(() => undefined);
      await popup
        .waitForFunction(
          (descriptionSelector) =>
            Boolean(
              document.querySelector(descriptionSelector) ||
                document.querySelector('h5'),
            ),
          INSIDE_SELECTORS.detailDescription,
          { timeout },
        )
        .catch(() => undefined);

      const html = await popup.content();
      const url = popup.url();
      const blockedReason = detectBlockedPage(html, null);
      if (blockedReason) {
        throw new ScrapeError('blocked', blockedMessage(blockedReason), {
          stage: 'load',
          code: 403,
        });
      }
      return { html, url, status: null };
    } catch (error) {
      if (error instanceof ScrapeError) {
        throw error;
      }
      throw toScrapeError(error, 'abrir os detalhes da vaga', 'extract');
    }
  }

  private async closePopup(): Promise<void> {
    const popup = this.popup;
    this.popup = null;
    if (popup && !popup.isClosed()) {
      await popup.close().catch(() => undefined);
    }
  }

  async captureDiagnostics(): Promise<DiagnosticsCapture> {
    const active =
      this.popup && !this.popup.isClosed() ? this.popup : this.page;
    if (!active) {
      return { html: null, screenshot: null, pageUrl: null };
    }

    let pageUrl: string | null = null;
    let html: string | null = null;
    let screenshot: Buffer | null = null;

    try {
      pageUrl = active.url();
    } catch {
      pageUrl = null;
    }
    try {
      html = await active.content();
    } catch {
      html = null;
    }
    try {
      screenshot = await active.screenshot({
        fullPage: true,
        type: 'png',
        timeout: Math.min(this.options.timeoutMs, 5_000),
      });
    } catch {
      screenshot = null;
    }

    return { html, screenshot, pageUrl };
  }

  async close(): Promise<void> {
    await this.closePopup();
    if (this.page && !this.page.isClosed()) {
      await this.page.close().catch(() => undefined);
    }
    this.page = null;
    this.context = null;

    if (this.browser) {
      const browser = this.browser;
      this.browser = null;
      await browser.close().catch(() => undefined);
    }
  }
}

export function createInsideBrowser(
  options: BrowserSessionOptions,
): InsideBrowserSession {
  return new InsideBrowser(options);
}
