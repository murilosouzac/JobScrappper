import type { Queryable } from './client.js';
import type {
  JobClassification,
  JobRecord,
  JobStatus,
  NotificationStatus,
} from '../domain/job.js';

interface JobRow {
  id: number;
  company: string;
  source_url: string | null;
  title: string;
  url: string;
  url_normalized: string;
  external_id: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contract_type: string | null;
  category: string | null;
  classification: JobClassification;
  classification_reason: string | null;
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
    sourceUrl: row.source_url,
    title: row.title,
    url: row.url,
    urlNormalized: row.url_normalized,
    externalId: row.external_id,
    description: row.description,
    location: row.location,
    modality: row.modality,
    contractType: row.contract_type,
    category: row.category,
    classification: row.classification,
    classificationReason: row.classification_reason,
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
  sourceUrl: string | null;
  title: string;
  url: string;
  urlNormalized: string;
  externalId: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contractType: string | null;
  category: string | null;
  classification: JobClassification;
  classificationReason: string | null;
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
  sourceUrl: string | null;
  title: string;
  url: string;
  urlNormalized: string;
  externalId: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contractType: string | null;
  category: string | null;
  classification: JobClassification;
  classificationReason: string | null;
  publishedAt: string | null;
  lastSeenAt: string;
  updatedAt: string;
}

export class JobRepository {
  constructor(private readonly db: Queryable) {}

  /** Mesmo repositório ligado a outra conexão (usado dentro de transações). */
  withConnection(db: Queryable): JobRepository {
    return new JobRepository(db);
  }

  async findByCompany(company: string): Promise<JobRecord[]> {
    const { rows } = await this.db.query<JobRow>(
      'SELECT * FROM jobs WHERE company = $1 ORDER BY id ASC',
      [company],
    );
    return rows.map(mapRow);
  }

  async findById(id: number): Promise<JobRecord | null> {
    const { rows } = await this.db.query<JobRow>('SELECT * FROM jobs WHERE id = $1', [id]);
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async insert(input: InsertJobInput): Promise<JobRecord> {
    const { rows } = await this.db.query<JobRow>(
      `INSERT INTO jobs (
        company, source_url, title, url, url_normalized, external_id, description, location,
        modality, contract_type, category, classification, classification_reason, published_at,
        first_seen_at, last_seen_at, status, closed_at, notified_at,
        notification_status, notification_attempts, last_notification_error, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23
      ) RETURNING *`,
      [
        input.company, input.sourceUrl, input.title, input.url, input.urlNormalized,
        input.externalId, input.description, input.location, input.modality,
        input.contractType, input.category, input.classification,
        input.classificationReason, input.publishedAt, input.firstSeenAt,
        input.lastSeenAt, input.status, input.closedAt, input.notifiedAt,
        input.notificationStatus, input.notificationAttempts,
        input.lastNotificationError, input.updatedAt,
      ],
    );
    if (!rows[0]) {
      throw new Error('Falha ao recarregar a vaga recém-inserida.');
    }
    return mapRow(rows[0]);
  }

  async updateSeen(input: UpdateSeenJobInput): Promise<void> {
    await this.db.query(
      `UPDATE jobs SET
        source_url = $2, title = $3, url = $4, url_normalized = $5, external_id = $6,
        description = $7, location = $8, modality = $9, contract_type = $10,
        category = $11, classification = $12, classification_reason = $13,
        published_at = $14, last_seen_at = $15, updated_at = $16,
        status = 'active', closed_at = NULL
      WHERE id = $1`,
      [
        input.id, input.sourceUrl, input.title, input.url, input.urlNormalized,
        input.externalId, input.description, input.location, input.modality,
        input.contractType, input.category, input.classification,
        input.classificationReason, input.publishedAt, input.lastSeenAt, input.updatedAt,
      ],
    );
  }

  async markUnavailable(id: number, at: string): Promise<void> {
    await this.db.query(
      `UPDATE jobs SET status = 'unavailable', closed_at = $2, updated_at = $2
       WHERE id = $1 AND status = 'active'`,
      [id, at],
    );
  }

  async getPendingNotifications(company: string): Promise<JobRecord[]> {
    const { rows } = await this.db.query<JobRow>(
      `SELECT * FROM jobs
       WHERE company = $1 AND status = 'active'
         AND classification = 'IT'
         AND notification_status IN ('pending', 'failed')
       ORDER BY id ASC`,
      [company],
    );
    return rows.map(mapRow);
  }

  /**
   * Uma vaga que ficou indisponível antes de a notificação ser entregue não
   * deve ser anunciada depois. Ela é marcada como resolvida sem envio.
   */
  async resolvePendingForUnavailable(company: string, at: string, reason: string): Promise<number> {
    const result = await this.db.query(
      `UPDATE jobs
       SET notified_at = $2, notification_status = 'not_required',
           last_notification_error = $3, updated_at = $2
       WHERE company = $1 AND status = 'unavailable'
         AND notification_status IN ('pending', 'failed')`,
      [company, at, reason],
    );
    return result.rowCount;
  }

  async markNotified(id: number, at: string): Promise<void> {
    await this.db.query(
      `UPDATE jobs
       SET notified_at = $2, notification_status = 'sent',
           notification_attempts = notification_attempts + 1,
           last_notification_error = NULL, updated_at = $2
       WHERE id = $1`,
      [id, at],
    );
  }

  async markNotificationFailed(id: number, at: string, errorMessage: string): Promise<void> {
    await this.db.query(
      `UPDATE jobs
       SET notification_status = 'failed',
           notification_attempts = notification_attempts + 1,
           last_notification_error = $3, updated_at = $2
       WHERE id = $1`,
      [id, at, errorMessage.slice(0, 1000)],
    );
  }
}
