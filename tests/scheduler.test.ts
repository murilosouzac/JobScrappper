import cron from 'node-cron';
import { describe, expect, it, vi } from 'vitest';
import {
  intervalHoursToCron,
  Scheduler,
  type ScheduleFunction,
} from '../src/scheduler/scheduler.js';
import { createTestLogger, deferred } from './helpers.js';

interface CapturedSchedule {
  expression: string;
  timezone: string;
  task: () => Promise<unknown>;
  stopCalls: number;
}

function createFakeSchedule(): {
  scheduleFn: ScheduleFunction;
  captured: CapturedSchedule[];
} {
  const captured: CapturedSchedule[] = [];
  const scheduleFn: ScheduleFunction = (expression, task, timezone) => {
    const entry: CapturedSchedule = { expression, timezone, task, stopCalls: 0 };
    captured.push(entry);
    return {
      stop: () => {
        entry.stopCalls += 1;
      },
    };
  };
  return { scheduleFn, captured };
}

describe('intervalHoursToCron', () => {
  it.each([
    [1, '0 */1 * * *'],
    [6, '0 */6 * * *'],
    [12, '0 */12 * * *'],
    [24, '0 0 * * *'],
  ])('converte %i horas em "%s"', (hours, expected) => {
    expect(intervalHoursToCron(hours)).toBe(expected);
  });

  it('gera expressões aceitas pelo node-cron para todos os intervalos permitidos', () => {
    for (const hours of [1, 6, 12, 24]) {
      expect(cron.validate(intervalHoursToCron(hours))).toBe(true);
    }
  });

  it.each([0, 2, 3, 5, 18, 48, -1, 1.5, Number.NaN])(
    'rejeita intervalo não suportado: %s',
    (hours) => {
      expect(() => intervalHoursToCron(hours)).toThrowError(RangeError);
      expect(() => intervalHoursToCron(hours)).toThrowError(/1, 6, 12 ou 24/);
    },
  );
});

describe('Scheduler', () => {
  it('agenda com expressão e fuso corretos e executa no startup quando runOnStart=true', async () => {
    const testLogger = createTestLogger();
    const { scheduleFn, captured } = createFakeSchedule();
    const task = vi.fn(async (_trigger: string) => 'resultado');

    const scheduler = new Scheduler({
      intervalHours: 6,
      timezone: 'America/Sao_Paulo',
      runOnStart: true,
      logger: testLogger.logger,
      task,
      scheduleFn,
    });

    scheduler.start();

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      expression: '0 */6 * * *',
      timezone: 'America/Sao_Paulo',
      stopCalls: 0,
    });

    const logs = testLogger.text();
    expect(logs).toContain('[INFO] Agendamento configurado.');
    expect(logs).toContain('"cron":"0 */6 * * *"');
    expect(logs).toContain('"timezone":"America/Sao_Paulo"');
    expect(logs).toContain('"intervalHours":6');

    await scheduler.waitForIdle();
    expect(task).toHaveBeenCalledTimes(1);
    expect(task).toHaveBeenCalledWith('startup');

    await captured[0]?.task();
    expect(task).toHaveBeenCalledTimes(2);
    expect(task).toHaveBeenLastCalledWith('scheduled');

    await scheduler.stop();
    expect(captured[0]?.stopCalls).toBe(1);
  });

  it('não executa no startup quando runOnStart=false', async () => {
    const testLogger = createTestLogger();
    const { scheduleFn, captured } = createFakeSchedule();
    const task = vi.fn(async (_trigger: string) => null);

    const scheduler = new Scheduler({
      intervalHours: 12,
      timezone: 'UTC',
      runOnStart: false,
      logger: testLogger.logger,
      task,
      scheduleFn,
    });

    scheduler.start();
    await Promise.resolve();

    expect(task).not.toHaveBeenCalled();
    expect(testLogger.text()).toContain(
      'Execução imediata na inicialização desabilitada (RUN_ON_START=false).',
    );

    await captured[0]?.task();
    expect(task).toHaveBeenCalledTimes(1);
    expect(task).toHaveBeenCalledWith('scheduled');
    await scheduler.stop();
  });

  it('start() é idempotente e não registra dois agendamentos', async () => {
    const testLogger = createTestLogger();
    const { scheduleFn, captured } = createFakeSchedule();
    const task = vi.fn(async () => null);

    const scheduler = new Scheduler({
      intervalHours: 24,
      timezone: 'UTC',
      runOnStart: false,
      logger: testLogger.logger,
      task,
      scheduleFn,
    });

    scheduler.start();
    scheduler.start();

    expect(captured).toHaveLength(1);
    expect(captured[0]?.expression).toBe('0 0 * * *');
    expect(testLogger.text()).toContain('Agendador já iniciado; chamada ignorada.');
    await scheduler.stop();
  });

  it('ignora chamadas sobrepostas enquanto uma execução está em andamento', async () => {
    const testLogger = createTestLogger();
    const { scheduleFn } = createFakeSchedule();
    const gate = deferred<string>();
    const task = vi.fn((_trigger: string) => gate.promise);

    const scheduler = new Scheduler({
      intervalHours: 1,
      timezone: 'UTC',
      runOnStart: false,
      logger: testLogger.logger,
      task,
      scheduleFn,
    });
    scheduler.start();

    const first = scheduler.trigger('startup');
    expect(scheduler.isRunning()).toBe(true);

    const overlapped = await scheduler.trigger('scheduled');
    expect(overlapped).toBeNull();
    expect(task).toHaveBeenCalledTimes(1);
    expect(testLogger.warningLines().join('\n')).toContain(
      'Execução ignorada: já existe uma verificação em andamento.',
    );
    expect(testLogger.warningLines().join('\n')).toContain('"trigger":"scheduled"');

    gate.resolve('ok');
    await expect(first).resolves.toBe('ok');
    expect(scheduler.isRunning()).toBe(false);

    const next = scheduler.trigger('scheduled');
    await expect(next).resolves.toBe('ok');
    expect(task).toHaveBeenCalledTimes(2);

    await scheduler.stop();
  });

  it('stop() cancela o agendamento, aguarda a execução em andamento e ignora novos disparos', async () => {
    const testLogger = createTestLogger();
    const { scheduleFn, captured } = createFakeSchedule();
    const gate = deferred<string>();
    const task = vi.fn((_trigger: string) => gate.promise);

    const scheduler = new Scheduler({
      intervalHours: 1,
      timezone: 'UTC',
      runOnStart: false,
      logger: testLogger.logger,
      task,
      scheduleFn,
    });
    scheduler.start();

    const running = scheduler.trigger('manual');
    let stopFinished = false;
    const stopping = scheduler.stop().then(() => {
      stopFinished = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(captured[0]?.stopCalls).toBe(1);
    expect(stopFinished).toBe(false);

    gate.resolve('fim');
    await expect(running).resolves.toBe('fim');
    await stopping;

    expect(stopFinished).toBe(true);
    expect(scheduler.isRunning()).toBe(false);

    const afterStop = await scheduler.trigger('scheduled');
    expect(afterStop).toBeNull();
    expect(task).toHaveBeenCalledTimes(1);
    expect(testLogger.warningLines().join('\n')).toContain(
      'Execução ignorada: o agendador está encerrado.',
    );
  });

  it('loga erro inesperado da tarefa e não deixa o agendador travado', async () => {
    const testLogger = createTestLogger();
    const { scheduleFn } = createFakeSchedule();
    const task = vi
      .fn<(trigger: string) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('ok');

    const scheduler = new Scheduler({
      intervalHours: 1,
      timezone: 'UTC',
      runOnStart: false,
      logger: testLogger.logger,
      task,
      scheduleFn,
    });
    scheduler.start();

    await expect(scheduler.trigger('startup')).resolves.toBeNull();
    expect(scheduler.isRunning()).toBe(false);
    expect(testLogger.errorLines().join('\n')).toContain(
      'Erro inesperado durante a verificação (startup): boom',
    );

    await expect(scheduler.trigger('startup')).resolves.toBe('ok');
    expect(task).toHaveBeenCalledTimes(2);
    await scheduler.stop();
  });

  it('stop() não lança se o cancelamento do agendamento falhar', async () => {
    const testLogger = createTestLogger();
    const scheduleFn: ScheduleFunction = () => ({
      stop: () => {
        throw new Error('stop falhou');
      },
    });
    const scheduler = new Scheduler({
      intervalHours: 1,
      timezone: 'UTC',
      runOnStart: false,
      logger: testLogger.logger,
      task: async () => null,
      scheduleFn,
    });
    scheduler.start();

    await expect(scheduler.stop()).resolves.toBeUndefined();
    expect(testLogger.warningLines().join('\n')).toContain(
      'Falha ao encerrar o agendador.',
    );
  });

  it('funciona com o node-cron real: agenda e encerra sem deixar tarefas pendentes', async () => {
    const testLogger = createTestLogger();
    const scheduler = new Scheduler({
      intervalHours: 24,
      timezone: 'America/Sao_Paulo',
      runOnStart: false,
      logger: testLogger.logger,
      task: async () => 'ok',
    });

    scheduler.start();
    expect(testLogger.text()).toContain('"cron":"0 0 * * *"');
    expect(testLogger.text()).toContain('"timezone":"America/Sao_Paulo"');

    await scheduler.stop();
    expect(testLogger.errorLines()).toEqual([]);
  });
});
