import pg from 'pg';
import { migrate } from './schema.js';

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

/** Contrato mínimo usado pelos repositórios; os testes usam PGlite com a mesma interface. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface DbConnection extends Queryable {
  transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function wrap(client: pg.Pool | pg.PoolClient): Queryable {
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await client.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
    },
  };
}

/** Conecta ao Postgres (Neon) e garante que o esquema exista. */
export async function openDatabase(connectionString: string): Promise<DbConnection> {
  const pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 15_000 });
  // Conexão ociosa derrubada pelo servidor não deve encerrar o processo.
  pool.on('error', () => undefined);

  const db: DbConnection = {
    ...wrap(pool),
    async transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };

  try {
    await migrate(db);
  } catch (error) {
    await db.close();
    throw error;
  }
  return db;
}
