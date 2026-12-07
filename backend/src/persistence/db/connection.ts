import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { applySchema, type ApplySchemaOptions, DATABASE_GROUPS } from './schema.js';

export interface DatabaseOptions {
  databasePath: string;
}

/**
 * Attaches each non-primary database group. High-volume data is kept in sibling
 * files next to the primary database so no single file grows unbounded. When the
 * primary database is in-memory (tests) each group is attached as its own
 * in-memory database instead.
 */
function attachGroups(db: DatabaseSync, databasePath: string): void {
  const inMemory = databasePath === ':memory:';
  const directory = inMemory ? null : dirname(databasePath);
  for (const group of DATABASE_GROUPS) {
    if (group.schema === 'main' || group.file === null) {
      continue;
    }
    const target =
      directory === null ? ':memory:' : join(directory, group.file);
    db.prepare(`ATTACH DATABASE ? AS ${group.schema}`).run(target);
  }
}

/**
 * How long (ms) a statement waits for a lock held by another connection before
 * failing with "database is locked". With WAL only writer-vs-writer contention
 * can wait, and this process is the only writer, so waits are rare and short;
 * without any timeout a single concurrent read made a write fail at once, which
 * left a starting console unsaved and unclosable.
 */
export const BUSY_TIMEOUT_MS = 3_000;

/**
 * Puts every file-backed database in write-ahead-log mode so readers (the usage
 * summary worker, recovery checks) never block the writer and the writer never
 * blocks them. `synchronous = NORMAL` is the recommended pairing for WAL: still
 * crash-safe, without an fsync per commit. A transaction spanning several
 * attached files is atomic per file under WAL; a crash mid-commit is covered by
 * the migration journal and the idempotent repositories.
 */
export function useWriteAheadLog(db: DatabaseSync, inMemory: boolean): void {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  if (inMemory) return;
  for (const group of DATABASE_GROUPS) {
    const { journal_mode: mode } = db.prepare(`PRAGMA ${group.schema}.journal_mode = WAL`).get() as { journal_mode: string };
    if (mode.toLowerCase() !== 'wal') {
      throw new Error(`Could not switch ${group.schema} to write-ahead logging (journal mode ${mode}).`);
    }
    db.exec(`PRAGMA ${group.schema}.synchronous = NORMAL;`);
  }
}

/** Opens (or creates) the SQLite database and ensures the schema exists. */
export function createDatabase(
  options: DatabaseOptions,
  schemaOptions?: ApplySchemaOptions,
): DatabaseSync {
  const db = new DatabaseSync(options.databasePath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    attachGroups(db, options.databasePath);
    useWriteAheadLog(db, options.databasePath === ':memory:');
    applySchema(db, schemaOptions);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
