import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from '../../utils/logger.js';
import type { ScrapeError } from '../errors.js';
import type { DiagnosticsCapture } from './browser.js';

export interface SaveDiagnosticsInput {
  directory: string;
  error: ScrapeError;
  targetUrl: string;
  capture: DiagnosticsCapture;
  logger: Logger;
  now?: () => Date;
}

function fileTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/**
 * Salva evidências de uma falha de scraping: screenshot e HTML da página no
 * momento do erro, além de um JSON com metadados (sem segredos). Uma falha ao
 * gravar diagnóstico nunca substitui o erro original.
 */
export function saveScrapeDiagnostics(input: SaveDiagnosticsInput): string[] {
  const { directory, error, targetUrl, capture, logger } = input;
  const now = input.now ?? (() => new Date());
  const timestamp = fileTimestamp(now());
  const suffix = error.stage ?? error.kind;
  const baseName = `scrape-error-${timestamp}-${suffix}`;

  try {
    mkdirSync(directory, { recursive: true });
    const files: string[] = [];

    const htmlPath = join(directory, `${baseName}.html`);
    if (capture.html !== null) {
      writeFileSync(htmlPath, capture.html, 'utf8');
      files.push(htmlPath);
    }

    const screenshotPath = join(directory, `${baseName}.png`);
    if (capture.screenshot !== null) {
      writeFileSync(screenshotPath, capture.screenshot);
      files.push(screenshotPath);
    }

    const metadataPath = join(directory, `${baseName}.json`);
    writeFileSync(
      metadataPath,
      JSON.stringify(
        {
          timestamp: now().toISOString(),
          targetUrl,
          finalUrl: capture.pageUrl,
          stage: error.stage ?? null,
          kind: error.kind,
          code: error.code ?? null,
          message: error.message,
          files: {
            html: capture.html !== null ? htmlPath : null,
            screenshot: capture.screenshot !== null ? screenshotPath : null,
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    files.push(metadataPath);

    logger.info('Diagnóstico da falha salvo.', { directory, files });
    return files;
  } catch (diagnosticsError) {
    logger.warn('Falha ao salvar diagnóstico da página.', {
      directory,
      error:
        diagnosticsError instanceof Error
          ? diagnosticsError.message
          : String(diagnosticsError),
    });
    return [];
  }
}
