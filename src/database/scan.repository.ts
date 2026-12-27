import type { Queryable } from './client.js';
import type { ScanRecord, ScanStatus } from '../domain/job.js';

interface ScanRow {
  id: number;
  company: string;
  started_at: string;
  finished_at: string | null;
  status: ScanStatus;
  jobs_found: number;
  new_jobs: number;
  error_message: string | null;
  is_baseline: number;
  jobs_inserted: number;
  notification_errors: number;
}

function mapRow(row: ScanRow): ScanRecord {
  return {
    id: row.id,
    company: row.company,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    status: row.status,
    jobsFound: row.jobs_found,
    newJobs: row.new_jobs,
    errorMessage: row.error_message,
    isBaseline: row.is_baseline === 1,
    jobsInserted: row.jobs_inserted,
    notificationErrors: row.notification_errors,
  };
}

export interface StartScanInput {
  company: string;
  startedAt: string;
}

export interface FinishScanInput {
  id: number;
  finishedAt: string;
  status: Exclude<ScanStatus, 'running'>;
  jobsFound: number;
  newJobs: number;
  jobsInserted: number;
  isBaseline: boolean;
  notificationErrors: number;
  errorMessage: string | null;
}

export class ScanRepository {
  constructor(private readonly db: Queryable) {}

  async start(input: StartScanInput): Promise<number> {
    const { rows } = await this.db.query<{ id: number }>(
      `INSERT INTO scan_runs (company, started_at, status)
       VALUES ($1, $2, 'running') RETURNING id`,
      [input.company, input.startedAt],
    );
    return Number(rows[0]?.id);
  }

  async finish(input: FinishScanInput): Promise<void> {
    await this.db.query(
      `UPDATE scan_runs SET
        finished_at = $2, status = $3, jobs_found = $4, new_jobs = $5,
        jobs_inserted = $6, is_baseline = $7, notification_errors = $8,
        error_message = $9
      WHERE id = $1`,
      [
        input.id, input.finishedAt, input.status, input.jobsFound, input.newJobs,
        input.jobsInserted, input.isBaseline ? 1 : 0, input.notificationErrors,
        input.errorMessage,
      ],
    );
  }

  /**
   * Uma leitura só é considerada concluída quando termina com sucesso,
   * mesmo que a página esteja sem vagas. Falhas não criam baseline.
   */
  async hasCompletedScan(company: string): Promise<boolean> {
    const { rows } = await this.db.query(
      `SELECT 1 AS found FROM scan_runs
       WHERE company = $1 AND status IN ('success', 'empty') LIMIT 1`,
      [company],
    );
    return rows.length > 0;
  }

  /**
   * Execuções que ficaram como "running" após uma queda abrupta do processo
   * são encerradas como erro na próxima inicialização.
   */
  async failStaleRunning(now: string): Promise<number> {
    const result = await this.db.query(
      `UPDATE scan_runs
       SET status = 'error', finished_at = $1,
           error_message = COALESCE(error_message, 'Execução interrompida antes da conclusão.')
       WHERE status = 'running'`,
      [now],
    );
    return result.rowCount;
  }

  async findById(id: number): Promise<ScanRecord | null> {
    const { rows } = await this.db.query<ScanRow>('SELECT * FROM scan_runs WHERE id = $1', [id]);
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async listByCompany(company: string, limit = 20): Promise<ScanRecord[]> {
    const { rows } = await this.db.query<ScanRow>(
      'SELECT * FROM scan_runs WHERE company = $1 ORDER BY id DESC LIMIT $2',
      [company, limit],
    );
    return rows.map(mapRow);
  }
}
