import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/database/schema.js';
import { createTestDatabase } from './db.js';

describe('esquema PostgreSQL', () => {
  it('pode ser aplicado novamente sem erro nem perda de dados', async () => {
    const db = await createTestDatabase();
    await db.query(
      `INSERT INTO scan_runs (company, started_at, status) VALUES ('C', 'agora', 'success')`,
    );
    await migrate(db);
    expect((await db.query('SELECT * FROM scan_runs')).rows).toHaveLength(1);
    await db.close();
  });

  it('rejeita notification_status inválido', async () => {
    const db = await createTestDatabase();
    await expect(
      db.query(
        `INSERT INTO jobs (company, title, url, url_normalized, first_seen_at, last_seen_at,
          status, notification_status, updated_at)
         VALUES ('C', 'T', 'u', 'u', 'n', 'n', 'active', 'enviado', 'n')`,
      ),
    ).rejects.toThrow(/check constraint/i);
    await db.close();
  });

  it('adiciona metadados de origem e classificação a uma tabela legada sem perder vagas', async () => {
    const pglite = new PGlite();
    const db = {
      async query<T>(sql: string, params: unknown[] = []) {
        const result = await pglite.query<T>(sql, params);
        return { rows: result.rows, rowCount: result.affectedRows ?? 0 };
      },
    };

    try {
      await db.query(`CREATE TABLE jobs (
        id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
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
        status TEXT NOT NULL DEFAULT 'active',
        closed_at TEXT,
        notified_at TEXT,
        notification_status TEXT NOT NULL DEFAULT 'pending',
        notification_attempts INTEGER NOT NULL DEFAULT 0,
        last_notification_error TEXT,
        updated_at TEXT NOT NULL
      )`);
      await db.query(`INSERT INTO jobs (
        company, title, url, url_normalized, external_id, first_seen_at,
        last_seen_at, updated_at
      ) VALUES (
        'Fiasul', 'Analista de Suporte', 'https://example.test/job/1',
        'https://example.test/job/1', '1', '2026-12-27', '2026-12-27', '2026-12-27'
      )`);

      await migrate(db);

      const result = await db.query<{
        company: string;
        source_url: string | null;
        category: string | null;
        classification: string;
        classification_reason: string | null;
      }>(`SELECT company, source_url, category, classification, classification_reason
          FROM jobs WHERE external_id = '1' LIMIT 1`);
      expect(result.rows).toEqual([
        {
          company: 'Fiasul',
          source_url: null,
          category: null,
          classification: 'non_IT',
          classification_reason: null,
        },
      ]);
    } finally {
      await pglite.close();
    }
  });
});
