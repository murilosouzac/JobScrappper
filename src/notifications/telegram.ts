import axios, { type AxiosRequestConfig } from 'axios';
import type { TelegramConfig } from '../config/env.js';

export class NotificationError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'NotificationError';
  }
}

export interface TelegramSender {
  sendMessage(text: string): Promise<void>;
}

export interface TelegramHttpResponse {
  status?: number;
  data?: unknown;
}

export interface TelegramHttpClient {
  post(
    url: string,
    data?: unknown,
    config?: AxiosRequestConfig,
  ): Promise<TelegramHttpResponse>;
}

export interface TelegramClientOptions extends TelegramConfig {
  timeoutMs: number;
  apiBaseUrl?: string;
  httpClient?: TelegramHttpClient;
}

export const TELEGRAM_API_BASE_URL = 'https://api.telegram.org';

/**
 * Remove segredos e URLs de mensagens de erro antes de logar ou propagar.
 * A URL da Bot API contém o token do bot, então nunca deve aparecer em logs.
 */
export function sanitizeTelegramError(error: unknown, botToken: string): string {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;

    if (status !== undefined) {
      const data = error.response?.data;
      const description =
        typeof data === 'object' &&
        data !== null &&
        'description' in data &&
        typeof (data as { description?: unknown }).description === 'string'
          ? (data as { description: string }).description
          : undefined;
      const suffix = description
        ? `: ${redactSecrets(description, botToken)}`
        : '';
      return `Telegram respondeu HTTP ${status}${suffix}`;
    }

    const code = error.code;
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
      return `Tempo limite excedido ao enviar notificação ao Telegram${code ? ` (${code})` : ''}.`;
    }
    if (code) {
      return `Falha de conexão com o Telegram (${code}).`;
    }
    return `Falha ao enviar notificação ao Telegram: ${redactSecrets(error.message, botToken)}.`;
  }

  const message = error instanceof Error ? error.message : String(error);
  return `Falha ao enviar notificação ao Telegram: ${redactSecrets(message, botToken)}.`;
}

function redactSecrets(text: string, botToken: string): string {
  let sanitized = text;
  if (botToken) {
    sanitized = sanitized.split(botToken).join('***');
  }
  sanitized = sanitized
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot***')
    .replace(/https?:\/\/\S+/g, '[url]')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitized.slice(0, 300);
}

/**
 * Cliente mínimo da Bot API do Telegram (sendMessage).
 * O token nunca é incluído em mensagens de erro, logs ou contexto.
 */
export class TelegramClient implements TelegramSender {
  private readonly botToken: string;
  private readonly chatId: string;
  private readonly timeoutMs: number;
  private readonly apiBaseUrl: string;
  private readonly http: TelegramHttpClient;

  constructor(options: TelegramClientOptions) {
    const botToken = options.botToken.trim();
    const chatId = options.chatId.trim();
    if (!botToken || !chatId) {
      throw new NotificationError('Telegram requer botToken e chatId.');
    }

    this.botToken = botToken;
    this.chatId = chatId;
    this.timeoutMs = options.timeoutMs;
    this.apiBaseUrl = (options.apiBaseUrl ?? TELEGRAM_API_BASE_URL).replace(/\/+$/, '');
    this.http =
      options.httpClient ??
      (axios.create() as unknown as TelegramHttpClient);
  }

  async sendMessage(text: string): Promise<void> {
    const url = `${this.apiBaseUrl}/bot${this.botToken}/sendMessage`;

    let response: TelegramHttpResponse;
    try {
      response = await this.http.post(
        url,
        {
          chat_id: this.chatId,
          text,
          disable_web_page_preview: false,
        },
        {
          timeout: this.timeoutMs,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    } catch (error) {
      throw new NotificationError(sanitizeTelegramError(error, this.botToken));
    }

    if (
      typeof response.status === 'number' &&
      (response.status < 200 || response.status >= 300)
    ) {
      throw new NotificationError(`Telegram respondeu HTTP ${response.status}`);
    }

    const data = response.data;
    if (
      typeof data === 'object' &&
      data !== null &&
      'ok' in data &&
      (data as { ok?: unknown }).ok === false
    ) {
      const description = (data as { description?: unknown }).description;
      const suffix =
        typeof description === 'string'
          ? `: ${redactSecrets(description, this.botToken)}`
          : '';
      throw new NotificationError(`Telegram rejeitou a mensagem${suffix}`);
    }

    // Só considera a entrega confirmada quando a Bot API responde ok=true.
    if (
      typeof data !== 'object' ||
      data === null ||
      (data as { ok?: unknown }).ok !== true
    ) {
      throw new NotificationError(
        'Telegram não confirmou o envio da mensagem (resposta sem ok=true).',
      );
    }
  }
}
