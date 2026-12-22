import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../persistence/db/connection.js';
import { createMeetingsStore } from '../persistence/meetings-repo.js';
import { createPlannerRepo } from '../persistence/planner-repo.js';
import { createPlannerTrackingStore } from '../persistence/planner-tracking-repo.js';
import { meetingsDefaults, type MeetingsConfig } from './config.js';
import type { McpCallOutcome, MeetingRecord, MeetingServer, MeetingSource } from './meetings-contract.js';
import { createMeetingsQuery } from './meetings-query.js';
import { PROBE_VERSION, createMeetingsTracker, MEETINGS_HOST_FEATURE_ID, meetingEvidence } from './meetings-tracker.js';
import { deriveMeeting } from './meeting-evidence.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const databases: ReturnType<typeof createDatabase>[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

const wrap = (body: unknown): McpCallOutcome => ({ ok: true, text: `Done.\n${JSON.stringify(body)}\nCorrelationId: c` });
const fail = (text: string): McpCallOutcome => ({ ok: false, text });
const event = (id: string, subject: string, start: string, end: string, patch: Record<string, unknown> = {}) => ({
  id, subject, isOrganizer: false, isCancelled: false, start: { dateTime: start, timeZone: 'UTC' }, end: { dateTime: end, timeZone: 'UTC' },
  onlineMeeting: { joinUrl: `https://teams/${id}` }, organizer: { emailAddress: { name: 'Alex Kim' } }, responseStatus: { response: 'accepted' }, ...patch,
});
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:40.000\n<v Alex Kim>Walk us through retries.\n\n00:00:40.000 --> 00:01:00.000\n<v Sourabh Jain>I added backoff and will send the doc.';

type Handler = (tool: string, args: Record<string, unknown>) => McpCallOutcome | Promise<McpCallOutcome>;
function setup(options: { config?: Partial<MeetingsConfig>; enabled?: boolean; handlers?: Partial<Record<MeetingServer, Handler>>; meta?: () => Promise<string> } = {}) {
  const db = createDatabase({ databasePath: ':memory:' });
  databases.push(db);
  let now = NOW;
  let available = true;
  const events = [
    event('A', 'Retry design review', '2026-12-18T09:00:00', '2026-12-18T10:00:00', { isOrganizer: true }),
    event('B', 'Weekly sync', '2026-12-18T10:00:00', '2026-12-18T10:30:00'),
    event('C', 'Planning', '2026-12-17T14:00:00', '2026-12-17T15:00:00'),
    event('D', 'Declined thing', '2026-12-17T08:00:00', '2026-12-17T09:00:00', { responseStatus: { response: 'declined' } }),
    event('E', 'Ongoing', '2026-12-18T11:30:00', '2026-12-18T12:30:00'),
    { ...event('F', 'Focus time', '2026-12-18T07:00:00', '2026-12-18T08:00:00'), onlineMeeting: null },
  ];
  const calls: string[] = [];
  const handlers: Record<MeetingServer, Handler> = {
    'm365-user': () => wrap({ id: 'u1', displayName: 'Sourabh Jain', mail: 'me@contoso.com' }),
    calendar: (tool, args) => {
      if (tool === 'ListCalendarView') {
        return wrap({ value: events.filter((item) => `${item.start.dateTime}Z` >= String(args.startDateTime).slice(0, 19)
          && `${item.start.dateTime}Z` < String(args.endDateTime).slice(0, 19) + 'Z') });
      }
      const url = String(args.joinWebUrl);
      if (tool === 'GetOnlineMeetingAttendanceReports') {
        // Graph serves attendance reports to the organizer only (meeting A).
        if (!url.endsWith('/A')) return fail('(Forbidden)');
        return wrap({ allReports: [{ id: 'r', meetingStartDateTime: '2026-12-18T09:00:00Z' }],
          selectedReport: { id: 'r', attendanceRecords: [{ identityId: 'u1', totalAttendanceInSeconds: 1500 }] } });
      }
      if (tool === 'GetOnlineMeetingTranscripts') {
        if (url.endsWith('/G')) return wrap({ allTranscripts: [{ id: 't' }], selectedTranscript: { id: 't', content: VTT.split('\n\n00:00:40')[0] } });
        return url.endsWith('/A') ? wrap({ allTranscripts: [{ id: 't' }], selectedTranscript: { id: 't', content: VTT } }) : fail('(Forbidden)');
      }
      if (url.endsWith('/G')) return wrap({ allInsights: [{ id: 'i', meetingNotes: [{ title: 'Late topic' }] }] });
      return url.endsWith('/B') || url.endsWith('/A') || url.endsWith('/H') ? fail('NotFound') : fail('(Forbidden)');
    },
    workiq: (_tool, args) => String(args.question).includes('2026-12-18')
      ? { ok: true, text: JSON.stringify([{ subject: 'Weekly sync', start: '2026-12-18T10:00:00Z', attended: true, spoke: true, spokeMinutes: 5, topics: ['Sprint scope'] }]) }
      : { ok: true, text: '[]' },
    ...options.handlers,
  };
  const source: MeetingSource = {
    availability: () => available ? { available: true, reason: null } : { available: false, reason: 'Install Agency' },
    session: async (server, _signal, run) => {
      calls.push(server);
      return run(async (tool, args) => handlers[server](tool, args));
    },
  };
  const store = createMeetingsStore(db, options.enabled ?? true);
  const planner = createPlannerRepo(db);
  const tasks = createPlannerTrackingStore(db, true);
  const meta = vi.fn(options.meta ?? (async () => JSON.stringify({ topics: ['Retry design'], contributions: ['Explained backoff'], actionItems: ['Send the doc'] })));
  let sequence = 0;
  const tracker = createMeetingsTracker({
    source, store, tasks, planner, meta: { run: meta },
    clock: { now: () => new Date(now), isoNow: () => new Date(now).toISOString() },
    ids: { next: () => `task-${++sequence}` }, config: { ...meetingsDefaults, probeGapMs: 0, ...options.config }, timeZone: 'UTC',
  });
  const query = createMeetingsQuery({ store, planner, timeZone: 'UTC' });
  return {
    db, store, planner, tasks, tracker, query, meta, calls, events,
    advance: (ms: number) => { now += ms; },
    setAvailable: (value: boolean) => { available = value; },
    tick: (signal = new AbortController().signal) => tracker.tick(signal),
  };
}

describe('meetings tracker', () => {
  it('reports import progress and builds per-source task evidence', () => {
    const settled = setup();
    settled.store.saveState({ identity: null, lastSyncAt: NOW, lastAskAt: null, failures: 0, retryAfter: 0 });
    expect(settled.tracker.status()).toMatchObject({ importing: false, nextSyncAt: new Date(NOW + 30 * MIN).toISOString() });
    const summarizing = setup();
    summarizing.store.saveState({ identity: null, lastSyncAt: NOW, lastAskAt: null, failures: 0, retryAfter: 0 });
    const base: MeetingRecord = {
      id: 'm', eventId: 'm', subject: 'Sync', start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T10:00:00.000Z', isOrganizer: false,
      organizerName: null, joinUrl: 'u', excluded: false, probe: { attendance: null, transcript: null, insights: null, count: 1, nextAt: null },
      attendance: { attended: false, seconds: 0 }, transcript: null, insights: null, workiq: null, summary: null,
      summaryState: 'pending', summaryAttempts: 0, taskDirty: false, taskId: null, updatedAt: '',
    };
    summarizing.store.save(base);
    expect(summarizing.tracker.status()).toMatchObject({ importing: true, progress: { summariesPending: 1, daysPending: 0, probesPending: 0 } });

    const empty = { topics: [], contributions: [], actionItems: [] };
    const record: MeetingRecord = {
      ...base, transcript: { cues: 1, speakers: 3, totalSpeechSeconds: 0, identified: false, mySeconds: null, myTurns: null, excerpt: [] },
      insights: empty, workiq: { ...empty, attended: null, spoke: null, spokeMinutes: null },
    };
    const evidence = meetingEvidence(record, deriveMeeting(record, 'UTC'));
    expect(evidence.map((item) => item.text)).toEqual([
      'Sync\n2026-12-18T09:00:00.000Z to 2026-12-18T10:00:00.000Z (scheduled 60 min)\nspeaker not identified in the transcript',
      'You do not appear in the attendance report.',
      'Speaker not identified among 3 transcript speakers; talk time unknown.',
      'No highlights reported.',
      'Attended: unknown; spoke: unknown.\nNo highlights reported.',
    ]);
    const silent = { ...record, transcript: { ...record.transcript!, identified: true, mySeconds: 0, myTurns: 0 } };
    expect(meetingEvidence(silent, deriveMeeting(silent, 'UTC'))[2]!.text).toBe('Spoke 0 min across 0 turns; 0% of 0 min of speech by 3 speakers.');
  });
  it('stops probing at the pass time budget and resumes on the next pass', async () => {
    let env!: ReturnType<typeof setup>;
    env = setup({ config: { probeBudgetMs: 5_000, workiqEnabled: false, summaryEnabled: false }, handlers: {
      calendar: (tool, args) => {
        if (tool === 'ListCalendarView') {
          return wrap({ value: env.events.filter((item) => `${item.start.dateTime}Z` >= String(args.startDateTime).slice(0, 19)
            && `${item.start.dateTime}Z` < String(args.endDateTime).slice(0, 19) + 'Z') });
        }
        if (tool === 'GetOnlineMeetingAttendanceReports') env.advance(6_000);
        return fail('(Forbidden)');
      },
    } });
    const probed = () => env.store.between('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z').filter((record) => record.probe.count > 0).length;
    await env.tick();
    expect(probed()).toBe(1);
    await env.tick();
    expect(probed()).toBe(2);
  });

  it('asks never-asked days back to back with the import gap, then uses the normal gap', async () => {
    const env = setup({ config: { workiqImportGapMs: 20_000, workiqGapMs: 120_000, summaryEnabled: false } });
    const asks = () => env.calls.filter((server) => server === 'workiq').length;
    await env.tick();
    expect(asks()).toBe(1);
    env.advance(19_999);
    await env.tick();
    expect(asks()).toBe(1);
    env.advance(1);
    await env.tick();
    expect(asks()).toBe(2);
    env.advance(60_000);
    await env.tick();
    expect(asks()).toBe(2);
  });

  it('probes meetings again when they were probed by an older probe version', async () => {
    const env = setup({ config: { workiqEnabled: false, summaryEnabled: false } });
    await env.tick();
    const review = env.query.list('2026-12-18', '2026-12-19').find((view) => view.subject === 'Retry design review')!;
    const old = env.store.get(review.id)!;
    expect(old.probe).toMatchObject({ count: 1, version: PROBE_VERSION });
    env.store.save({ ...old, attendance: null, probe: { ...old.probe, attendance: 'forbidden', version: undefined } });
    const declined = env.store.between('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z').find((record) => record.excluded)!;
    env.store.save({ ...declined, probe: { ...declined.probe, count: 1, nextAt: null, version: undefined } });
    // No forced listing: the incremental calendar window no longer covers old meetings, yet they are checked again.
    env.calls.length = 0;
    await env.tick();
    expect(env.calls).toEqual(['calendar']);
    expect(env.store.get(review.id)!.probe).toMatchObject({ count: 1, attendance: 'ok', version: PROBE_VERSION });
    expect(env.store.get(review.id)!.attendance).toEqual({ attended: true, seconds: 1500 });
    const untouched = env.store.get(declined.id)!.probe;
    expect([untouched.count, untouched.version]).toEqual([1, undefined]);
  });

  it('retries transient upstream errors with backoff and stops the pass while the upstream is failing', async () => {
    const upstream = fail('MCP error -32001: Remote connection error: Upstream MCP server returned HTTP status 500 Internal Server Error');
    let healthy = false;
    let env!: ReturnType<typeof setup>;
    env = setup({ config: { workiqEnabled: false, summaryEnabled: false, maxProbeErrors: 2 }, handlers: {
      calendar: (tool, args) => {
        if (tool === 'ListCalendarView') {
          return wrap({ value: env.events.filter((item) => `${item.start.dateTime}Z` >= String(args.startDateTime).slice(0, 19)
            && `${item.start.dateTime}Z` < String(args.endDateTime).slice(0, 19) + 'Z') });
        }
        return healthy ? fail('(Forbidden)') : upstream;
      },
    } });
    const records = () => env.store.between('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z').filter((record) => !record.excluded);
    await env.tick();
    const failed = records().filter((record) => record.probe.count > 0);
    expect(failed).toHaveLength(2);
    for (const record of failed) expect(record.probe).toMatchObject({ errors: 1, nextAt: NOW + meetingsDefaults.retryMs, attendance: 'error' });
    expect(records().filter((record) => record.probe.count === 0).length).toBeGreaterThan(0);

    env.advance(meetingsDefaults.retryMs);
    await env.tick();
    const twice = records().filter((record) => record.probe.errors === 2);
    expect(twice.length).toBeGreaterThan(0);
    for (const record of twice) expect(record.probe.nextAt).toBeNull();

    healthy = true;
    env.advance(meetingsDefaults.maxRetryMs);
    await env.tick();
    const settled = records().filter((record) => record.probe.count > 0 && record.probe.errors === 0);
    expect(settled.length).toBeGreaterThan(0);
    for (const record of settled) expect(record.probe.attendance).toBe('forbidden');
  });

  it('pauses between probed meetings and ends the pause when the pass is cancelled', async () => {
    const paced = setup({ config: { probeGapMs: 5, workiqEnabled: false, summaryEnabled: false } });
    await paced.tick();
    expect(paced.store.between('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z').filter((record) => record.probe.count > 0).length).toBeGreaterThan(1);
    const slow = setup({ config: { probeGapMs: 60_000, workiqEnabled: false, summaryEnabled: false } });
    const controller = new AbortController();
    const started = Date.now();
    const pass = slow.tick(controller.signal);
    setTimeout(() => controller.abort(), 50);
    await pass;
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('stays idle while disabled or unavailable', async () => {
    const off = setup({ enabled: false });
    await off.tick();
    expect(off.calls).toEqual([]);
    expect(off.tracker.status()).toMatchObject({ enabled: false, available: true, importing: false, nextSyncAt: null, syncRequested: false });
    expect(off.tracker.requestSync().syncRequested).toBe(false);
    const missing = setup();
    missing.setAvailable(false);
    await missing.tick();
    expect(missing.calls).toEqual([]);
    expect(missing.tracker.status()).toMatchObject({ enabled: true, available: false, unavailableReason: 'Install Agency' });
    const aborted = new AbortController();
    aborted.abort();
    missing.setAvailable(true);
    await missing.tick(aborted.signal);
    missing.tracker.stop();
    await missing.tick();
    expect(missing.calls).toEqual([]);
  });

  it('imports attended meetings with measured and estimated evidence and creates tasks', async () => {
    const env = setup();
    await env.tick();
    expect(env.calls).toEqual(['m365-user', 'calendar', 'workiq']);
    expect(env.meta).toHaveBeenCalledWith(expect.objectContaining({
      featureId: MEETINGS_HOST_FEATURE_ID, scope: 'internal', purpose: 'meeting-summary', noTools: true, toolsOptional: true,
    }));
    expect((env.meta.mock.calls[0] as unknown as [{ prompt: string }])[0].prompt).toContain('I added backoff and will send the doc.');
    const tasks = env.planner.list();
    expect(tasks.map((task) => [task.title, task.date, task.status, task.automaticallyTracked]).sort()).toEqual([
      ['Meeting: Retry design review', '2026-12-18', 'done', true], ['Meeting: Weekly sync', '2026-12-18', 'done', true],
    ]);
    const byTitle = Object.fromEntries(tasks.map((task) => [task.title, task]));
    expect(byTitle['Meeting: Retry design review']!.notes).toBe([
      'Attended 25 min (measured) · spoke 0.3 min (33%, measured) · organizer',
      'My contributions (AI summary of my transcript lines):', '- Explained backoff',
      'Action items (AI summary of my transcript lines):', '- Send the doc',
      'Topics (AI summary of my transcript lines):', '- Retry design',
    ].join('\n'));
    expect(byTitle['Meeting: Weekly sync']!.notes).toBe([
      'Attended 30 min (estimated, scheduled length) · spoke 5 min (estimated)',
      'Topics (M365 Copilot (WorkIQ), estimated):', '- Sprint scope',
    ].join('\n'));
    const provenance = env.tasks.provenance(byTitle['Meeting: Retry design review']!.id)!;
    expect(provenance.featureId).toBe(MEETINGS_HOST_FEATURE_ID);
    expect(provenance.evidence.map((item) => [item.kind, item.label])).toEqual([
      ['meeting', 'Calendar event'], ['meeting', 'Teams attendance report (measured)'], ['meeting', 'Teams transcript (measured)'],
      ['meeting', 'AI summary of my transcript lines'],
    ]);
    expect(provenance.evidence[0]!.text).toContain('You organized this meeting.');
    expect(provenance.evidence[2]!.text).toBe('Spoke 0.3 min across 1 turns; 33% of 1 min of speech by 2 speakers.');
    const weekly = env.tasks.provenance(byTitle['Meeting: Weekly sync']!.id)!;
    expect(weekly.evidence.map((item) => item.label)).toEqual(['Calendar event', 'M365 Copilot (WorkIQ) (estimated)']);
    expect(weekly.evidence[1]!.text).toBe('Attended: true; spoke: true (~5 min).\nTopics: Sprint scope');
    const status = env.tracker.status();
    expect(status).toMatchObject({
      enabled: true, running: false, phase: 'idle', lastError: null, importing: true, lastSyncAt: new Date(NOW).toISOString(),
      nextSyncAt: new Date(NOW + 30 * MIN).toISOString(), retryAt: null,
      progress: { meetings: 3, attended: 2, probesPending: 2, daysPending: 1, summariesPending: 0 },
    });
    const views = env.query.list('2026-12-17', '2026-12-19');
    expect(views.map((view) => [view.subject, view.attendance, view.task?.date ?? null])).toEqual([
      ['Weekly sync', 'attended', '2026-12-18'], ['Retry design review', 'attended', '2026-12-18'], ['Planning', 'unknown', null],
    ]);
    const stats = env.query.stats('2026-12-17', '2026-12-19', 'day');
    expect(stats.totals).toMatchObject({ meetingsAttended: 2, meetingsUnknown: 1, meetingsOrganized: 1,
      attendedMinutes: { measured: 25, estimated: 30 }, talkSeconds: { measured: 20, estimated: 300 } });
  });

  it('spreads WorkIQ asks, resyncs incrementally, keeps user edits and respects deletions', async () => {
    const env = setup();
    await env.tick();
    env.calls.length = 0;
    env.advance(3 * MIN);
    await env.tick();
    expect(env.calls).toEqual(['workiq']);
    expect(env.tracker.status().progress.daysPending).toBe(0);
    env.advance(MIN);
    await env.tick();
    expect(env.calls).toEqual(['workiq']);

    const tasks = env.planner.list();
    const review = tasks.find((task) => task.title === 'Meeting: Retry design review')!;
    const weekly = tasks.find((task) => task.title === 'Meeting: Weekly sync')!;
    env.planner.update({ ...review, title: 'My own title' });
    env.planner.delete(weekly.id);
    env.events[0]!.subject = 'Retry design review v2';
    env.events[1]!.subject = 'Weekly sync (moved)';
    env.events[2]!.isCancelled = true;
    expect(env.tracker.requestSync().syncRequested).toBe(true);
    await env.tick();
    expect(env.calls.slice(1)).toEqual(['calendar']);
    const after = env.planner.list();
    expect(after.map((task) => task.title)).toEqual(['My own title']);
    expect(env.store.get(env.query.list('2026-12-17', '2026-12-19').find((view) => view.subject === 'Weekly sync (moved)')!.id)!.taskId).toBeNull();
    expect(env.query.list('2026-12-17', '2026-12-19').map((view) => view.subject)).not.toContain('Planning');
    expect(env.tracker.status().syncRequested).toBe(false);

    env.calls.length = 0;
    env.advance(6 * HOUR);
    await env.tick();
    expect(env.calls).toEqual(['calendar', 'workiq']);
    const reprobed = env.query.list('2026-12-18', '2026-12-19').find((view) => view.subject === 'Retry design review v2')!;
    const record = env.store.get(reprobed.id)!;
    expect(record.probe.count).toBe(2);
    expect(record.transcript!.excerpt).toEqual([]);
    expect(env.meta).toHaveBeenCalledTimes(1);
    env.advance(6 * HOUR);
    await env.tick();
    expect(env.store.get(reprobed.id)!.probe).toMatchObject({ count: 3, nextAt: null });
  });

  it('backs off after failures, then Sync now retries', async () => {
    const env = setup({ handlers: { calendar: () => fail('unreachable') } });
    await env.tick();
    expect(env.tracker.status()).toMatchObject({
      lastError: expect.stringContaining('could not read your calendar'), retryAt: new Date(NOW + 5 * MIN).toISOString(),
    });
    env.calls.length = 0;
    env.advance(MIN);
    await env.tick();
    expect(env.calls).toEqual([]);
    env.tracker.requestSync();
    await env.tick();
    expect(env.calls).toEqual(['calendar']);
    expect(env.tracker.status().retryAt).toBe(new Date(NOW + MIN + 10 * MIN).toISOString());
    expect(env.tracker.status().syncRequested).toBe(false);
  });

  it('fails the pass when the Microsoft identity is unavailable', async () => {
    const env = setup({ handlers: { 'm365-user': () => fail('signed out') } });
    await env.tick();
    expect(env.calls).toEqual(['m365-user']);
    expect(env.tracker.status().lastError).toContain('Agency');
  });

  it('cancels quietly when paused, stopped or aborted mid-pass', async () => {
    let tracker: ReturnType<typeof setup>['tracker'];
    const paused = setup({ handlers: { 'm365-user': () => { tracker.setEnabled(false); return wrap({ id: 'u1', displayName: 'Me' }); } } });
    tracker = paused.tracker;
    await paused.tick();
    expect(paused.calls).toEqual(['m365-user', 'calendar']);
    expect(paused.tracker.status()).toMatchObject({ enabled: false, lastError: null });
    expect(paused.tracker.setEnabled(true)).toMatchObject({ enabled: true, syncRequested: true });

    const parent = new AbortController();
    const aborted = setup({ handlers: { calendar: () => { parent.abort(); return wrap({ value: [] }); } } });
    await aborted.tick(parent.signal);
    expect(aborted.tracker.status().lastError).toBeNull();

    const stopped = setup({ meta: async () => { stopped.tracker.stop(); throw new Error('cancelled'); } });
    await stopped.tick();
    expect(stopped.tracker.status().lastError).toBeNull();

    const workiqStopped = setup({ handlers: { workiq: () => { workiqStopped.tracker.stop(); throw new Error('cancelled'); } } });
    await workiqStopped.tick();
    expect(workiqStopped.tracker.status().lastError).toBeNull();
  });

  it('retries WorkIQ days and summaries with backoff without failing the pass', async () => {
    const env = setup({
      config: { workiqGapMs: 0, workiqImportGapMs: 0 },
      handlers: { workiq: () => fail('busy') },
      meta: async () => 'not json',
    });
    await env.tick();
    expect(env.tracker.status().lastError).toBeNull();
    expect(env.store.day('2026-12-18')).toMatchObject({ status: 'failed', failures: 1, retryAfter: NOW + 5 * MIN });
    env.calls.length = 0;
    env.advance(MIN);
    await env.tick();
    expect(env.calls).toEqual(['workiq']);
    expect(env.store.day('2026-12-17')).toMatchObject({ status: 'failed', failures: 1 });
    env.advance(MIN);
    await env.tick();
    expect(env.meta).toHaveBeenCalledTimes(3);
    const record = env.store.pendingSummaries(5);
    expect(record).toEqual([]);
    const failed = env.query.list('2026-12-18', '2026-12-19').find((view) => view.subject === 'Retry design review')!;
    expect(env.store.get(failed.id)).toMatchObject({ summaryState: 'failed', summaryAttempts: 3, transcript: { excerpt: [] } });
    env.advance(5 * MIN);
    await env.tick();
    expect(env.store.day('2026-12-18')).toMatchObject({ status: 'failed', failures: 2 });
  });

  it('honours disabled WorkIQ and summaries and re-asks changed days only after a while', async () => {
    const quiet = setup({ config: { workiqEnabled: false, summaryEnabled: false } });
    await quiet.tick();
    expect(quiet.calls).toEqual(['m365-user', 'calendar']);
    expect(quiet.meta).not.toHaveBeenCalled();
    expect(quiet.tracker.status().progress).toMatchObject({ daysPending: 0, summariesPending: 0 });
    const review = quiet.query.list('2026-12-18', '2026-12-19').find((view) => view.subject === 'Retry design review')!;
    expect(quiet.store.get(review.id)!.transcript!.excerpt).toEqual([]);

    const env = setup({ config: { workiqGapMs: 0, workiqImportGapMs: 0 } });
    await env.tick();
    await env.tick();
    const future: MeetingRecord = { ...env.store.get(review.id)!, id: 'future', eventId: 'future', start: '2026-12-18T13:00:00.000Z',
      end: '2026-12-18T14:00:00.000Z', attendance: null, transcript: null, taskDirty: false };
    env.store.save(future);
    env.store.save({ ...future, id: 'old', eventId: 'old', joinUrl: 'https://teams/H', isOrganizer: false, start: '2026-12-15T09:00:00.000Z',
      end: '2026-12-15T10:00:00.000Z', summaryState: null, attendance: null,
      transcript: { cues: 1, speakers: 1, totalSpeechSeconds: 60, identified: true, mySeconds: 60, myTurns: 1, excerpt: [] },
      probe: { ...future.probe, count: 0, nextAt: NOW - HOUR } });
    env.events.push(event('G', 'Late addition', '2026-12-18T10:30:00', '2026-12-18T11:00:00'));
    env.calls.length = 0;
    env.tracker.requestSync();
    await env.tick();
    expect(env.calls).toEqual(['calendar']);
    expect(env.store.get('old')!.probe).toMatchObject({ count: 1, nextAt: null, insights: 'not-found' });
    const late = env.query.list('2026-12-18', '2026-12-19').find((view) => view.subject === 'Late addition')!;
    expect(late).toMatchObject({ attendance: 'unknown', speakerIdentified: false, topics: { items: ['Late topic'], source: 'ai-insights' } });
    expect(env.store.get(late.id)!.summaryState).toBeNull();
    expect(env.tracker.status().progress.daysPending).toBe(1);
    env.advance(HOUR);
    env.tracker.requestSync();
    await env.tick();
    expect(env.calls.at(-1)).toBe('workiq');
  });
});
