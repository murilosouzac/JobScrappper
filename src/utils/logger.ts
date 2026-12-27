export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogContext = Record<string, unknown>;

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
}

export interface LogSink {
  log(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

function serializeContext(context: LogContext): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(context, (_key, value: unknown) => {
    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
        ...(typeof (value as { code?: unknown }).code === 'string'
          ? { code: (value as { code?: string }).code }
          : {}),
      };
    }
    if (typeof value === 'bigint') {
      return value.toString();
    }
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) {
        return '[Circular]';
      }
      seen.add(value);
    }
    return value;
  });
}

/**
 * Logger leve, sem dependências, com o formato "[NIVEL] mensagem {contexto}".
 * O contexto nunca deve conter segredos (tokens, chat IDs etc.).
 */
export function createLogger(level: LogLevel = 'info', sink: LogSink = console): Logger {
  const threshold = PRIORITY[level];

  const write = (logLevel: Exclude<LogLevel, 'silent'>, message: string, context?: LogContext): void => {
    if (PRIORITY[logLevel] < threshold) {
      return;
    }

    let line = `[${logLevel.toUpperCase()}] ${message}`;
    if (context && Object.keys(context).length > 0) {
      line += ` ${serializeContext(context)}`;
    }

    if (logLevel === 'error') {
      sink.error(line);
    } else if (logLevel === 'warn') {
      sink.warn(line);
    } else {
      sink.log(line);
    }
  };

  return {
    debug: (message, context) => write('debug', message, context),
    info: (message, context) => write('info', message, context),
    warn: (message, context) => write('warn', message, context),
    error: (message, context) => write('error', message, context),
  };
}

export const silentLogger: Logger = createLogger('silent');
