import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { migrate } from './schema.js';

export type DbConnection = Database.Database;

/**
 * Abre (ou cria) o banco SQLite, garante o diretório do arquivo e aplica o
 * esquema. WAL melhora a convivência entre leitura e escrita; o arquivo é
 * persistente e sobrevive a reinicializações do processo/container.
 */
export function openDatabase(databasePath: string): DbConnection {
  let resolvedPath = databasePath;

  if (databasePath !== ':memory:') {
    resolvedPath = resolve(databasePath);
    mkdirSync(dirname(resolvedPath), { recursive: true });
  }

  const db = new Database(resolvedPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);

  return db;
}
