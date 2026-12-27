import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database/client.js';
import { JobRepository } from '../src/database/job.repository.js';
import { SCHEMA_VERSION } from '../src/database/schema.js';

const V1_SCHEMA = `
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL,
  external_id TEXT,
  description TEXT,
  location TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unavailable')),
  closed_at TEXT,
  notified_at TEXT,
  notification_attempts INTEGER NOT NULL DEFAULT 0,
  last_notification_error TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_jobs_company_external_id
  ON jobs (company, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX uq_jobs_company_url_normalized
  ON jobs (company, url_normalized);
CREATE INDEX idx_jobs_company_status ON jobs (company, status);
CREATE TABLE scan_runs (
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
PRAGMA user_version = 1;
`;

interface LegacyRow {
  title: string;
  externalId: string;
  status: 'active' | 'unavailable';
  notifiedAt: string | null;
  attempts: number;
}

function createV1Database(path: string): void {
  const db = new Database(path);
  db.exec(V1_SCHEMA);
  const insertJob = db.prepare(`
    INSERT INTO jobs (
      company, title, url, url_normalized, external_id, description, location,
      first_seen_at, last_seen_at, status, closed_at, notified_at,
      notification_attempts, last_notification_error, updated_at
    ) VALUES (
      @company, @title, @url, @urlNormalized, @externalId, @description, @location,
      @firstSeenAt, @lastSeenAt, @status, @closedAt, @notifiedAt,
      @notificationAttempts, @lastNotificationError, @updatedAt
    )
  `);

  const rows: LegacyRow[] = [
    {
      title: 'Vaga baseline antiga',
      externalId: 'legacy-baseline',
      status: 'active',
      notifiedAt: '2026-12-20T10:00:00.000Z',
      attempts: 0,
    },
    {
      title: 'Vaga notificada antiga',
      externalId: 'legacy-sent',
      status: 'active',
      notifiedAt: '2026-12-21T10:00:00.000Z',
      attempts: 1,
    },
    {
      title: 'Vaga pendente antiga',
      externalId: 'legacy-pending',
      status: 'active',
      notifiedAt: null,
      attempts: 0,
    },
    {
      title: 'Vaga indisponível antiga',
      externalId: 'legacy-unavailable',
      status: 'unavailable',
      notifiedAt: null,
      attempts: 0,
    },
  ];

  for (const row of rows) {
    insertJob.run({
      company: 'Inside Systems',
      title: row.title,
      url: `https://talentus.insidesistemas.ai/vaga/${row.externalId}`,
      urlNormalized: `https://talentus.insidesistemas.ai/vaga/${row.externalId}`,
      externalId: row.externalId,
      description: 'Descrição preservada pela migração.',
      location: 'Toledo - PR',
      firstSeenAt: '2026-12-20T09:00:00.000Z',
      lastSeenAt: '2026-12-21T09:00:00.000Z',
      status: row.status,
      closedAt: row.status === 'unavailable' ? '2026-12-22T09:00:00.000Z' : null,
      notifiedAt: row.notifiedAt,
      notificationAttempts: row.attempts,
      lastNotificationError: null,
      updatedAt: '2026-12-21T09:00:00.000Z',
    });
  }

  db.prepare(
    `INSERT INTO scan_runs (company, started_at, finished_at, status, jobs_found, is_baseline)
     VALUES ('Inside Systems', '2026-12-20T09:00:00.000Z', '2026-12-20T09:01:00.000Z', 'success', 2, 1)`,
  ).run();
  db.close();
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobwatcher-migration-'));
  tempDirs.push(dir);
  return join(dir, 'jobwatcher.sqlite');
}

describe('migração de esquema SQLite', () => {
  it('cria banco novo já na versão 2 com as novas colunas e índices', () => {
    const db = openDatabase(tempDbPath());

    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    const columns = (
      db.prepare('PRAGMA table_info(jobs)').all() as Array<{ name: string }>
    ).map((column) => column.name);
    expect(columns).toEqual(
      expect.arrayContaining([
        'modality',
        'contract_type',
        'published_at',
        'notification_status',
      ]),
    );
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
        name: string;
      }>
    ).map((index) => index.name);
    expect(indexes).toContain('idx_jobs_company_notification_status');
    db.close();
  });

  it('migra banco v1 preservando vagas, histórico e backfillando notification_status', () => {
    const path = tempDbPath();
    createV1Database(path);

    const db = openDatabase(path);

    expect(db.pragma('user_version', { simple: true })).toBe(2);
    const repository = new JobRepository(db);
    const jobs = repository.findByCompany('Inside Systems');
    expect(jobs).toHaveLength(4);

    const byExternalId = new Map(jobs.map((job) => [job.externalId, job]));
    expect(byExternalId.get('legacy-baseline')).toMatchObject({
      title: 'Vaga baseline antiga',
      description: 'Descrição preservada pela migração.',
      location: 'Toledo - PR',
      status: 'active',
      modality: null,
      contractType: null,
      publishedAt: null,
      notificationStatus: 'not_required',
      notificationAttempts: 0,
    });
    expect(byExternalId.get('legacy-sent')).toMatchObject({
      notificationStatus: 'sent',
      notifiedAt: '2026-12-21T10:00:00.000Z',
      notificationAttempts: 1,
    });
    expect(byExternalId.get('legacy-pending')).toMatchObject({
      notificationStatus: 'pending',
      notifiedAt: null,
    });
    expect(byExternalId.get('legacy-unavailable')).toMatchObject({
      notificationStatus: 'not_required',
      status: 'unavailable',
      closedAt: '2026-12-22T09:00:00.000Z',
    });

    const scans = db.prepare('SELECT * FROM scan_runs').all() as Array<{
      status: string;
      is_baseline: number;
    }>;
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({ status: 'success', is_baseline: 1 });

    // Apenas a vaga pendente deve ser elegível para notificação.
    expect(repository.getPendingNotifications('Inside Systems').map((job) => job.externalId)).toEqual([
      'legacy-pending',
    ]);
    db.close();
  });

  it('reabrir um banco já migrado não reaplica backfill nem perde dados', () => {
    const path = tempDbPath();
    createV1Database(path);

    const first = openDatabase(path);
    const repository = new JobRepository(first);
    const pending = repository
      .findByCompany('Inside Systems')
      .find((job) => job.externalId === 'legacy-pending');
    expect(pending).toBeDefined();
    repository.markNotified(pending?.id ?? -1, '2026-12-27T12:00:00.000Z');
    const sentBefore = repository.findById(pending?.id ?? -1);
    expect(sentBefore?.notificationStatus).toBe('sent');
    first.close();

    const reopened = openDatabase(path);
    const after = new JobRepository(reopened).findById(pending?.id ?? -1);
    expect(after?.notificationStatus).toBe('sent');
    expect(after?.notifiedAt).toBe('2026-12-27T12:00:00.000Z');
    expect(after?.notificationAttempts).toBe(1);
    expect(reopened.pragma('user_version', { simple: true })).toBe(2);
    reopened.close();
  });

  it('rejeita valores inválidos de notification_status pelo CHECK', () => {
    const db = openDatabase(':memory:');
    expect(() =>
      db
        .prepare(
          `INSERT INTO jobs (
            company, title, url, url_normalized, first_seen_at, last_seen_at,
            status, notification_status, updated_at
          ) VALUES ('C', 'T', 'https://example.com/1', 'https://example.com/1',
            'now', 'now', 'active', 'enviado', 'now')`,
        )
        .run(),
    ).toThrowError(/CHECK constraint failed/);
    db.close();
  });
});
