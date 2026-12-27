export type ScrapeErrorKind =
  | 'network'
  | 'timeout'
  | 'http'
  | 'blocked'
  | 'browser'
  | 'extraction';

export type ScrapeErrorStage = 'load' | 'structure' | 'extract';

export interface ScrapeErrorOptions {
  cause?: unknown;
  code?: string | number;
  stage?: ScrapeErrorStage;
}

/**
 * Erros de scraping são classificados por tipo e etapa para que uma falha de
 * rede, um bloqueio, uma renderização quebrada ou uma mudança de HTML nunca
 * sejam confundidos com "página sem vagas". A etapa também orienta a mensagem
 * de log exigida em cada caso.
 */
export class ScrapeError extends Error {
  readonly kind: ScrapeErrorKind;
  readonly code?: string | number;
  readonly stage?: ScrapeErrorStage;

  constructor(kind: ScrapeErrorKind, message: string, options: ScrapeErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ScrapeError';
    this.kind = kind;
    if (options.code !== undefined) {
      this.code = options.code;
    }
    if (options.stage !== undefined) {
      this.stage = options.stage;
    }
  }
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') {
      return String(code);
    }
  }
  return undefined;
}

function compactMessage(message: string): string {
  return message.replace(/\s+/g, ' ').trim().slice(0, 400);
}

/**
 * Converte falhas do navegador/rede em ScrapeError classificado. As mensagens
 * não incluem headers, tokens ou credenciais.
 */
export function toScrapeError(
  error: unknown,
  context: string,
  stage: ScrapeErrorStage = 'load',
): ScrapeError {
  if (error instanceof ScrapeError) {
    return error;
  }

  const code = getErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = compactMessage(rawMessage);

  if (
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT' ||
    /timeout|tempo limite|exceeded/i.test(message)
  ) {
    return new ScrapeError('timeout', `Tempo limite excedido ao ${context}.`, {
      cause: error,
      stage,
      ...(code ? { code } : {}),
    });
  }

  if (
    /browserType\.launch|connectOverCDP|Executable doesn't exist|Failed to launch|browser has been closed|Target page, context or browser has been closed/i.test(
      message,
    )
  ) {
    return new ScrapeError(
      'browser',
      `Falha no navegador ao ${context}: ${message}`,
      {
        cause: error,
        stage,
        ...(code ? { code } : {}),
      },
    );
  }

  if (
    /net::ERR_|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/i.test(
      message,
    )
  ) {
    return new ScrapeError(
      'network',
      `Falha de conexão ao ${context}: ${message}`,
      {
        cause: error,
        stage,
        ...(code ? { code } : {}),
      },
    );
  }

  if (stage === 'extract' || stage === 'structure') {
    return new ScrapeError('extraction', `Erro de extração ao ${context}: ${message}`, {
      cause: error,
      stage,
      ...(code ? { code } : {}),
    });
  }

  return new ScrapeError('network', `Falha ao ${context}: ${message}`, {
    cause: error,
    stage,
    ...(code ? { code } : {}),
  });
}
