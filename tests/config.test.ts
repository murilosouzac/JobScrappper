import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_COMPANY,
  DEFAULT_DIAGNOSTICS_DIR,
  DEFAULT_TARGET_URL,
  loadConfig as loadRawConfig,
} from '../src/config/env.js';

const DB_URL = 'postgres://u:p@localhost/db';
const loadConfig = (env: NodeJS.ProcessEnv) => loadRawConfig({ DATABASE_URL: DB_URL, ...env });

describe('loadConfig', () => {
  it('exige DATABASE_URL do Postgres', () => {
    expect(() => loadRawConfig({})).toThrowError(/DATABASE_URL/);
  });

  it('aplica os valores padrão quando o ambiente está vazio', () => {
    const config = loadConfig({});

    expect(config).toMatchObject({
      nodeEnv: 'production',
      scanIntervalHours: 24,
      enabledCompanies: null,
      targetCompany: DEFAULT_COMPANY,
      targetUrl: DEFAULT_TARGET_URL,
      hasExplicitTargetUrl: false,
      telegram: null,
      requestTimeoutMs: 20_000,
      logLevel: 'info',
      databaseUrl: 'postgres://u:p@localhost/db',
      timezone: 'America/Sao_Paulo',
      runOnStart: true,
      diagnosticsDir: DEFAULT_DIAGNOSTICS_DIR,
      playwrightHeadless: true,
      browserCdpUrl: null,
      warnings: [],
    });
    expect(config.targetUrl).toBe('https://www.fiasul.com.br/trabalhe-conosco');
    expect(config.targetCompany).toBe('Fiasul');
    expect(config.diagnosticsDir).toBe('./data/diagnostics');
  });

  it('aceita ENABLED_COMPANIES válido e remove duplicatas', () => {
    const config = loadConfig({ ENABLED_COMPANIES: ' fiasul, inside , fiasul ' });
    expect(config.enabledCompanies).toEqual(['fiasul', 'inside']);
  });

  it('rejeita empresa desconhecida em ENABLED_COMPANIES', () => {
    expect(() => loadConfig({ ENABLED_COMPANIES: 'fiasul,desconhecida' })).toThrowError(
      /ENABLED_COMPANIES/,
    );
  });

  it.each(['1', '6', '12', '24'])(
    'aceita SCAN_INTERVAL_HOURS=%s',
    (raw) => {
      expect(loadConfig({ SCAN_INTERVAL_HOURS: raw }).scanIntervalHours).toBe(
        Number(raw),
      );
    },
  );

  it('usa o padrão de 24 horas quando SCAN_INTERVAL_HOURS está vazio', () => {
    expect(loadConfig({ SCAN_INTERVAL_HOURS: '   ' }).scanIntervalHours).toBe(24);
  });

  it.each(['0', '2', '3', '5', '48', '6.5', 'abc', '-6'])(
    'rejeita SCAN_INTERVAL_HOURS inválido: %s',
    (raw) => {
      expect(() => loadConfig({ SCAN_INTERVAL_HOURS: raw })).toThrowError(
        /SCAN_INTERVAL_HOURS/,
      );
    },
  );

  it('aceita timeout entre 1000 e 120000 ms e rejeita fora do intervalo', () => {
    expect(loadConfig({ REQUEST_TIMEOUT_MS: '1000' }).requestTimeoutMs).toBe(1000);
    expect(loadConfig({ REQUEST_TIMEOUT_MS: '120000' }).requestTimeoutMs).toBe(
      120_000,
    );

    for (const raw of ['999', '120001', '0', '-1', 'abc', '20.5']) {
      expect(() => loadConfig({ REQUEST_TIMEOUT_MS: raw })).toThrowError(
        /REQUEST_TIMEOUT_MS/,
      );
    }
  });

  it('valida TIMEZONE como identificador IANA', () => {
    expect(loadConfig({ TIMEZONE: 'UTC' }).timezone).toBe('UTC');
    expect(loadConfig({ TIMEZONE: 'America/Sao_Paulo' }).timezone).toBe(
      'America/Sao_Paulo',
    );

    for (const raw of ['Marte/Olympus', 'America/Cidade_Inexistente', 'UTC+3']) {
      expect(() => loadConfig({ TIMEZONE: raw })).toThrowError(/TIMEZONE/);
    }
  });

  it('habilita o Telegram somente quando token e chat ID estão preenchidos', () => {
    const config = loadConfig({
      TELEGRAM_BOT_TOKEN: '  123456:token-ficticio  ',
      TELEGRAM_CHAT_ID: ' 987654321 ',
    });
    expect(config.telegram).toEqual({
      botToken: '123456:token-ficticio',
      chatId: '987654321',
    });
    expect(config.warnings).toEqual([]);
  });

  it('trata Telegram vazio como desabilitado, sem avisos', () => {
    const config = loadConfig({
      TELEGRAM_BOT_TOKEN: '   ',
      TELEGRAM_CHAT_ID: '',
    });
    expect(config.telegram).toBeNull();
    expect(config.warnings).toEqual([]);
  });

  it('avisa e desabilita quando apenas uma das variáveis do Telegram existe', () => {
    const onlyToken = loadConfig({ TELEGRAM_BOT_TOKEN: '123:abc' });
    expect(onlyToken.telegram).toBeNull();
    expect(onlyToken.warnings).toHaveLength(1);
    expect(onlyToken.warnings[0]).toMatch(/parcialmente configurado/);
    expect(onlyToken.warnings[0]).not.toContain('123:abc');

    const onlyChat = loadConfig({ TELEGRAM_CHAT_ID: '999' });
    expect(onlyChat.telegram).toBeNull();
    expect(onlyChat.warnings).toHaveLength(1);
    expect(onlyChat.warnings[0]).not.toContain('999');
  });

  it('valida TARGET_URL', () => {
    for (const raw of ['nao-e-url', 'ftp://exemplo.com/', 'javascript:alert(1)']) {
      expect(() => loadConfig({ TARGET_URL: raw })).toThrowError(/TARGET_URL/);
    }

    expect(
      loadConfig({ TARGET_URL: 'https://exemplo.com/carreiras' }).targetUrl,
    ).toBe('https://exemplo.com/carreiras');
  });

  it('aceita BROWSER_CDP_URL vazio ou com protocolos suportados e rejeita inválidos', () => {
    expect(loadConfig({ BROWSER_CDP_URL: '   ' }).browserCdpUrl).toBeNull();

    for (const raw of [
      'http://127.0.0.1:9222',
      'https://navegador.exemplo.com',
      'ws://127.0.0.1:9222/devtools/browser/abc',
      'wss://navegador.exemplo.com/devtools/browser/abc',
    ]) {
      expect(loadConfig({ BROWSER_CDP_URL: raw }).browserCdpUrl).toBe(raw);
    }

    for (const raw of ['nao-e-url', 'ftp://127.0.0.1:9222', 'javascript:alert(1)']) {
      expect(() => loadConfig({ BROWSER_CDP_URL: raw })).toThrowError(
        /BROWSER_CDP_URL/,
      );
    }
  });

  it('interpreta PLAYWRIGHT_HEADLESS como booleano', () => {
    for (const raw of ['false', '0', 'no', 'off', 'FALSE']) {
      expect(loadConfig({ PLAYWRIGHT_HEADLESS: raw }).playwrightHeadless).toBe(false);
    }
    for (const raw of ['true', '1', 'yes', 'on', 'TRUE']) {
      expect(loadConfig({ PLAYWRIGHT_HEADLESS: raw }).playwrightHeadless).toBe(true);
    }
    expect(loadConfig({}).playwrightHeadless).toBe(true);
    expect(() => loadConfig({ PLAYWRIGHT_HEADLESS: 'talvez' })).toThrowError(
      /PLAYWRIGHT_HEADLESS/,
    );
  });

  it('aceita apenas níveis de log suportados', () => {
    for (const level of ['debug', 'info', 'warn', 'error']) {
      expect(loadConfig({ LOG_LEVEL: level.toUpperCase() }).logLevel).toBe(level);
    }
    for (const level of ['silent', 'verbose', 'trace', '']) {
      if (level === '') {
        expect(loadConfig({ LOG_LEVEL: level }).logLevel).toBe('info');
        continue;
      }
      expect(() => loadConfig({ LOG_LEVEL: level })).toThrowError(/LOG_LEVEL/);
    }
  });

  it('interpreta RUN_ON_START como booleano', () => {
    for (const raw of ['false', '0', 'no', 'off', 'FALSE']) {
      expect(loadConfig({ RUN_ON_START: raw }).runOnStart).toBe(false);
    }
    for (const raw of ['true', '1', 'yes', 'on', 'TRUE']) {
      expect(loadConfig({ RUN_ON_START: raw }).runOnStart).toBe(true);
    }
    expect(() => loadConfig({ RUN_ON_START: 'talvez' })).toThrowError(
      /RUN_ON_START/,
    );
  });

  it('remove espaços e aplica padrões para campos de texto vazios', () => {
    const config = loadConfig({
      TARGET_COMPANY: '  Inside Systems  ',

      TARGET_URL: '  https://exemplo.com/vagas  ',
      DIAGNOSTICS_DIR: '   ',
      BROWSER_CDP_URL: '  http://127.0.0.1:9222  ',
    });
    expect(config.targetCompany).toBe('Inside Systems');
    expect(config.databaseUrl).toBe('postgres://u:p@localhost/db');
    expect(config.targetUrl).toBe('https://exemplo.com/vagas');
    expect(config.diagnosticsDir).toBe(DEFAULT_DIAGNOSTICS_DIR);
    expect(config.browserCdpUrl).toBe('http://127.0.0.1:9222');

    expect(loadConfig({ TARGET_COMPANY: '   ' }).targetCompany).toBe(DEFAULT_COMPANY);
    expect(
      loadConfig({ DIAGNOSTICS_DIR: '  /var/lib/jobwatcher/diag  ' }).diagnosticsDir,
    ).toBe('/var/lib/jobwatcher/diag');
  });

  it('agrega todos os erros em uma única ConfigError, sem vazar segredos', () => {
    let caught: unknown;
    try {
      loadConfig({
        SCAN_INTERVAL_HOURS: '2',
        REQUEST_TIMEOUT_MS: '10',
        LOG_LEVEL: 'x',
        RUN_ON_START: 'maybe',
        PLAYWRIGHT_HEADLESS: 'talvez',
        BROWSER_CDP_URL: 'nao-e-url',
        TIMEZONE: 'Inválido',
        TARGET_URL: 'nao-e-url',
        TELEGRAM_BOT_TOKEN: '123456:token-secreto',
        TELEGRAM_CHAT_ID: '999',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConfigError);
    const message = (caught as Error).message;
    for (const name of [
      'SCAN_INTERVAL_HOURS',
      'REQUEST_TIMEOUT_MS',
      'LOG_LEVEL',
      'RUN_ON_START',
      'PLAYWRIGHT_HEADLESS',
      'BROWSER_CDP_URL',
      'TIMEZONE',
      'TARGET_URL',
    ]) {
      expect(message).toContain(name);
    }
    expect(message).not.toContain('token-secreto');
    expect(message).not.toContain('999');
  });
});
