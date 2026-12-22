import type { DatabaseSync } from 'node:sqlite';
import type { MeetingRecord, MeetingsStore, MeetingSyncState, WorkIqDay } from '../meetings/meetings-contract.js';

const EMPTY_STATE: MeetingSyncState = { identity: null, lastSyncAt: null, lastAskAt: null, failures: 0, retryAfter: 0 };
const records = (rows: Record<string, unknown>[]) => rows.map((row) => JSON.parse(row.document as string) as MeetingRecord);

export function createMeetingsStore(db: DatabaseSync, defaultEnabled: boolean): MeetingsStore {
  db.prepare('INSERT OR IGNORE INTO meeting_settings (id, enabled, state) VALUES (1, ?, ?)')
    .run(Number(defaultEnabled), JSON.stringify(EMPTY_STATE));
  return {
    enabled: () => Boolean(db.prepare('SELECT enabled FROM meeting_settings WHERE id = 1').get()!.enabled),
    setEnabled: (value) => { db.prepare('UPDATE meeting_settings SET enabled = ? WHERE id = 1').run(Number(value)); },
    state: () => ({ ...EMPTY_STATE, ...JSON.parse(db.prepare('SELECT state FROM meeting_settings WHERE id = 1').get()!.state as string) }),
    saveState: (state) => { db.prepare('UPDATE meeting_settings SET state = ? WHERE id = 1').run(JSON.stringify(state)); },
    get(id) {
      const row = db.prepare('SELECT document FROM meeting_records WHERE id = ?').get(id);
      return row ? JSON.parse(row.document as string) as MeetingRecord : null;
    },
    save(record) {
      db.prepare(`INSERT INTO meeting_records (id, start_at, end_at, is_excluded, probe_next_at, summary_pending, task_dirty, document, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at, is_excluded = excluded.is_excluded,
          probe_next_at = excluded.probe_next_at, summary_pending = excluded.summary_pending, task_dirty = excluded.task_dirty,
          document = excluded.document, updated_at = excluded.updated_at`)
        .run(record.id, record.start, record.end, Number(record.excluded), record.excluded ? null : record.probe.nextAt,
          Number(!record.excluded && record.summaryState === 'pending'), Number(record.taskDirty), JSON.stringify(record), record.updatedAt);
    },
    between: (from, to) => records(db.prepare(`SELECT document FROM meeting_records
      WHERE start_at >= ? AND start_at < ? ORDER BY start_at, id LIMIT 5000`).all(from, to)),
    pendingProbes: (now, limit) => records(db.prepare(`SELECT document FROM meeting_records
      WHERE probe_next_at IS NOT NULL AND probe_next_at <= ? ORDER BY start_at DESC, id LIMIT ?`).all(now, limit)),
    pendingSummaries: (limit) => records(db.prepare(`SELECT document FROM meeting_records
      WHERE summary_pending = 1 ORDER BY start_at DESC, id LIMIT ?`).all(limit)),
    dirtyTasks: (limit) => records(db.prepare(`SELECT document FROM meeting_records
      WHERE task_dirty = 1 ORDER BY start_at, id LIMIT ?`).all(limit)),
    day(day) {
      const row = db.prepare('SELECT * FROM meeting_workiq_days WHERE day = ?').get(day);
      return row ? {
        day: row.day as string, fingerprint: row.fingerprint as string, status: row.status as WorkIqDay['status'],
        askedAt: row.asked_at as number, retryAfter: row.retry_after as number, failures: row.failures as number,
      } : null;
    },
    saveDay(value) {
      db.prepare(`INSERT INTO meeting_workiq_days (day, fingerprint, status, asked_at, retry_after, failures) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(day) DO UPDATE SET fingerprint = excluded.fingerprint, status = excluded.status, asked_at = excluded.asked_at,
          retry_after = excluded.retry_after, failures = excluded.failures`)
        .run(value.day, value.fingerprint, value.status, value.askedAt, value.retryAfter, value.failures);
    },
  };
}
