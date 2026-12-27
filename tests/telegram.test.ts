import type { AxiosRequestConfig } from 'axios';
import { describe, expect, it } from 'vitest';
import {
  NotificationError,
  TelegramClient,
  sanitizeTelegramError,
  type TelegramHttpClient,
  type TelegramHttpResponse,
} from '../src/notifications/telegram.js';

interface RecordedPost {
  url: string;
  data?: unknown;
  config?: AxiosRequestConfig;
}

type FakeResponse = TelegramHttpResponse | Error | (() => TelegramHttpResponse);

function createHttp(response: FakeResponse): {
  http: TelegramHttpClient;
  calls: RecordedPost[];
} {
  const calls: RecordedPost[] = [];
  const http: TelegramHttpClient = {
    async post(url, data, config) {
      calls.push({ url, data, config });
      if (response instanceof Error) {
        throw response;
      }
      return typeof response === 'function' ? response() : response;
    },
  };
  return { http, calls };
}

const TOKEN = '123456:FAKE-token_abc-XYZ';
const CHAT_ID = '-1001234567890';

function createClient(response: FakeResponse): {
  client: TelegramClient;
  calls: RecordedPost[];
} {
  const { http, calls } = createHttp(response);
  const client = new TelegramClient({
    botToken: TOKEN,
    chatId: CHAT_ID,
    timeoutMs: 5000,
    httpClient: http,
  });
  return { client, calls };
}

async function captureError(promise: Promise<unknown>): Promise<NotificationError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationError);
    return error as NotificationError;
  }
  throw new Error('Esperava que o envio fosse rejeitado com NotificationError.');
}

function axiosHttpError(
  status: number,
  data: unknown,
  token = TOKEN,
): Error & { isAxiosError: true; response: unknown; config: unknown } {
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  return Object.assign(
    new Error(`Request failed with status code ${status} at ${url}`),
    {
      isAxiosError: true as const,
      code: 'ERR_BAD_REQUEST',
      config: { url, headers: { Authorization: `Bearer ${token}` } },
      response: { status, statusText: 'Error', data, headers: {}, config: {} },
    },
  );
}

describe('TelegramClient', () => {
  it('envia sendMessage com chat_id, texto e timeout, sem vazar o token', async () => {
    const { client, calls } = createClient({
      status: 200,
      data: { ok: true, result: { message_id: 1 } },
    });

    await expect(client.sendMessage('Nova vaga encontrada!')).resolves.toBeUndefined();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      url: `https://api.telegram.org/bot${TOKEN}/sendMessage`,
      data: {
        chat_id: CHAT_ID,
        text: 'Nova vaga encontrada!',
        disable_web_page_preview: false,
      },
      config: {
        timeout: 5000,
        headers: { 'Content-Type': 'application/json' },
      },
    });
  });

  it.each([
    ['sem o campo ok', { status: 200, data: {} }],
    ['ok não booleano', { status: 200, data: { ok: 'true' } }],
    ['ok ausente em resposta vazia', { status: 200, data: undefined }],
  ])('rejeita resposta de sucesso %s sem confirmação explícita ok=true', async (_label, response) => {
    const { client } = createClient(response);
    const error = await captureError(client.sendMessage('ok'));
    expect(error.message).toBe(
      'Telegram não confirmou o envio da mensagem (resposta sem ok=true).',
    );
  });

  it('rejeita quando a API responde ok=false', async () => {
    const { client } = createClient({
      status: 200,
      data: { ok: false, description: 'Bad Request: chat not found' },
    });

    const error = await captureError(client.sendMessage('oi'));

    expect(error.name).toBe('NotificationError');
    expect(error.message).toBe(
      'Telegram rejeitou a mensagem: Bad Request: chat not found',
    );
    expect(error.message).not.toContain(TOKEN);
  });

  it('sanitiza erro HTTP do Telegram: preserva status/descrição e remove token e URL', async () => {
    const { client } = createClient(
      axiosHttpError(400, {
        ok: false,
        error_code: 400,
        description: 'Bad Request: chat not found',
      }),
    );

    const error = await captureError(client.sendMessage('oi'));

    expect(error.message).toBe(
      'Telegram respondeu HTTP 400: Bad Request: chat not found',
    );
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).not.toContain('FAKE-token');
    expect(error.message).not.toContain('api.telegram.org');
    expect(error.message).not.toContain('Bearer');
    expect(error.message).not.toContain(CHAT_ID);
    expect(error.cause).toBeUndefined();
  });

  it('redige o token mesmo quando ele aparece na descrição ou em outra URL', async () => {
    const otherToken = '987654:OUTRO-token_secreto';
    const error = Object.assign(new Error('falhou'), {
      isAxiosError: true,
      response: {
        status: 401,
        data: {
          ok: false,
          description: `Unauthorized for bot${otherToken} at https://api.telegram.org/bot${otherToken}/sendMessage`,
        },
      },
    });
    const { client } = createClient(error);

    const notificationError = await captureError(client.sendMessage('oi'));

    expect(notificationError.message).toContain('HTTP 401');
    expect(notificationError.message).not.toContain(otherToken);
    expect(notificationError.message).not.toContain(TOKEN);
    expect(notificationError.message).not.toContain('https://');
  });

  it('classifica timeout como tempo limite excedido', async () => {
    const timeoutError = Object.assign(new Error('timeout of 5000ms exceeded'), {
      isAxiosError: true,
      code: 'ECONNABORTED',
    });
    const { client } = createClient(timeoutError);

    const error = await captureError(client.sendMessage('oi'));

    expect(error.message).toBe(
      'Tempo limite excedido ao enviar notificação ao Telegram (ECONNABORTED).',
    );
    expect(error.message).not.toContain(TOKEN);
  });

  it('classifica falha de conexão sem expor detalhes sensíveis', async () => {
    const networkError = Object.assign(
      new Error(`connect ECONNREFUSED via https://api.telegram.org/bot${TOKEN}/sendMessage`),
      { isAxiosError: true, code: 'ECONNREFUSED' },
    );
    const { client } = createClient(networkError);

    const error = await captureError(client.sendMessage('oi'));

    expect(error.message).toBe(
      'Falha de conexão com o Telegram (ECONNREFUSED).',
    );
    expect(error.message).not.toContain(TOKEN);
  });

  it('redige erros genéricos que contenham token ou URL', async () => {
    const { client } = createClient(
      new Error(
        `falha inesperada em https://api.telegram.org/bot${TOKEN}/sendMessage usando ${TOKEN}`,
      ),
    );

    const error = await captureError(client.sendMessage('oi'));

    expect(error.message).toMatch(/^Falha ao enviar notificação ao Telegram: /);
    expect(error.message).toContain('[url]');
    expect(error.message).not.toContain(TOKEN);
  });

  it('rejeita resposta sem exceção, mas com status fora de 2xx', async () => {
    const { client } = createClient({ status: 502, data: 'Bad Gateway' });

    const error = await captureError(client.sendMessage('oi'));

    expect(error.message).toBe('Telegram respondeu HTTP 502');
  });

  it('exige botToken e chatId no construtor', () => {
    expect(
      () =>
        new TelegramClient({
          botToken: '',
          chatId: CHAT_ID,
          timeoutMs: 1000,
        }),
    ).toThrowError(NotificationError);

    expect(
      () =>
        new TelegramClient({
          botToken: TOKEN,
          chatId: '   ',
          timeoutMs: 1000,
        }),
    ).toThrowError(NotificationError);
  });
});

describe('sanitizeTelegramError', () => {
  it('remove token, URLs e espaços extras de mensagens arbitrárias', () => {
    const sanitized = sanitizeTelegramError(
      new Error(`erro\n  https://api.telegram.org/bot${TOKEN}/sendMessage  ${TOKEN}`),
      TOKEN,
    );

    expect(sanitized).toBe('Falha ao enviar notificação ao Telegram: erro [url] ***.');
  });

  it('troca qualquer token no formato bot<id>:<segredo> por bot***', () => {
    const sanitized = sanitizeTelegramError(
      new Error('falha com bot777:segredo_qualquer aqui'),
      TOKEN,
    );

    expect(sanitized).toContain('bot***');
    expect(sanitized).not.toContain('segredo_qualquer');
  });
});
