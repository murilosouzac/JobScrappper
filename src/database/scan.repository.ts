import type { DbConnection } from './client.js';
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
  constructor(private readonly db: DbConnection) {}

  start(input: StartScanInput): number {
    const info = this.db
      .prepare(
        `INSERT INTO scan_runs (company, started_at, status)
         VALUES (@company, @startedAt, 'running')`,
      )
      .run(input);
    return Number(info.lastInsertRowid);
  }

  finish(input: FinishScanInput): void {
    this.db
      .prepare(
        `UPDATE scan_runs SET
          finished_at = @finishedAt,
          status = @status,
          jobs_found = @jobsFound,
          new_jobs = @newJobs,
          jobs_inserted = @jobsInserted,
          is_baseline = @isBaseline,
          notification_errors = @notificationErrors,
          error_message = @errorMessage
        WHERE id = @id`,
      )
      .run({
        ...input,
        isBaseline: input.isBaseline ? 1 : 0,
      });
  }

  /**
   * Uma leitura só é considerada concluída quando termina com sucesso,
   * mesmo que a página esteja sem vagas. Falhas não criam baseline.
   */
  hasCompletedScan(company: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM scan_runs
         WHERE company = ? AND status IN ('success', 'empty')
         LIMIT 1`,
      )
      .get(company) as { found: number } | undefined;
    return row !== undefined;
  }

  /**
   * Execuções que ficaram como "running" após uma queda abrupta do processo
   * são encerradas como erro na próxima inicialização.
   */
  failStaleRunning(now: string): number {
    const info = this.db
      .prepare(
        `UPDATE scan_runs
         SET status = 'error',
             finished_at = @now,
             error_message = COALESCE(error_message, 'Execução interrompida antes da conclusão.')
         WHERE status = 'running'`,
      )
      .run({ now });
    return info.changes;
  }

  findById(id: number): ScanRecord | null {
    const row = this.db.prepare('SELECT * FROM scan_runs WHERE id = ?').get(id) as
      | ScanRow
      | undefined;
    return row ? mapRow(row) : null;
  }

  listByCompany(company: string, limit = 20): ScanRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scan_runs
         WHERE company = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(company, limit) as ScanRow[];
    return rows.map(mapRow);
  }
}
