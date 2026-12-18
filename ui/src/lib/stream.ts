import type {
  ContextStatus,
  ContextStatusPhase,
  PrReview,
  RepositoryContext,
  ReviewBoardActivity,
  Session,
  StoredUsage,
  Automation,
  Subagent,
} from './types.js';

/** Normalized live events consumed by the reducer. */
export type StreamEvent =
  | { type: 'meta.usage.updated'; featureId: string; operationId: string }
  | { type: 'stream.interrupted' | 'stream.reconnected' | 'stream.truncated' }
  | { type: 'session.started'; session: Session }
  | { type: 'session.ended'; session: Session }
  | { type: 'session.updated'; session: Session }
  | { type: 'session.file'; sessionId: string }
  | {
      type: 'session.notice';
      sessionId: string;
      level: 'info' | 'error';
      message: string;
    }
  | { type: 'usage.recorded'; usage: StoredUsage }
  | { type: 'repository.context.updated'; context: RepositoryContext }
  | { type: 'pr.review.updated'; review: PrReview }
  | { type: 'context.status'; status: ContextStatus }
  | { type: 'automation.updated'; automation: Automation }
  | { type: 'automation.removed'; id: string }
  | { type: 'subagent.updated'; subagent: Subagent }
  | { type: 'review.board.activity'; activity: ReviewBoardActivity };

/** Stable key for a context-status entry: one live phase per scope target. */
export function contextStatusKey(scope: string, scopeId: string): string {
  return `${scope}:${scopeId}`;
}

/** Stable key for a perspective's live activity: one stream per feature+lens. */
export function reviewBoardActivityKey(
  featureId: string,
  perspectiveId: string,
): string {
  return `${featureId}:${perspectiveId}`;
}

/** The most recent live activity captured for one perspective's run. */
export interface ReviewBoardActivityState {
  /** The metasession the lines belong to; a new id resets the buffer. */
  sessionId: string;
  /** Most recent activity lines, oldest first, capped to the tail. */
  lines: string[];
}

/** How many trailing activity lines to keep per perspective run. */
const MAX_ACTIVITY_LINES = 60;

export interface LiveState {
  revision?: number;
  sessionRevision?: number;
  /** Session lifecycle events per feature, so a feature refetches only its own sessions. */
  sessionRevisionByFeature?: Record<string, number>;
  /** Bumps on stream gaps, when every feature must refetch its sessions. */
  sessionResync?: number;
  streamInterrupted?: boolean;
  liveCacheTruncated?: boolean;
  usageHistoryTruncated?: boolean;
  /** Bumps on every stream gap/overflow so consumers refetch authoritative usage. */
  streamEpoch?: number;
  /** Warm-meta usage updates observed per feature (PR review, Review Board). */
  metaUsageByFeature?: Record<string, number>;
  cacheCharacters?: Partial<Record<LiveCollection, number>>;
  sessions: Record<string, Session>;
  usageByKey: Record<string, StoredUsage>;
  repositoryContexts: Record<string, RepositoryContext>;
  prReviews: Record<string, PrReview>;
  contextStatus: Record<string, ContextStatusPhase>;
  automations: Record<string, Automation>;
  subagents: Record<string, Subagent>;
  /** Live per-perspective review-board activity, keyed by feature+perspective. */
  reviewBoardActivity: Record<string, ReviewBoardActivityState>;
  /**
   * Per-session count of observed file create/edit events. Bumps on every
   * `session.file`; consumers use it as an effect dependency to re-fetch the
   * authoritative session file list so the Files view updates live.
   */
  fileChangesBySession: Record<string, number>;
}

export const initialLiveState: LiveState = {
  sessions: {},
  usageByKey: {},
  repositoryContexts: {},
  prReviews: {},
  contextStatus: {},
  automations: {},
  subagents: {},
  reviewBoardActivity: {},
  fileChangesBySession: {},
};

type LiveCollection = 'sessions' | 'usageByKey' | 'repositoryContexts' | 'prReviews' |
  'contextStatus' | 'automations' | 'subagents' | 'reviewBoardActivity' | 'fileChangesBySession';

export const MAX_LIVE_CACHE_ENTRIES = 256;
export const MAX_LIVE_CACHE_CHARACTERS = 256 * 1024;
export const MAX_LIVE_EVENT_CHARACTERS = 1024 * 1024;
const STATS_EVENTS = new Set([
  'meta.usage.updated',
  'session.started', 'session.ended', 'session.updated', 'usage.recorded',
  'stream.interrupted', 'stream.reconnected', 'stream.truncated',
]);
const SESSION_EVENTS = new Set([
  'session.started', 'session.ended', 'session.updated',
  'stream.interrupted', 'stream.reconnected', 'stream.truncated',
]);

function entryCharacters(key: string, value: unknown): number {
  return key.length + JSON.stringify(value).length;
}

/** Bound each derived cache, never the authoritative persisted usage ledger. */
function retain<K extends LiveCollection>(
  state: LiveState, collection: K, key: string, value: LiveState[K][string] | undefined,
): LiveState {
  const rows = { ...state[collection] };
  let characters: number = state.cacheCharacters?.[collection] ??
    Object.entries(rows).reduce<number>((total, [id, item]) => total + entryCharacters(id, item), 0);
  if (Object.hasOwn(rows, key)) {
    characters -= entryCharacters(key, rows[key]);
    delete rows[key];
  }
  let truncated = false;
  if (value !== undefined) {
    const size = entryCharacters(key, value);
    if (size <= MAX_LIVE_CACHE_CHARACTERS) {
      rows[key] = value;
      characters += size;
    } else {
      truncated = true;
    }
  }
  const keys = Object.keys(rows);
  let count = keys.length;
  for (const id of keys) {
    if (count <= MAX_LIVE_CACHE_ENTRIES && characters <= MAX_LIVE_CACHE_CHARACTERS) break;
    characters -= entryCharacters(id, rows[id]);
    delete rows[id];
    count--;
    truncated = true;
  }
  return {
    ...state,
    [collection]: rows,
    cacheCharacters: { ...state.cacheCharacters, [collection]: characters },
    liveCacheTruncated: state.liveCacheTruncated === true || truncated,
    usageHistoryTruncated: state.usageHistoryTruncated === true || (collection === 'usageByKey' && truncated),
  };
}

/** Stable key that dedupes usage events by session + turn. */
export function usageKey(sessionId: string, turnIndex: number): string {
  return `${sessionId}:${turnIndex}`;
}

/**
 * Parses a raw backend SSE frame (event name + JSON data) into a normalized
 * {@link StreamEvent}, or null for frames we do not surface (e.g. process exit).
 */
/**
 * Decodes one SSE frame. A frame that is not JSON, or is not a JSON object,
 * cannot be routed to any reducer case, so it is dropped rather than thrown:
 * this runs inside an EventSource listener where a throw is an unhandled error
 * that silently skips the dispatch and tells nobody anything useful.
 */
export function parseServerEvent(
  name: string,
  data: string,
): StreamEvent | null {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isStreamPayload(payload)) {
    return null;
  }
  return routeServerEvent(name, payload);
}

function isStreamPayload(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function routeServerEvent(
  name: string,
  payload: Record<string, unknown>,
): StreamEvent | null {
  switch (name) {
    case 'session.started':
      return { type: 'session.started', session: payload as unknown as Session };
    case 'session.ended':
      return { type: 'session.ended', session: payload as unknown as Session };
    case 'session.updated':
      return { type: 'session.updated', session: payload as unknown as Session };
    case 'session.file':
      return typeof payload.sessionId === 'string'
        ? { type: 'session.file', sessionId: payload.sessionId }
        : null;
    case 'session.notice': {
      if (typeof payload.sessionId !== 'string' || typeof payload.message !== 'string') {
        return null;
      }
      return {
        type: 'session.notice',
        sessionId: payload.sessionId,
        level: payload.level === 'error' ? 'error' : 'info',
        message: payload.message,
      };
    }
    case 'meta.usage.updated':
      return typeof payload.featureId === 'string' && typeof payload.operationId === 'string'
        ? { type: 'meta.usage.updated', featureId: payload.featureId, operationId: payload.operationId }
        : null;
    case 'usage.recorded':
      return { type: 'usage.recorded', usage: payload as unknown as StoredUsage };
    case 'repository.context.updated':
      return {
        type: 'repository.context.updated',
        context: payload as unknown as RepositoryContext,
      };
    case 'pr.review.updated':
      return {
        type: 'pr.review.updated',
        review: payload as unknown as PrReview,
      };
    case 'context.status':
      return {
        type: 'context.status',
        status: payload as unknown as ContextStatus,
      };
    case 'automation.updated':
      return {
        type: 'automation.updated',
        automation: payload as unknown as Automation,
      };
    case 'automation.removed':
      return typeof payload.id === 'string'
        ? { type: 'automation.removed', id: payload.id }
        : null;
    case 'subagent.updated':
      return {
        type: 'subagent.updated',
        subagent: payload as unknown as Subagent,
      };
    case 'review.board.activity':
      return {
        type: 'review.board.activity',
        activity: payload as unknown as ReviewBoardActivity,
      };
    default:
      return null;
  }
}

/** Applies a stream event to the live state, returning a new immutable state. */
export function applyStreamEvent(
  state: LiveState,
  event: StreamEvent,
): LiveState {
  const next = reduceStreamEvent(state, event);
  return next === state ? state : {
    ...next,
    revision: liveSignal(state) + (STATS_EVENTS.has(event.type) ? 1 : 0),
    sessionRevision: (state.sessionRevision ?? 0) + (SESSION_EVENTS.has(event.type) ? 1 : 0),
    sessionRevisionByFeature: featureSessionRevisions(state, event),
    sessionResync: (state.sessionResync ?? 0) + (SESSION_EVENTS.has(event.type) && !SESSION_LIFECYCLE.has(event.type) ? 1 : 0),
  };
}

const SESSION_LIFECYCLE = new Set(['session.started', 'session.ended', 'session.updated']);

/** Bumps the feature a session belongs to, and the one it left when it moved. */
function featureSessionRevisions(state: LiveState, event: StreamEvent): Record<string, number> {
  const revisions = state.sessionRevisionByFeature ?? {};
  if (event.type !== 'session.started' && event.type !== 'session.ended' && event.type !== 'session.updated') return revisions;
  const next = { ...revisions };
  for (const featureId of new Set([event.session.featureId, state.sessions[event.session.id]?.featureId])) {
    if (typeof featureId === 'string') next[featureId] = (next[featureId] ?? 0) + 1;
  }
  return next;
}

/** Changes whenever the given feature's session list may have changed. */
export function featureSessionRevision(state: LiveState, featureId: string): string {
  return `${state.sessionResync ?? 0}:${state.sessionRevisionByFeature?.[featureId] ?? 0}`;
}

function reduceStreamEvent(state: LiveState, event: StreamEvent): LiveState {
  switch (event.type) {
    case 'meta.usage.updated':
      return {
        ...state,
        metaUsageByFeature: {
          ...state.metaUsageByFeature,
          [event.featureId]: (state.metaUsageByFeature?.[event.featureId] ?? 0) + 1,
        },
      };
    case 'stream.interrupted':
      return { ...state, streamInterrupted: true, usageHistoryTruncated: true, streamEpoch: (state.streamEpoch ?? 0) + 1 };
    case 'stream.reconnected': {
      // Reconnection is not replay: events sent during the gap are gone, so the
      // derived live caches are stale in ways no incremental update can repair.
      // Leaving the degraded flag set forever was equally wrong — it froze live
      // session updates and reported usage as incomplete until a full page
      // reload. Discard the stale overlay instead; the revision bump below
      // drives every consumer to refetch authoritative persisted state, which
      // puts the view exactly where a fresh load starts. Only then is clearing
      // the degraded flags honest.
      if (state.streamInterrupted !== true) return state;
      return { ...initialLiveState, streamEpoch: (state.streamEpoch ?? 0) + 1 };
    }
    case 'stream.truncated':
      return { ...state, liveCacheTruncated: true, usageHistoryTruncated: true, streamEpoch: (state.streamEpoch ?? 0) + 1 };
    case 'session.started':
    case 'session.ended':
    case 'session.updated':
      return retain(state, 'sessions', event.session.id, event.session);
    case 'session.file': {
      const previous = state.fileChangesBySession[event.sessionId] ?? 0;
      return retain(state, 'fileChangesBySession', event.sessionId, previous + 1);
    }
    case 'session.notice':
      // A transient IDE notice (e.g. a self-recovery failure). It drives the
      // status bar directly in the stream hook and holds no live state, so the
      // reduced snapshot is unchanged.
      return state;
    case 'usage.recorded': {
      const key = usageKey(event.usage.sessionId, event.usage.turnIndex);
      return retain(state, 'usageByKey', key, event.usage);
    }
    case 'repository.context.updated':
      return retain(state, 'repositoryContexts', event.context.repositoryId, event.context);
    case 'pr.review.updated':
      return retain(state, 'prReviews', event.review.featureId, event.review);
    case 'context.status':
      return retain(state, 'contextStatus', contextStatusKey(event.status.scope, event.status.scopeId), event.status.phase);
    case 'automation.updated':
      return retain(state, 'automations', event.automation.id, event.automation);
    case 'automation.removed':
      return retain(state, 'automations', event.id, undefined);
    case 'subagent.updated':
      return retain(state, 'subagents', event.subagent.id, event.subagent);
    case 'review.board.activity': {
      const { featureId, perspectiveId, sessionId, line } = event.activity;
      const key = reviewBoardActivityKey(featureId, perspectiveId);
      const previous = state.reviewBoardActivity[key];
      // A new metasession id means a fresh run/attempt — reset the buffer so
      // stale lines from a prior run never bleed into the new one.
      const lines =
        previous && previous.sessionId === sessionId
          ? [...previous.lines, line].slice(-MAX_ACTIVITY_LINES)
          : [line];
      return retain(state, 'reviewBoardActivity', key, { sessionId, lines });
    }
  }
}

/** The live activity lines captured for one perspective, oldest first. */
export function reviewBoardActivityLines(
  state: Pick<LiveState, 'reviewBoardActivity'>,
  featureId: string,
  perspectiveId: string,
): string[] {
  return (
    state.reviewBoardActivity[
      reviewBoardActivityKey(featureId, perspectiveId)
    ]?.lines ?? []
  );
}

export interface SessionLiveTotals {
  complete?: false;
  credits: number | null;
  cost: number | null;
  inputTokens: number;
  outputTokens: number;
  nanoAiu: number | null;
  turns: number;
}

/** Aggregates the live usage captured so far for a single session. */
export function sessionLiveTotals(
  state: Pick<LiveState, 'usageByKey' | 'usageHistoryTruncated'>,
  sessionId: string,
): SessionLiveTotals {
  const totals: SessionLiveTotals = {
    credits: 0,
    cost: 0,
    inputTokens: 0,
    outputTokens: 0,
    nanoAiu: 0,
    turns: 0,
  };
  for (const usage of Object.values(state.usageByKey)) {
    if (usage.sessionId === sessionId) {
      totals.credits = totals.credits === null || usage.credits === null ? null : totals.credits + usage.credits;
      totals.cost = totals.cost === null || usage.cost === null ? null : totals.cost + usage.cost;
      totals.inputTokens += usage.inputTokens;
      totals.outputTokens += usage.outputTokens;
      totals.nanoAiu = totals.nanoAiu === null || usage.nanoAiu === null ? null : totals.nanoAiu + usage.nanoAiu;
      if (usage.operation !== 'session-charge-estimate') totals.turns += 1;
    }
  }
  return state.usageHistoryTruncated ? { ...totals, complete: false } : totals;
}

/** The usage metrics rendered for a single session row. */
export interface SessionMetrics {
  nanoAiu: number | null;
  inputTokens: number;
  outputTokens: number;
  /** `false` marks the backend's placeholder for a session with no usage rows yet. */
  usageRecorded?: boolean;
}

/**
 * Selects the metrics to display for a session row. The persisted rollup is the
 * authoritative source of truth — every usage event is persisted and emitted on
 * the backend together, so the rollup is complete across reloads whereas the
 * live SSE feed only carries events observed since the UI connected. Preferring
 * persisted keeps the per-session AIC in lockstep with the persisted-based
 * status bar. Live totals are used when no persisted row exists, or when the
 * persisted row is only the "no usage recorded yet" placeholder (a measured
 * zero is a real row and is kept) and live events have since arrived. If the
 * live cache is incomplete the placeholder cannot be trusted, so it is unknown.
 */
export function resolveSessionMetrics(
  persisted: SessionMetrics | undefined,
  liveTotals: SessionMetrics & { complete?: false; turns?: number },
): SessionMetrics | null {
  if (persisted === undefined && liveTotals.complete === false) return null;
  if (persisted?.usageRecorded === false) {
    if (liveTotals.complete === false) return null;
    const observed = (liveTotals.turns ?? 0) > 0 || liveTotals.nanoAiu !== 0 ||
      liveTotals.inputTokens > 0 || liveTotals.outputTokens > 0;
    if (!observed) {
      return { nanoAiu: persisted.nanoAiu, inputTokens: persisted.inputTokens, outputTokens: persisted.outputTokens };
    }
    return { nanoAiu: liveTotals.nanoAiu, inputTokens: liveTotals.inputTokens, outputTokens: liveTotals.outputTokens };
  }
  const source = persisted ?? liveTotals;
  return {
    nanoAiu: source.nanoAiu,
    inputTokens: source.inputTokens,
    outputTokens: source.outputTokens,
  };
}
/** Aggregates all live usage across every tracked session (status-bar total). */
export function workspaceLiveTotals(state: LiveState): SessionLiveTotals {
  const totals: SessionLiveTotals = {
    credits: 0,
    cost: 0,
    inputTokens: 0,
    outputTokens: 0,
    nanoAiu: 0,
    turns: 0,
  };
  for (const usage of Object.values(state.usageByKey)) {
    totals.credits = totals.credits === null || usage.credits === null ? null : totals.credits + usage.credits;
    totals.cost = totals.cost === null || usage.cost === null ? null : totals.cost + usage.cost;
    totals.inputTokens += usage.inputTokens;
    totals.outputTokens += usage.outputTokens;
    totals.nanoAiu = totals.nanoAiu === null || usage.nanoAiu === null ? null : totals.nanoAiu + usage.nanoAiu;
    if (usage.operation !== 'session-charge-estimate') totals.turns += 1;
  }
  return state.usageHistoryTruncated ? { ...totals, complete: false } : totals;
}

/**
 * Changes on corrections, reconnection and eviction as well as new events so
 * persisted totals refresh even when the bounded cache's entry count is unchanged.
 */
export function liveSignal(state: LiveState): number {
  return (
    state.revision ?? (Object.keys(state.sessions).length + Object.keys(state.usageByKey).length)
  );
}

/**
 * Merge a persisted session with any live status/model updates streamed since it
 * was loaded. Returns the original object unchanged when there is no live entry,
 * so callers can rely on referential stability for untouched rows.
 */
export function mergeLive(session: Session, live: Pick<LiveState, 'sessions' | 'streamInterrupted'>): Session {
  const liveSession = live.sessions[session.id];
  // Lifecycle snapshots can predate a user's persisted rename.
  return liveSession && !live.streamInterrupted ? { ...session, ...liveSession, name: session.name } : session;
}
