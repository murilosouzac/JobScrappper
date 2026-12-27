import {
  findCompanyDefinition,
  listRegisteredCompanyIds,
} from '../scrapers/registry.js';
import { LOG_LEVELS, type LogLevel } from '../utils/logger.js';

export const ALLOWED_SCAN_INTERVALS = [1, 6, 12, 24] as const;
export type ScanIntervalHours = (typeof ALLOWED_SCAN_INTERVALS)[number];

export const DEFAULT_SCAN_INTERVAL_HOURS: ScanIntervalHours = 24;
export const DEFAULT_TARGET_URL = 'https://www.fiasul.com.br/trabalhe-conosco';
export const DEFAULT_COMPANY = 'Fiasul';
export const DEFAULT_DIAGNOSTICS_DIR = './data/diagnostics';

export interface TelegramConfig {
  botToken: string;
  chatId: string;
}

export interface AppConfig {
  nodeEnv: string;
  scanIntervalHours: ScanIntervalHours;
  /** Lista explícita de IDs em ENABLED_COMPANIES, ou null para usar o padrão do catálogo. */
  enabledCompanies: string[] | null;
  targetCompany: string;
  targetUrl: string;
  /** Indica se TARGET_URL foi explicitamente definida no ambiente. */
  hasExplicitTargetUrl: boolean;
  telegram: TelegramConfig | null;
  requestTimeoutMs: number;
  logLevel: Exclude<LogLevel, 'silent'>;
  databaseUrl: string;
  timezone: string;
  runOnStart: boolean;
  /** Diretório onde HTML, screenshot e metadados de falhas são salvos. */
  diagnosticsDir: string;
  /** Executa o Chromium em modo headless quando true (padrão). */
  playwrightHeadless: boolean;
  /** URL de um navegador já aberto via CDP (ex.: http://127.0.0.1:9222). */
  browserCdpUrl: string | null;
  /** Avisos não fatais de configuração, logados na inicialização. */
  warnings: string[];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const ENV_LOG_LEVELS: ReadonlyArray<Exclude<LogLevel, 'silent'>> = LOG_LEVELS.filter(
  (level): level is Exclude<LogLevel, 'silent'> => level !== 'silent',
);

function readString(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const raw = env[name];
  if (raw === undefined) {
    return fallback;
  }
  const trimmed = raw.trim();
  return trimmed === '' ? fallback : trimmed;
}

function readInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  errors: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    errors.push(`${name} deve ser um número inteiro (valor recebido: "${raw}").`);
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    errors.push(`${name} está fora do intervalo de inteiros seguros.`);
    return fallback;
  }
  return parsed;
}

function readBoolean(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: boolean,
  errors: string[],
): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }
  errors.push(`${name} deve ser booleano (true/false). Valor recebido: "${raw}".`);
  return fallback;
}

function assertHttpUrl(value: string, name: string, errors: string[]): void {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      errors.push(`${name} deve usar http ou https.`);
    }
  } catch {
    errors.push(`${name} deve ser uma URL válida. Valor recebido: "${value}".`);
  }
}

function assertCdpUrl(value: string, name: string, errors: string[]): void {
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'ws:' &&
      parsed.protocol !== 'wss:'
    ) {
      errors.push(`${name} deve usar http, https, ws ou wss.`);
    }
  } catch {
    errors.push(`${name} deve ser uma URL válida. Valor recebido: "${value}".`);
  }
}

/**
 * Lê e valida a configuração a partir de um objeto de ambiente.
 * Função pura para facilitar testes; o carregamento do arquivo .env ocorre em index.ts.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const errors: string[] = [];
  const warnings: string[] = [];

  const nodeEnv = readString(env, 'NODE_ENV', 'production');
  const targetCompany = readString(env, 'TARGET_COMPANY', DEFAULT_COMPANY);
  const rawTargetUrl = (env.TARGET_URL ?? '').trim();
  const hasExplicitTargetUrl = rawTargetUrl !== '';
  const targetUrl = hasExplicitTargetUrl ? rawTargetUrl : DEFAULT_TARGET_URL;
  const databaseUrl = (env.DATABASE_URL ?? '').trim();
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    errors.push('DATABASE_URL é obrigatória e deve ser uma connection string do Postgres.');
  }
  const timezone = readString(env, 'TIMEZONE', 'America/Sao_Paulo');
  const diagnosticsDir = readString(env, 'DIAGNOSTICS_DIR', DEFAULT_DIAGNOSTICS_DIR);
  const rawCdpUrl = (env.BROWSER_CDP_URL ?? '').trim();
  const browserCdpUrl = rawCdpUrl === '' ? null : rawCdpUrl;

  const rawEnabledCompanies = (env.ENABLED_COMPANIES ?? '').trim();
  let enabledCompanies: string[] | null = null;
  if (rawEnabledCompanies !== '') {
    const parsedIds = rawEnabledCompanies
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item !== '');
    if (parsedIds.length === 0) {
      errors.push('ENABLED_COMPANIES não pode conter apenas separadores vazios.');
    } else {
      const uniqueIds: string[] = [];
      for (const id of parsedIds) {
        if (!findCompanyDefinition(id)) {
          errors.push(
            `Empresa desconhecida em ENABLED_COMPANIES: "${id}". Valores disponíveis: ${listRegisteredCompanyIds().join(', ')}.`,
          );
          continue;
        }
        if (!uniqueIds.includes(id)) {
          uniqueIds.push(id);
        }
      }
      enabledCompanies = uniqueIds;
    }
  }

  assertHttpUrl(targetUrl, 'TARGET_URL', errors);
  if (browserCdpUrl) {
    assertCdpUrl(browserCdpUrl, 'BROWSER_CDP_URL', errors);
  }

  const scanIntervalHours = readInteger(
    env,
    'SCAN_INTERVAL_HOURS',
    DEFAULT_SCAN_INTERVAL_HOURS,
    errors,
  );
  if (
    !(ALLOWED_SCAN_INTERVALS as ReadonlyArray<number>).includes(scanIntervalHours)
  ) {
    errors.push(
      `SCAN_INTERVAL_HOURS deve ser um dos valores permitidos: ${ALLOWED_SCAN_INTERVALS.join(', ')}. Valor recebido: "${env.SCAN_INTERVAL_HOURS ?? ''}".`,
    );
  }

  const requestTimeoutMs = readInteger(env, 'REQUEST_TIMEOUT_MS', 20_000, errors);
  if (requestTimeoutMs < 1_000 || requestTimeoutMs > 120_000) {
    errors.push('REQUEST_TIMEOUT_MS deve estar entre 1000 e 120000 milissegundos.');
  }

  const rawLogLevel = readString(env, 'LOG_LEVEL', 'info').toLowerCase();
  if (!(ENV_LOG_LEVELS as ReadonlyArray<string>).includes(rawLogLevel)) {
    errors.push(
      `LOG_LEVEL deve ser um dos valores: ${ENV_LOG_LEVELS.join(', ')}. Valor recebido: "${env.LOG_LEVEL ?? ''}".`,
    );
  }

  const runOnStart = readBoolean(env, 'RUN_ON_START', true, errors);
  const playwrightHeadless = readBoolean(env, 'PLAYWRIGHT_HEADLESS', true, errors);

  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: timezone }).format(new Date());
  } catch {
    errors.push(`TIMEZONE inválido: "${timezone}". Use um identificador IANA, como America/Sao_Paulo.`);
  }

  const botToken = (env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const chatId = (env.TELEGRAM_CHAT_ID ?? '').trim();
  let telegram: TelegramConfig | null = null;
  if (botToken && chatId) {
    telegram = { botToken, chatId };
  } else if (botToken || chatId) {
    warnings.push(
      'Telegram parcialmente configurado: informe TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID. As notificações serão registradas apenas nos logs.',
    );
  }

  if (errors.length > 0) {
    throw new ConfigError(`Configuração inválida:\n- ${errors.join('\n- ')}`);
  }

  return {
    nodeEnv,
    scanIntervalHours: scanIntervalHours as ScanIntervalHours,
    enabledCompanies,
    targetCompany,
    targetUrl,
    hasExplicitTargetUrl,
    telegram,
    requestTimeoutMs,
    logLevel: rawLogLevel as Exclude<LogLevel, 'silent'>,
    databaseUrl,
    timezone,
    runOnStart,
    diagnosticsDir,
    playwrightHeadless,
    browserCdpUrl,
    warnings,
  };
}
