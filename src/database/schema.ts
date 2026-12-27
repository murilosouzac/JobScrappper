import type Database from 'better-sqlite3';

export const SCHEMA_VERSION = 2;

/**
 * Esquema SQLite do JobWatcher.
 *
 * Chaves de deduplicação:
 *  - (company, external_id) quando a vaga possui identificador externo;
 *  - (company, url_normalized) sempre, como chave alternativa estável.
 *
 * A migração é não destrutiva: colunas novas são adicionadas com ALTER TABLE
 * e os dados existentes são preservados/backfilled.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL,
  external_id TEXT,
  description TEXT,
  location TEXT,
  modality TEXT,
  contract_type TEXT,
  published_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unavailable')),
  closed_at TEXT,
  notified_at TEXT,
  notification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (notification_status IN ('pending', 'sent', 'failed', 'not_required')),
  notification_attempts INTEGER NOT NULL DEFAULT 0,
  last_notification_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_company_external_id
  ON jobs (company, external_id)
  WHERE external_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_company_url_normalized
  ON jobs (company, url_normalized);

CREATE INDEX IF NOT EXISTS idx_jobs_company_status
  ON jobs (company, status);

CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'empty', 'error', 'extraction_error')),
  jobs_found INTEGER NOT NULL DEFAULT 0,
  new_jobs INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  is_baseline INTEGER NOT NULL DEFAULT 0,
  jobs_inserted INTEGER NOT NULL DEFAULT 0,
  notification_errors INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_scan_runs_company_started
  ON scan_runs (company, started_at);
`;

function getJobColumns(db: Database.Database): Set<string> {
  const rows = db.prepare('PRAGMA table_info(jobs)').all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function ensureJobColumns(db: Database.Database): { addedNotificationStatus: boolean } {
  const columns = getJobColumns(db);
  let addedNotificationStatus = false;

  if (!columns.has('modality')) {
    db.exec('ALTER TABLE jobs ADD COLUMN modality TEXT');
  }
  if (!columns.has('contract_type')) {
    db.exec('ALTER TABLE jobs ADD COLUMN contract_type TEXT');
  }
  if (!columns.has('published_at')) {
    db.exec('ALTER TABLE jobs ADD COLUMN published_at TEXT');
  }
  if (!columns.has('notification_status')) {
    db.exec(`
      ALTER TABLE jobs ADD COLUMN notification_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (notification_status IN ('pending', 'sent', 'failed', 'not_required'))
    `);
    addedNotificationStatus = true;
  }

  return { addedNotificationStatus };
}

function backfillNotificationStatus(db: Database.Database): void {
  db.exec(`
    UPDATE jobs SET notification_status = CASE
      WHEN notified_at IS NOT NULL AND notification_attempts > 0 THEN 'sent'
      WHEN notified_at IS NOT NULL THEN 'not_required'
      WHEN status = 'unavailable' THEN 'not_required'
      ELSE 'pending'
    END
  `);
}

export function migrate(db: Database.Database): void {
  const previousVersion = Number(
    db.pragma('user_version', { simple: true }) as number,
  );

  db.exec(SCHEMA_SQL);
  const { addedNotificationStatus } = ensureJobColumns(db);

  if (addedNotificationStatus || previousVersion < 2) {
    backfillNotificationStatus(db);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_jobs_company_notification_status
      ON jobs (company, notification_status)
  `);
  db.pragma(`user_version = ${SCHEMA_VERSION}`);
}
