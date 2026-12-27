import type { DbConnection } from './client.js';
import type { JobRecord, JobStatus, NotificationStatus } from '../domain/job.js';

interface JobRow {
  id: number;
  company: string;
  title: string;
  url: string;
  url_normalized: string;
  external_id: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contract_type: string | null;
  published_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  status: JobStatus;
  closed_at: string | null;
  notified_at: string | null;
  notification_status: NotificationStatus;
  notification_attempts: number;
  last_notification_error: string | null;
  updated_at: string;
}

function mapRow(row: JobRow): JobRecord {
  return {
    id: row.id,
    company: row.company,
    title: row.title,
    url: row.url,
    urlNormalized: row.url_normalized,
    externalId: row.external_id,
    description: row.description,
    location: row.location,
    modality: row.modality,
    contractType: row.contract_type,
    publishedAt: row.published_at,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    status: row.status,
    closedAt: row.closed_at,
    notifiedAt: row.notified_at,
    notificationStatus: row.notification_status,
    notificationAttempts: row.notification_attempts,
    lastNotificationError: row.last_notification_error,
    updatedAt: row.updated_at,
  };
}

export interface InsertJobInput {
  company: string;
  title: string;
  url: string;
  urlNormalized: string;
  externalId: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contractType: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  status: JobStatus;
  closedAt: string | null;
  notifiedAt: string | null;
  notificationStatus: NotificationStatus;
  notificationAttempts: number;
  lastNotificationError: string | null;
  updatedAt: string;
}

export interface UpdateSeenJobInput {
  id: number;
  title: string;
  url: string;
  urlNormalized: string;
  externalId: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contractType: string | null;
  publishedAt: string | null;
  lastSeenAt: string;
  updatedAt: string;
}

export class JobRepository {
  constructor(private readonly db: DbConnection) {}

  findByCompany(company: string): JobRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE company = ? ORDER BY id ASC')
      .all(company) as JobRow[];
    return rows.map(mapRow);
  }

  findById(id: number): JobRecord | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as
      | JobRow
      | undefined;
    return row ? mapRow(row) : null;
  }

  insert(input: InsertJobInput): JobRecord {
    const info = this.db
      .prepare(
        `INSERT INTO jobs (
          company, title, url, url_normalized, external_id, description, location,
          modality, contract_type, published_at,
          first_seen_at, last_seen_at, status, closed_at, notified_at,
          notification_status, notification_attempts, last_notification_error, updated_at
        ) VALUES (
          @company, @title, @url, @urlNormalized, @externalId, @description, @location,
          @modality, @contractType, @publishedAt,
          @firstSeenAt, @lastSeenAt, @status, @closedAt, @notifiedAt,
          @notificationStatus, @notificationAttempts, @lastNotificationError, @updatedAt
        )`,
      )
      .run(input);

    const created = this.findById(Number(info.lastInsertRowid));
    if (!created) {
      throw new Error('Falha ao recarregar a vaga recém-inserida.');
    }
    return created;
  }

  updateSeen(input: UpdateSeenJobInput): void {
    this.db
      .prepare(
        `UPDATE jobs SET
          title = @title,
          url = @url,
          url_normalized = @urlNormalized,
          external_id = @externalId,
          description = @description,
          location = @location,
          modality = @modality,
          contract_type = @contractType,
          published_at = @publishedAt,
          last_seen_at = @lastSeenAt,
          updated_at = @updatedAt,
          status = 'active',
          closed_at = NULL
        WHERE id = @id`,
      )
      .run(input);
  }

  markUnavailable(id: number, at: string): void {
    this.db
      .prepare(
        `UPDATE jobs
         SET status = 'unavailable', closed_at = @at, updated_at = @at
         WHERE id = @id AND status = 'active'`,
      )
      .run({ id, at });
  }

  getPendingNotifications(company: string): JobRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM jobs
         WHERE company = ? AND status = 'active'
           AND notification_status IN ('pending', 'failed')
         ORDER BY id ASC`,
      )
      .all(company) as JobRow[];
    return rows.map(mapRow);
  }

  /**
   * Uma vaga que ficou indisponível antes de a notificação ser entregue não
   * deve ser anunciada depois. Ela é marcada como resolvida sem envio.
   */
  resolvePendingForUnavailable(company: string, at: string, reason: string): number {
    const info = this.db
      .prepare(
        `UPDATE jobs
         SET notified_at = @at,
             notification_status = 'not_required',
             last_notification_error = @reason,
             updated_at = @at
         WHERE company = @company AND status = 'unavailable'
           AND notification_status IN ('pending', 'failed')`,
      )
      .run({ company, at, reason });
    return info.changes;
  }

  markNotified(id: number, at: string): void {
    this.db
      .prepare(
        `UPDATE jobs
         SET notified_at = @at,
             notification_status = 'sent',
             notification_attempts = notification_attempts + 1,
             last_notification_error = NULL,
             updated_at = @at
         WHERE id = @id`,
      )
      .run({ id, at });
  }

  markNotificationFailed(id: number, at: string, errorMessage: string): void {
    this.db
      .prepare(
        `UPDATE jobs
         SET notification_status = 'failed',
             notification_attempts = notification_attempts + 1,
             last_notification_error = @errorMessage,
             updated_at = @at
         WHERE id = @id`,
      )
      .run({ id, at, errorMessage: errorMessage.slice(0, 1000) });
  }
}
