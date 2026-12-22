import { createHash } from 'node:crypto';
import type { Clock } from '../kernel/clock.js';
import type { IdGenerator } from '../kernel/id-generator.js';
import type { MetaRunner } from '../meta/meta-runner.js';
import type { PlannerTask } from '../planner/planner-contract.js';
import type { PlannerRepo } from '../planner/planner-repo-port.js';
import type { GeneratedFields, WorkEvidence, WorkTrackingStore } from '../planner-tracking/tracking-contract.js';
import type { MeetingsConfig } from './config.js';
import type {
  CalendarMeeting, McpToolCall, MeetingAvailability, MeetingIdentity, MeetingRecord, MeetingSource, MeetingsPhase, MeetingsProgress,
  MeetingsStatus, MeetingsStore, MeetingsTracker, MeetingView,
} from './meetings-contract.js';
import { deriveMeeting, involvementLine, meetingNotes, sourceLabel } from './meeting-evidence.js';
import {
  listCalendar, memoizeCalls, parseWorkIqAnswer, probeAttendance, probeInsights, probeTranscript, readIdentity, workIqQuestion,
} from './meeting-graph.js';
import { buildMeetingSummaryPrompt, parseMeetingSummary } from './meeting-summary.js';
import { localDay } from './meeting-support.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
/**
 * Bump when probing changes what it can read, so meetings probed by an older
 * version are probed again (2: every meeting's attendance, organizer id only as a
 * retry; 3: transient upstream errors are retried instead of being final).
 */
export const PROBE_VERSION = 3;
/** Synthetic internal host for meeting summaries (IDE AI), like other internal trackers. */
export const MEETINGS_HOST_FEATURE_ID = 'internal-meetings';
const SYNC_ERROR = 'Meeting sync could not read your calendar through Agency. Existing meetings and tasks are unchanged; it will retry. Check that Agency is installed and signed in.';

export interface MeetingsTrackerDeps {
  source: MeetingSource;
  store: MeetingsStore;
  tasks: Pick<WorkTrackingStore, 'get' | 'save' | 'atomic'>;
  planner: Pick<PlannerRepo, 'get' | 'create' | 'update'>;
  meta: Pick<MetaRunner, 'run'>;
  clock: Clock;
  ids: IdGenerator;
  config: MeetingsConfig;
  timeZone: string;
}

interface PendingDay { day: string; fingerprint: string; meetings: MeetingRecord[]; due: boolean }

const backoff = (config: MeetingsConfig, failures: number) => Math.min(config.maxRetryMs, config.retryMs * 2 ** (failures - 1));
/** Waits between probes; 0 just yields to the event loop. Cancellation ends the wait early. */
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (ms <= 0) { setImmediate(resolve); return; }
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
  signal.addEventListener('abort', done, { once: true });
});

/** Task evidence: one item per source, without other participants' names. */
export function meetingEvidence(record: MeetingRecord, view: MeetingView): WorkEvidence[] {
  const item = (source: string, label: string, text: string): WorkEvidence =>
    ({ id: `meeting:${record.id}:${source}`, kind: 'meeting', label, text, at: record.start, sessionId: null, completed: true });
  const lists = (facts: { topics: string[]; contributions: string[]; actionItems: string[] }) => [
    facts.topics.length ? `Topics: ${facts.topics.join('; ')}` : '',
    facts.contributions.length ? `Contributions: ${facts.contributions.join('; ')}` : '',
    facts.actionItems.length ? `Action items: ${facts.actionItems.join('; ')}` : '',
  ].filter(Boolean).join('\n') || 'No highlights reported.';
  const items = [item('calendar', 'Calendar event', `${record.subject}\n${record.start} to ${record.end} (scheduled ${view.scheduledMinutes} min)${
    record.isOrganizer ? '\nYou organized this meeting.' : ''}\n${involvementLine(view)}`)];
  if (record.attendance) {
    items.push(item('attendance', `${sourceLabel('attendance-report')} (measured)`, record.attendance.attended
      ? `Attended ${Math.round(record.attendance.seconds / 60)} min.` : 'You do not appear in the attendance report.'));
  }
  if (record.transcript) {
    const facts = record.transcript;
    items.push(item('transcript', `${sourceLabel('transcript')} (measured)`, facts.identified
      ? `Spoke ${Math.round(facts.mySeconds! / 6) / 10} min across ${facts.myTurns} turns; ${facts.totalSpeechSeconds
        ? Math.round((facts.mySeconds! / facts.totalSpeechSeconds) * 100) : 0}% of ${Math.round(facts.totalSpeechSeconds / 60)} min of speech by ${facts.speakers} speakers.`
      : `Speaker not identified among ${facts.speakers} transcript speakers; talk time unknown.`));
  }
  if (record.insights) items.push(item('insights', sourceLabel('ai-insights'), lists(record.insights)));
  if (record.workiq) {
    const facts = record.workiq;
    items.push(item('workiq', `${sourceLabel('workiq')} (estimated)`, [
      `Attended: ${facts.attended ?? 'unknown'}; spoke: ${facts.spoke ?? 'unknown'}${facts.spokeMinutes == null ? '' : ` (~${facts.spokeMinutes} min)`}.`,
      lists(facts),
    ].join('\n')));
  }
  if (record.summary) items.push(item('summary', sourceLabel('transcript-summary'), lists(record.summary)));
  return items;
}

/** Bounded, resumable background passes; each MCP server runs once per pass and is always closed. */
export function createMeetingsTracker(deps: MeetingsTrackerDeps): MeetingsTracker {
  const { config, store, timeZone } = deps;
  let stopped = false;
  let forced = false;
  let active: AbortController | null = null;
  // Availability probes the filesystem, so it refreshes in background ticks, never on request paths.
  const live: {
    enabled: boolean; running: boolean; phase: MeetingsPhase; lastError: string | null; progress: MeetingsProgress | null;
    availability: MeetingAvailability;
  } = {
    enabled: store.enabled(), running: false, phase: 'idle', lastError: null, progress: null,
    availability: deps.source.availability(),
  };
  const recent = (now: number) => store.between(new Date(now - (config.lookbackDays + 1) * DAY).toISOString(), new Date(now + DAY).toISOString());

  const pendingDays = (records: MeetingRecord[], now: number): PendingDay[] => {
    const days = new Map<string, MeetingRecord[]>();
    for (const record of records) {
      if (record.excluded || Date.parse(record.end) > now) continue;
      const day = localDay(record.start, timeZone);
      days.set(day, [...days.get(day) ?? [], record]);
    }
    const pending: PendingDay[] = [];
    for (const [day, meetings] of days) {
      if (meetings.every((record) => record.attendance || record.transcript?.identified)) continue;
      const fingerprint = createHash('sha256').update(JSON.stringify(meetings.map((record) => [record.id, record.subject, record.start]).sort()))
        .digest('hex');
      const asked = store.day(day);
      if (asked?.status === 'done' && asked.fingerprint === fingerprint) continue;
      const due = !asked || (asked.status === 'done' ? now - asked.askedAt >= config.syncIntervalMs * 2 : asked.retryAfter <= now);
      pending.push({ day, fingerprint, meetings, due });
    }
    return pending.sort((a, b) => b.day.localeCompare(a.day));
  };

  const progress = (now: number): MeetingsProgress => {
    const records = recent(now).filter((record) => !record.excluded);
    return {
      meetings: records.length,
      attended: records.filter((record) => deriveMeeting(record, timeZone).attendance === 'attended').length,
      probesPending: records.filter((record) => record.probe.nextAt !== null).length,
      daysPending: config.workiqEnabled ? pendingDays(records, now).length : 0,
      summariesPending: records.filter((record) => record.summaryState === 'pending').length,
    };
  };

  const status = (): MeetingsStatus => {
    const now = deps.clock.now().getTime();
    const persisted = store.state();
    const { availability } = live;
    live.progress ??= progress(now);
    const iso = (value: number | null) => value === null ? null : new Date(value).toISOString();
    return {
      enabled: live.enabled, available: availability.available, unavailableReason: availability.reason,
      running: live.running, phase: live.phase, syncRequested: forced,
      lastSyncAt: iso(persisted.lastSyncAt),
      nextSyncAt: live.enabled && persisted.lastSyncAt !== null ? iso(persisted.lastSyncAt + config.syncIntervalMs) : null,
      retryAt: persisted.retryAfter > now ? iso(persisted.retryAfter) : null,
      lastError: live.lastError,
      importing: live.enabled && (persisted.lastSyncAt === null || live.progress.probesPending > 0
        || live.progress.daysPending > 0 || live.progress.summariesPending > 0),
      progress: { ...live.progress }, lookbackDays: config.lookbackDays,
      workiqEnabled: config.workiqEnabled, summaryEnabled: config.summaryEnabled,
    };
  };

  const upsert = (meeting: CalendarMeeting) => {
    const id = createHash('sha256').update(meeting.eventId).digest('hex').slice(0, 32);
    const existing = store.get(id);
    const excluded = meeting.cancelled || /declined/i.test(meeting.response);
    const fields = {
      subject: meeting.subject, start: meeting.start, end: meeting.end, isOrganizer: meeting.isOrganizer,
      organizerName: meeting.organizerName, joinUrl: meeting.joinUrl, excluded,
    };
    const updatedAt = deps.clock.isoNow();
    if (!existing) {
      store.save({
        id, eventId: meeting.eventId, ...fields,
        probe: { attendance: null, transcript: null, insights: null, count: 0, nextAt: excluded ? null : Date.parse(meeting.end) + 900_000, version: PROBE_VERSION },
        attendance: null, transcript: null, insights: null, workiq: null, summary: null,
        summaryState: null, summaryAttempts: 0, taskDirty: !excluded, taskId: null, updatedAt,
      });
    } else if ((Object.keys(fields) as (keyof typeof fields)[]).some((key) => existing[key] !== fields[key])) {
      store.save({ ...existing, ...fields, taskDirty: true, updatedAt });
    }
  };

  /** Meetings checked by an older probe version are checked again, including ones the incremental listing no longer covers. */
  const requeueStale = (now: number) => {
    for (const record of recent(now)) {
      if (record.excluded || record.probe.count === 0 || (record.probe.version ?? 1) >= PROBE_VERSION) continue;
      store.save({ ...record, probe: { ...record.probe, count: 0, errors: 0, nextAt: Date.parse(record.end) + 900_000, version: PROBE_VERSION },
        updatedAt: deps.clock.isoNow() });
    }
  };

  const probe = async (call: McpToolCall, record: MeetingRecord, identity: MeetingIdentity, now: number) => {
    const attendance = await probeAttendance(call, record, identity, config.callTimeoutMs);
    const transcript = await probeTranscript(call, record, identity, {
      timeoutMs: config.callTimeoutMs, maxChars: config.maxTranscriptChars, excerptChars: config.summaryMaxChars,
    });
    const insights = await probeInsights(call, record, identity, config.callTimeoutMs);
    const next: MeetingRecord = {
      ...record, taskDirty: true, updatedAt: deps.clock.isoNow(),
      probe: { attendance: attendance.result, transcript: transcript.result, insights: insights.result, count: record.probe.count + 1, nextAt: null, version: PROBE_VERSION },
    };
    if (attendance.facts) next.attendance = attendance.facts;
    if (insights.facts) next.insights = insights.facts;
    if (transcript.facts) {
      const summarize = config.summaryEnabled && transcript.facts.excerpt.length > 0 && record.summaryState !== 'done';
      next.transcript = summarize ? transcript.facts : { ...transcript.facts, excerpt: [] };
      if (summarize) next.summaryState = 'pending';
    }
    const results = [attendance.result, transcript.result, insights.result];
    // Throttling and upstream 5xx answers say nothing about the meeting: retry with backoff, whatever its age.
    const transient = results.includes('error');
    if (transient) {
      const errors = (record.probe.errors ?? 0) + 1;
      next.probe.errors = errors;
      if (errors < config.maxProbeErrors) next.probe.nextAt = now + backoff(config, errors);
    } else {
      next.probe.errors = 0;
      // Transcripts and reports can appear hours after a meeting; recheck recent meetings a few times.
      if (results.includes('not-found') && next.probe.count < 3 && now - Date.parse(record.end) < DAY) next.probe.nextAt = now + 6 * HOUR;
    }
    store.save(next);
    return transient;
  };

  const askDay = async (pending: PendingDay, signal: AbortSignal, now: number) => {
    try {
      const reply = await deps.source.session('workiq', signal, (call) =>
        call('ask', { question: workIqQuestion(pending.day, timeZone), timeZone }, config.workiqTimeoutMs));
      if (!reply.ok) throw new Error('WorkIQ answer unavailable');
      const matches = parseWorkIqAnswer(reply.text, pending.meetings, timeZone);
      for (const [id, facts] of matches) {
        const fresh = store.get(id)!;
        store.save({ ...fresh, workiq: facts, taskDirty: true, updatedAt: deps.clock.isoNow() });
      }
      store.saveDay({ day: pending.day, fingerprint: pending.fingerprint, status: 'done', askedAt: now, retryAfter: 0, failures: 0 });
    } catch (error) {
      if (signal.aborted) throw error;
      const failures = (store.day(pending.day)?.failures ?? 0) + 1;
      store.saveDay({
        day: pending.day, fingerprint: pending.fingerprint, status: 'failed', askedAt: now,
        retryAfter: now + backoff(config, failures), failures,
      });
    }
  };

  const summarize = async (record: MeetingRecord, signal: AbortSignal) => {
    try {
      const raw = await deps.meta.run({
        featureId: MEETINGS_HOST_FEATURE_ID, scope: 'internal', purpose: 'meeting-summary', label: 'Meeting involvement summary',
        prompt: buildMeetingSummaryPrompt(record), noTools: true, toolsOptional: true,
        signal: AbortSignal.any([signal, AbortSignal.timeout(config.summaryTimeoutMs)]),
      });
      signal.throwIfAborted();
      const summary = parseMeetingSummary(raw);
      const fresh = store.get(record.id)!;
      store.save({ ...fresh, summary, summaryState: 'done', transcript: { ...fresh.transcript!, excerpt: [] }, taskDirty: true, updatedAt: deps.clock.isoNow() });
    } catch (error) {
      if (signal.aborted) throw error;
      const fresh = store.get(record.id)!;
      const attempts = fresh.summaryAttempts + 1;
      const failed = attempts >= 3;
      store.save({
        ...fresh, summaryAttempts: attempts, summaryState: failed ? 'failed' : 'pending',
        transcript: failed ? { ...fresh.transcript!, excerpt: [] } : fresh.transcript, updatedAt: deps.clock.isoNow(),
      });
    }
  };

  /** One Task Tracker task per attended meeting; user edits win and deletions leave a tombstone. */
  const upsertTask = (record: MeetingRecord, view: MeetingView): string | null => {
    const key = `meeting:${record.id}`;
    const prior = deps.tasks.get(key);
    const existing = prior ? deps.planner.get(prior.taskId) : null;
    if (prior && !existing) return null;
    const now = deps.clock.isoNow();
    const generated: GeneratedFields = { title: `Meeting: ${record.subject}`.slice(0, 200), notes: meetingNotes(view), status: 'done' };
    const locked = new Set<keyof GeneratedFields>(prior?.locked);
    const task: PlannerTask = existing ? { ...existing } : {
      id: deps.ids.next(), ...generated, priority: 'p2', kind: 'task', prUrl: '', date: view.day, repoId: null,
      launchKind: null, featureId: null, sessionId: null, launchLabel: null, backloggedAt: null, createdAt: now, updatedAt: now,
    };
    for (const field of ['title', 'notes', 'status'] as const) {
      if (existing && existing[field] !== prior!.generated[field]) locked.add(field);
      if (!locked.has(field)) {
        if (field === 'status') task.status = generated.status;
        else task[field] = generated[field];
      }
    }
    task.updatedAt = now;
    if (existing) deps.planner.update(task);
    else deps.planner.create(task);
    deps.tasks.save({
      key, taskId: task.id, repoId: null, generated, locked: [...locked],
      provenance: { featureId: MEETINGS_HOST_FEATURE_ID, updatedAt: now, completion: 'reported-complete', evidence: meetingEvidence(record, view) },
    });
    return task.id;
  };

  const syncTasks = () => {
    for (const record of store.dirtyTasks(50)) {
      const view = deriveMeeting(record, timeZone);
      if (record.excluded || view.attendance !== 'attended') {
        store.save({ ...record, taskDirty: false });
        continue;
      }
      deps.tasks.atomic(() => {
        store.save({ ...record, taskDirty: false, taskId: upsertTask(record, view) });
      });
    }
  };

  return {
    status,
    setEnabled(enabled) {
      store.setEnabled(enabled);
      live.enabled = enabled;
      if (!enabled) { active?.abort(); forced = false; }
      else forced = true;
      return status();
    },
    requestSync() {
      if (live.enabled) forced = true;
      return status();
    },
    stop() {
      stopped = true;
      active?.abort();
    },
    async tick(parent) {
      if (stopped || live.running || parent.aborted) return;
      live.availability = deps.source.availability();
      if (!live.enabled || !live.availability.available) return;
      live.running = true;
      const controller = new AbortController();
      active = controller;
      const abort = () => controller.abort();
      parent.addEventListener('abort', abort, { once: true });
      const { signal } = controller;
      const state = store.state();
      const now = deps.clock.now().getTime();
      try {
        if (state.retryAfter > now && !forced) return;
        const calendarDue = forced || state.lastSyncAt === null || now - state.lastSyncAt >= config.syncIntervalMs;
        if (!state.identity) {
          live.phase = 'identity';
          state.identity = await deps.source.session('m365-user', signal, (call) => readIdentity(call, config.callTimeoutMs));
          if (!state.identity) throw new Error('Microsoft identity unavailable');
        }
        const identity = state.identity;
        requeueStale(now);
        if (calendarDue || store.pendingProbes(now, 1).length) {
          await deps.source.session('calendar', signal, async (raw) => {
            const call = memoizeCalls(raw);
            if (calendarDue) {
              live.phase = 'listing';
              const floor = now - config.lookbackDays * DAY;
              const from = state.lastSyncAt === null ? floor : Math.max(floor, state.lastSyncAt - DAY);
              for (let start = from; start < now; start += config.windowDays * DAY) {
                const meetings = await listCalendar(call, start, Math.min(now, start + config.windowDays * DAY), config.callTimeoutMs);
                signal.throwIfAborted();
                for (const meeting of meetings) if (Date.parse(meeting.end) <= now) upsert(meeting);
              }
            }
            live.phase = 'probing';
            const probeDeadline = deps.clock.now().getTime() + config.probeBudgetMs;
            let failing = 0;
            for (const record of store.pendingProbes(now, config.maxProbesPerPass)) {
              if (deps.clock.now().getTime() >= probeDeadline) break;
              failing = await probe(call, record, identity, now) ? failing + 1 : 0;
              signal.throwIfAborted();
              // The upstream is throttling or down: stop this pass rather than spend the backlog on errors.
              if (failing >= 2) break;
              await pause(config.probeGapMs, signal);
            }
          });
          if (calendarDue) { state.lastSyncAt = now; forced = false; }
        }
        const dueDays = config.workiqEnabled ? pendingDays(recent(now), now).filter((day) => day.due) : [];
        // Days never asked yet are the first import: ask them back to back with a short gap.
        const askGap = dueDays.some((day) => !store.day(day.day)) ? config.workiqImportGapMs : config.workiqGapMs;
        if (dueDays.length && (state.lastAskAt === null || now - state.lastAskAt >= askGap)) {
          live.phase = 'asking';
          state.lastAskAt = now;
          await askDay(dueDays[0]!, signal, now);
        }
        const pendingSummary = config.summaryEnabled ? store.pendingSummaries(1)[0] : undefined;
        if (pendingSummary) {
          live.phase = 'summarizing';
          await summarize(pendingSummary, signal);
        }
        live.phase = 'tasks';
        syncTasks();
        state.failures = 0;
        state.retryAfter = 0;
        live.lastError = null;
      } catch {
        if (signal.aborted && (parent.aborted || stopped || !live.enabled)) return;
        state.failures++;
        state.retryAfter = now + backoff(config, state.failures);
        forced = false;
        live.lastError = SYNC_ERROR;
      } finally {
        parent.removeEventListener('abort', abort);
        store.saveState(state);
        active = null;
        live.progress = progress(deps.clock.now().getTime());
        live.running = false;
        live.phase = 'idle';
      }
    },
  };
}
