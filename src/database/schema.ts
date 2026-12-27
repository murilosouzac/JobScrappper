import type { Queryable } from './client.js';

/**
 * Esquema PostgreSQL do JobWatcher.
 *
 * Deduplicação: (company, external_id) quando há identificador externo e
 * (company, url_normalized) sempre. Datas são texto ISO 8601 em UTC.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company TEXT NOT NULL,
  source_url TEXT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL,
  external_id TEXT,
  description TEXT,
  location TEXT,
  modality TEXT,
  contract_type TEXT,
  category TEXT,
  classification TEXT NOT NULL DEFAULT 'non_IT'
    CHECK (classification IN ('IT', 'non_IT')),
  classification_reason TEXT,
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
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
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

CREATE INDEX IF NOT EXISTS idx_jobs_company_notification_status
  ON jobs (company, notification_status);
`;

/**
 * Cria o esquema e aplica alterações aditivas também em bancos Neon que já
 * tenham sido inicializados pela versão anterior do schema.
 */
export async function migrate(db: Queryable): Promise<void> {
  for (const statement of SCHEMA_SQL.split(';')) {
    if (statement.trim() !== '') {
      await db.query(statement);
    }
  }

  await db.query('ALTER TABLE jobs ADD COLUMN IF NOT EXISTS source_url TEXT');
  await db.query('ALTER TABLE jobs ADD COLUMN IF NOT EXISTS category TEXT');
  await db.query(
    "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS classification TEXT NOT NULL DEFAULT 'non_IT'",
  );
  await db.query('ALTER TABLE jobs ADD COLUMN IF NOT EXISTS classification_reason TEXT');
}
