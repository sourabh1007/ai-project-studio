import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase } from './db/connection.js';
import { createMeetingsStore } from './meetings-repo.js';
import type { MeetingRecord } from '../meetings/meetings-contract.js';

const databases: ReturnType<typeof createDatabase>[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
const record = (id: string, start: string, patch: Partial<MeetingRecord> = {}): MeetingRecord => ({
  id, eventId: id, subject: id, start, end: start, isOrganizer: false, organizerName: null, joinUrl: 'u', excluded: false,
  probe: { attendance: null, transcript: null, insights: null, count: 0, nextAt: 100 },
  attendance: null, transcript: null, insights: null, workiq: null, summary: null, summaryState: null, summaryAttempts: 0,
  taskDirty: false, taskId: null, updatedAt: start, ...patch,
});

describe('meetings store', () => {
  it('persists the opt-in, sync state, records, work queues and WorkIQ days', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    databases.push(db);
    const store = createMeetingsStore(db, false);
    expect(store.enabled()).toBe(false);
    store.setEnabled(true);
    expect(createMeetingsStore(db, false).enabled()).toBe(true);
    expect(store.state()).toEqual({ identity: null, lastSyncAt: null, lastAskAt: null, failures: 0, retryAfter: 0 });
    store.saveState({ identity: { id: 'u', displayName: 'Me', mail: null, upn: null }, lastSyncAt: 5, lastAskAt: 6, failures: 1, retryAfter: 7 });
    expect(store.state()).toMatchObject({ lastSyncAt: 5, failures: 1 });

    store.save(record('a', '2026-12-18T09:00:00.000Z', { summaryState: 'pending', taskDirty: true }));
    store.save(record('b', '2026-12-17T09:00:00.000Z', { probe: { attendance: null, transcript: null, insights: null, count: 1, nextAt: null } }));
    store.save(record('c', '2026-12-16T09:00:00.000Z', { excluded: true, summaryState: 'pending', taskDirty: true }));
    store.save(record('a', '2026-12-18T09:00:00.000Z', { subject: 'renamed', summaryState: 'pending', taskDirty: true }));
    expect(store.get('a')!.subject).toBe('renamed');
    expect(store.get('missing')).toBeNull();
    expect(store.between('2026-12-17T00:00:00.000Z', '2026-12-19T00:00:00.000Z').map((item) => item.id)).toEqual(['b', 'a']);
    expect(store.pendingProbes(100, 5).map((item) => item.id)).toEqual(['a']);
    expect(store.pendingProbes(99, 5)).toEqual([]);
    expect(store.pendingSummaries(5).map((item) => item.id)).toEqual(['a']);
    expect(store.dirtyTasks(5).map((item) => item.id)).toEqual(['c', 'a']);

    expect(store.day('2026-12-18')).toBeNull();
    store.saveDay({ day: '2026-12-18', fingerprint: 'f', status: 'failed', askedAt: 1, retryAfter: 2, failures: 1 });
    store.saveDay({ day: '2026-12-18', fingerprint: 'g', status: 'done', askedAt: 3, retryAfter: 0, failures: 0 });
    expect(store.day('2026-12-18')).toEqual({ day: '2026-12-18', fingerprint: 'g', status: 'done', askedAt: 3, retryAfter: 0, failures: 0 });
  });
});
