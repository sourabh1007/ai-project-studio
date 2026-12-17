import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { UsageCaptureRead } from '../../usage/usage-capture-contract.js';
import { createCliUsageStore, type CliUsageContext } from './cli-usage-store.js';

const COLUMNS = [
  'id', 'session_id', 'model', 'input_tokens', 'output_tokens', 'reasoning_tokens',
  'total_nano_aiu', 'request_multiplier', 'created_at', 'parent_tool_call_id',
] as const;

/**
 * Contract-test support: loads a recorded `assistant_usage_events` JSONL dump
 * (one row object per line; truncated/non-JSON lines are not rows) into a
 * scratch `session-store.db` and reads it back through {@link createCliUsageStore}.
 */
export function readCliUsageFixture(text: string, sessionId: string, context: CliUsageContext): unknown[] {
  const dir = mkdtempSync(join(process.cwd(), '.cli-usage-contract-'));
  try {
    const databasePath = join(dir, 'session-store.db');
    const db = new DatabaseSync(databasePath);
    db.exec(`CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY, session_id TEXT, model TEXT,
      input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER, total_nano_aiu INTEGER,
      request_multiplier REAL, created_at TEXT, parent_tool_call_id TEXT)`);
    const insert = db.prepare(`INSERT INTO assistant_usage_events (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`);
    for (const line of text.split(/\r?\n/)) {
      let row: Record<string, SQLInputValue>;
      try {
        row = JSON.parse(line) as Record<string, SQLInputValue>;
      } catch {
        continue;
      }
      insert.run(...COLUMNS.map((column) => row[column]));
    }
    db.close();
    const page = createCliUsageStore({ databasePath }).readUsagePage(sessionId, context, null, 100) as Extract<UsageCaptureRead, { status: 'ready' }>;
    return [...page.rows, ...(page.issue ? [{ issue: page.issue }] : [])];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
