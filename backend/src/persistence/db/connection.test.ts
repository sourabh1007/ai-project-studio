import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BUSY_TIMEOUT_MS, createDatabase, useWriteAheadLog } from './connection.js';
import { DATABASE_GROUPS } from './schema.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('database connection', () => {
  it('puts every database file in WAL mode with a busy timeout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-wal-'));
    dirs.push(dir);
    const db = createDatabase({ databasePath: join(dir, 'workspace.db') });
    try {
      for (const group of DATABASE_GROUPS) {
        expect(db.prepare(`PRAGMA ${group.schema}.journal_mode`).get()).toEqual({ journal_mode: 'wal' });
        expect(db.prepare(`PRAGMA ${group.schema}.synchronous`).get()).toEqual({ synchronous: 1 });
      }
      expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: BUSY_TIMEOUT_MS });
    } finally {
      db.close();
    }
  });

  it('lets the app write while another connection is reading (the "database is locked" failure)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-wal-'));
    dirs.push(dir);
    const path = join(dir, 'workspace.db');
    const db = createDatabase({ databasePath: path });
    db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO probe (value) VALUES (?)').run('before');
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      reader.exec('BEGIN');
      expect(reader.prepare('SELECT count(*) AS n FROM probe').get()).toEqual({ n: 1 });
      // Under the old rollback journal this write failed at once while the read was open.
      db.prepare('INSERT INTO probe (value) VALUES (?)').run('during');
      expect(reader.prepare('SELECT count(*) AS n FROM probe').get()).toEqual({ n: 1 });
      reader.exec('COMMIT');
      expect(reader.prepare('SELECT count(*) AS n FROM probe').get()).toEqual({ n: 2 });
    } finally {
      reader.close();
      db.close();
    }
  });

  it('keeps in-memory databases as they are and refuses a file that cannot use WAL', () => {
    const memory = createDatabase({ databasePath: ':memory:' });
    expect(memory.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: BUSY_TIMEOUT_MS });
    expect(memory.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'memory' });
    expect(() => useWriteAheadLog(memory, false)).toThrow('Could not switch main to write-ahead logging (journal mode memory).');
    memory.close();
  });
});
