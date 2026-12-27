import { describe, expect, it } from 'vitest';
import { NotificationError } from '../src/notifications/telegram.js';
import {
  formatDiscoveryDate,
  formatNewJobMessage,
  NotificationService,
} from '../src/services/notification.service.js';
import {
  createFakeTelegram,
  createTestLogger,
  makeJobRecord,
} from './helpers.js';

const JOB = makeJobRecord({
  id: 7,
  title: 'Desenvolvedor(a) Backend Júnior',
  company: 'Inside Systems',
  location: 'Chapecó - SC',
  url: 'https://talentus.insidesistemas.ai/vaga/900001?utm_source=alertas',
  firstSeenAt: '2026-12-27T12:00:00.000Z',
});

const DISCOVERED_AT = '2026-12-27T12:00:00.000Z';

const EXPECTED_MESSAGE = [
  'Nova vaga encontrada!',
  '',
  'Cargo: Desenvolvedor(a) Backend Júnior',
  'Empresa: Inside Systems',
  'Localização: Chapecó - SC',
  'Link: https://talentus.insidesistemas.ai/vaga/900001?utm_source=alertas',
  'Data: 27/12/2026',
].join('\n');

describe('formatDiscoveryDate', () => {
  it('formata a data no fuso configurado', () => {
    expect(formatDiscoveryDate(DISCOVERED_AT, 'America/Sao_Paulo')).toBe('27/12/2026');
    expect(formatDiscoveryDate(DISCOVERED_AT, 'UTC')).toBe('27/12/2026');
  });

  it('respeita a troca de dia entre fusos', () => {
    const lateNightUtc = '2026-12-27T01:30:00.000Z';
    expect(formatDiscoveryDate(lateNightUtc, 'America/Sao_Paulo')).toBe('26/12/2026');
    expect(formatDiscoveryDate(lateNightUtc, 'UTC')).toBe('27/12/2026');
    expect(formatDiscoveryDate(lateNightUtc, 'Asia/Tokyo')).toBe('27/12/2026');
  });

  it('devolve o valor original quando a data é inválida', () => {
    expect(formatDiscoveryDate('data-invalida', 'UTC')).toBe('data-invalida');
  });
});

describe('formatNewJobMessage', () => {
  it('monta exatamente o template esperado', () => {
    expect(formatNewJobMessage(JOB, DISCOVERED_AT, 'America/Sao_Paulo')).toBe(
      EXPECTED_MESSAGE,
    );
  });

  it('usa "Não informada" quando a localização está ausente ou em branco', () => {
    const withoutLocation = formatNewJobMessage(
      makeJobRecord({ location: null }),
      DISCOVERED_AT,
      'America/Sao_Paulo',
    );
    expect(withoutLocation).toContain('Localização: Não informada');

    const blankLocation = formatNewJobMessage(
      makeJobRecord({ location: '   ' }),
      DISCOVERED_AT,
      'America/Sao_Paulo',
    );
    expect(blankLocation).toContain('Localização: Não informada');
  });

  it('aplica o fuso na data exibida', () => {
    const lateNight = '2026-12-27T01:30:00.000Z';
    expect(formatNewJobMessage(JOB, lateNight, 'America/Sao_Paulo')).toContain(
      'Data: 26/12/2026',
    );
    expect(formatNewJobMessage(JOB, lateNight, 'UTC')).toContain('Data: 27/12/2026');
  });

  it('preserva a URL original da vaga no link', () => {
    expect(formatNewJobMessage(JOB, DISCOVERED_AT)).toContain(
      'Link: https://talentus.insidesistemas.ai/vaga/900001?utm_source=alertas',
    );
  });
});

describe('NotificationService', () => {
  it('envia a notificação formatada pelo Telegram e registra sucesso', async () => {
    const testLogger = createTestLogger();
    const telegram = createFakeTelegram();
    const service = new NotificationService(
      testLogger.logger,
      telegram,
      'America/Sao_Paulo',
    );

    const result = await service.notifyNewJob(JOB, DISCOVERED_AT);

    expect(result).toEqual({ channel: 'telegram' });
    expect(telegram.attempts).toEqual([EXPECTED_MESSAGE]);
    expect(telegram.delivered).toEqual([EXPECTED_MESSAGE]);
    const info = testLogger.infoLines().join('\n');
    expect(info).toContain('Notificação enviada.');
    expect(info).toContain('"jobId":7');
    expect(info).not.toContain('Nova vaga encontrada');
  });

  it('sem Telegram, registra a mensagem completa nos logs e continua funcionando', async () => {
    const testLogger = createTestLogger();
    const service = new NotificationService(
      testLogger.logger,
      null,
      'America/Sao_Paulo',
    );

    const result = await service.notifyNewJob(JOB, DISCOVERED_AT);

    expect(result).toEqual({ channel: 'log' });
    const logs = testLogger.infoLines().join('\n');
    expect(logs).toContain(
      'Telegram não configurado; notificação registrada apenas no log e mantida pendente.',
    );
    expect(logs).toContain('"jobId":7');
    expect(logs).toContain(EXPECTED_MESSAGE);
    expect(testLogger.errorLines()).toEqual([]);
  });

  it('propaga falha do Telegram como NotificationError, loga o erro e não registra envio', async () => {
    const testLogger = createTestLogger();
    const telegram = createFakeTelegram();
    telegram.failures.push(
      new NotificationError('Telegram respondeu HTTP 500: falha simulada'),
    );
    const service = new NotificationService(
      testLogger.logger,
      telegram,
      'America/Sao_Paulo',
    );

    await expect(service.notifyNewJob(JOB, DISCOVERED_AT)).rejects.toThrowError(
      NotificationError,
    );

    expect(telegram.attempts).toHaveLength(1);
    expect(telegram.delivered).toEqual([]);
    const errors = testLogger.errorLines();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      'Erro de notificação: Telegram respondeu HTTP 500: falha simulada',
    );
    expect(errors[0]).toContain('"jobId":7');
    expect(testLogger.infoLines().join('\n')).not.toContain('Notificação enviada.');
  });

  it('envolve erros inesperados do canal em NotificationError, preservando a causa', async () => {
    const testLogger = createTestLogger();
    const telegram = createFakeTelegram();
    const original = new Error('socket hang up');
    telegram.failures.push(original);
    const service = new NotificationService(testLogger.logger, telegram);

    let caught: unknown;
    try {
      await service.notifyNewJob(JOB, DISCOVERED_AT);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(NotificationError);
    expect((caught as NotificationError).message).toBe('socket hang up');
    expect((caught as NotificationError).cause).toBe(original);
    expect(testLogger.errorLines()[0]).toContain(
      'Erro de notificação: socket hang up',
    );
  });
});
