import type { JobRecord } from '../domain/job.js';
import {
  NotificationError,
  type TelegramSender,
} from '../notifications/telegram.js';
import type { Logger } from '../utils/logger.js';

export type NotificationChannel = 'telegram' | 'log';

export interface NotificationResult {
  channel: NotificationChannel;
}

export type NotifiableJob = Pick<
  JobRecord,
  'id' | 'title' | 'company' | 'location' | 'url'
>;

export function formatDiscoveryDate(discoveredAt: string, timezone: string): string {
  const date = new Date(discoveredAt);
  if (Number.isNaN(date.getTime())) {
    return discoveredAt;
  }
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/**
 * Monta a mensagem enviada ao Telegram (e registrada no log quando o canal não
 * está configurado). Formato:
 *
 *   Nova vaga encontrada!
 *
 *   Cargo: <título>
 *   Empresa: <empresa>
 *   Localização: <localização ou "Não informada">
 *   Link: <URL pública da vaga ou, para Toledo, a listagem geral identificada>
 *   Data: <dd/MM/yyyy no fuso configurado>
 */
export function formatNewJobMessage(
  job: NotifiableJob,
  discoveredAt: string,
  timezone = 'America/Sao_Paulo',
): string {
  const location = job.location?.trim() || 'Não informada';
  const isToledoListing = (() => {
    try {
      return new URL(job.url).searchParams.has('jobwatcher_position');
    } catch {
      return false;
    }
  })();
  return [
    'Nova vaga encontrada!',
    '',
    `Cargo: ${job.title}`,
    `Empresa: ${job.company}`,
    `Localização: ${location}`,
    `${isToledoListing ? 'Listagem oficial (não é link individual de candidatura)' : 'Link'}: ${job.url}`,
    `Data: ${formatDiscoveryDate(discoveredAt, timezone)}`,
  ].join('\n');
}

/**
 * Orquestra a notificação de uma vaga.
 *
 * Sem Telegram configurado, o serviço continua funcionando, registra a
 * mensagem completa nos logs e NÃO confirma entrega: a vaga permanece
 * pendente para poder ser enviada quando o canal for configurado. Com
 * Telegram, falhas são logadas sem segredos e propagadas como
 * NotificationError para que a vaga permaneça pendente para nova tentativa.
 */
export class NotificationService {
  constructor(
    private readonly logger: Logger,
    private readonly telegram: TelegramSender | null = null,
    private readonly timezone = 'America/Sao_Paulo',
  ) {}

  async notifyNewJob(
    job: NotifiableJob,
    discoveredAt: string = new Date().toISOString(),
  ): Promise<NotificationResult> {
    const message = formatNewJobMessage(job, discoveredAt, this.timezone);

    if (!this.telegram) {
      this.logger.info(
        'Telegram não configurado; notificação registrada apenas no log e mantida pendente.',
        { jobId: job.id, title: job.title },
      );
      this.logger.info(message);
      return { channel: 'log' };
    }

    try {
      await this.telegram.sendMessage(message);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Erro de notificação: ${reason}`, {
        jobId: job.id,
        title: job.title,
      });
      throw error instanceof NotificationError
        ? error
        : new NotificationError(reason, { cause: error });
    }

    this.logger.info('Notificação enviada.', {
      jobId: job.id,
      title: job.title,
      channel: 'telegram',
    });
    return { channel: 'telegram' };
  }
}
