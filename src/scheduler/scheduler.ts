import cron from 'node-cron';
import type { ScanIntervalHours } from '../config/env.js';
import type { Logger } from '../utils/logger.js';

export interface ScheduledTaskHandle {
  stop(): void | Promise<void>;
}

export type ScheduleFunction = (
  expression: string,
  task: () => Promise<unknown>,
  timezone: string,
) => ScheduledTaskHandle;

const defaultSchedule: ScheduleFunction = (expression, task, timezone) =>
  cron.schedule(expression, task, {
    timezone,
    name: 'jobwatcher-scan',
    noOverlap: true,
  });

/**
 * Converte a frequência em horas para a expressão cron correspondente.
 * Apenas 1, 6, 12 e 24 horas são aceitos; 24 horas roda à meia-noite.
 */
export function intervalHoursToCron(hours: number): string {
  if (hours === 24) {
    return '0 0 * * *';
  }
  if (hours === 1 || hours === 6 || hours === 12) {
    return `0 */${hours} * * *`;
  }
  throw new RangeError(
    `Intervalo de verificação não suportado: ${String(hours)}. Use 1, 6, 12 ou 24 horas.`,
  );
}

export interface SchedulerOptions {
  intervalHours: ScanIntervalHours;
  timezone: string;
  runOnStart: boolean;
  logger: Logger;
  task: (trigger: string) => Promise<unknown>;
  scheduleFn?: ScheduleFunction;
}

/**
 * Agenda as verificações e impede sobreposição.
 *
 * - `start()` registra a tarefa cron e, se `runOnStart`, dispara uma execução
 *   imediata em background;
 * - `trigger()` ignora novas chamadas enquanto houver uma execução em curso;
 * - `stop()` cancela o cron e aguarda a execução em curso terminar.
 */
export class Scheduler {
  private readonly options: SchedulerOptions;
  private readonly logger: Logger;
  private scheduled: ScheduledTaskHandle | null = null;
  private inFlight: Promise<unknown> | null = null;
  private busy = false;
  private started = false;
  private stopped = false;

  constructor(options: SchedulerOptions) {
    this.options = options;
    this.logger = options.logger;
  }

  start(): void {
    if (this.started) {
      this.logger.warn('Agendador já iniciado; chamada ignorada.');
      return;
    }

    const expression = intervalHoursToCron(this.options.intervalHours);
    const scheduleFn = this.options.scheduleFn ?? defaultSchedule;

    this.started = true;
    this.scheduled = scheduleFn(
      expression,
      () => this.trigger('scheduled'),
      this.options.timezone,
    );

    this.logger.info('Agendamento configurado.', {
      cron: expression,
      timezone: this.options.timezone,
      intervalHours: this.options.intervalHours,
    });

    if (this.options.runOnStart) {
      void this.trigger('startup');
    } else {
      this.logger.info(
        'Execução imediata na inicialização desabilitada (RUN_ON_START=false).',
      );
    }
  }

  isRunning(): boolean {
    return this.busy;
  }

  trigger(trigger = 'scheduled'): Promise<unknown | null> {
    if (this.stopped) {
      this.logger.warn('Execução ignorada: o agendador está encerrado.', { trigger });
      return Promise.resolve(null);
    }

    if (this.busy) {
      this.logger.warn('Execução ignorada: já existe uma verificação em andamento.', {
        trigger,
      });
      return Promise.resolve(null);
    }

    this.busy = true;
    const execution = (async (): Promise<unknown> => {
      try {
        return await this.options.task(trigger);
      } catch (error) {
        this.logger.error(
          `Erro inesperado durante a verificação (${trigger}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return null;
      } finally {
        this.busy = false;
        this.inFlight = null;
      }
    })();

    this.inFlight = execution;
    return execution;
  }

  /** Aguarda a execução em curso (se houver) sem encerrar o agendador. */
  async waitForIdle(): Promise<void> {
    const current = this.inFlight;
    if (current) {
      await current.catch(() => undefined);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;

    if (this.scheduled) {
      const handle = this.scheduled;
      this.scheduled = null;
      try {
        await handle.stop();
      } catch (error) {
        this.logger.warn('Falha ao encerrar o agendador.', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await this.waitForIdle();
  }
}
