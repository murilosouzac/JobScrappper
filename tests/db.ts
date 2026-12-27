import { PGlite } from '@electric-sql/pglite';
import type { DbConnection, Queryable } from '../src/database/client.js';
import { migrate } from '../src/database/schema.js';

/** Postgres em memória com a mesma interface da conexão de produção. */
export async function createTestDatabase(): Promise<DbConnection & { open: boolean }> {
  const pglite = new PGlite();
  const wrap = (client: Pick<PGlite, 'query'>): Queryable => ({
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await client.query<T>(sql, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? 0 };
    },
  });
  const db = {
    ...wrap(pglite),
    open: true,
    transaction: <T>(work: (tx: Queryable) => Promise<T>) =>
      pglite.transaction((tx) => work(wrap(tx))) as Promise<T>,
    async close() {
      db.open = false;
      await pglite.close();
    },
  };
  await migrate(db);
  return db;
}
