import { join } from 'node:path';
import type { UsageEvent } from '../../usage/usage-contract.js';
import type { UsageCaptureRead } from '../../usage/usage-capture-contract.js';
import type { CliUsageContext } from './cli-usage-store.js';

/** Transcripts above this size are skipped; the CLI store remains the source. */
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const NANO_AIU_PER_AIC = 1_000_000_000;
const CURSOR_PREFIX = 'events:';

interface TranscriptUsage {
  id: string;
  timestamp: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  nanoAiu: number | null;
}

interface CliEventUsageSourceDeps {
  /** The CLI's `session-state` directory (one folder per provider session id). */
  sessionStateDir: string;
  size(path: string): Promise<number | null>;
  readFile(path: string): Promise<string>;
  now(): number;
  /** How long a loaded transcript is served before it is re-read in the background. */
  refreshMs?: number;
  maxEntries?: number;
}

interface CacheEntry { loadedAt: number; rows: TranscriptUsage[] | null; loading: boolean }

/** True when a capture cursor was issued by this source. */
export function isTranscriptUsageCursor(cursor: string | null): boolean {
  return cursor !== null && cursor.startsWith(CURSOR_PREFIX);
}

/**
 * Reads per-request usage from the Copilot/Agency CLI session transcript
 * (`session-state/<id>/events.jsonl` `session.usage_record` events). Long-lived
 * warm ACP processes often never flush these requests to `session-store.db`,
 * while the transcript records every one as it happens. Capture runs
 * synchronously, so transcripts are loaded asynchronously into a small cache:
 * a read that misses starts a load and reports `retrying` until it lands.
 * Sub-agent requests are excluded to match the store and the CLI's own meter.
 */
export function createCliEventUsageSource(deps: CliEventUsageSourceDeps) {
  const sourceId = `transcript:${deps.sessionStateDir}`;
  const refreshMs = deps.refreshMs ?? 30_000;
  const maxEntries = deps.maxEntries ?? 64;
  const cache = new Map<string, CacheEntry>();

  async function load(sessionId: string): Promise<TranscriptUsage[] | null> {
    const path = join(deps.sessionStateDir, sessionId, 'events.jsonl');
    const bytes = await deps.size(path);
    if (bytes === null || bytes > MAX_TRANSCRIPT_BYTES) return null;
    const rows: TranscriptUsage[] = [];
    for (const line of (await deps.readFile(path)).split('\n')) {
      if (!line.includes('"session.usage_record"')) continue;
      const row = parseRecord(line);
      if (row) rows.push(row);
    }
    return rows;
  }

  function refresh(sessionId: string, entry: CacheEntry | undefined): void {
    if (entry?.loading) return;
    const next: CacheEntry = entry ?? { loadedAt: 0, rows: null, loading: true };
    next.loading = true;
    cache.delete(sessionId);
    cache.set(sessionId, next);
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
    void load(sessionId).catch(() => null).then((rows) => {
      next.rows = rows;
      next.loadedAt = deps.now();
      next.loading = false;
    });
  }

  return {
    sourceId,
    readUsagePage(sessionId: string, context: CliUsageContext, cursor: string | null, limit: number): UsageCaptureRead {
      const offset = cursor === null ? 0 : Number(cursor.slice(CURSOR_PREFIX.length));
      if (!/^[A-Za-z0-9-]+$/.test(sessionId) || !Number.isSafeInteger(offset) || offset < 0
        || (cursor !== null && !isTranscriptUsageCursor(cursor))) {
        return { status: 'unsupported', sourceId, reason: 'invalid-capture-cursor' };
      }
      const entry = cache.get(sessionId);
      if (!entry || deps.now() - entry.loadedAt >= refreshMs) refresh(sessionId, entry);
      if (!entry || entry.loadedAt === 0) return { status: 'retrying', sourceId, reason: 'source-not-ready' };
      if (entry.rows === null) return { status: 'retrying', sourceId, reason: 'source-missing' };
      const page = entry.rows.slice(offset, offset + limit);
      const end = offset + page.length;
      return {
        status: 'ready', sourceId, final: false,
        nextCursor: end < entry.rows.length ? `${CURSOR_PREFIX}${end}` : null,
        highWaterCursor: `${CURSOR_PREFIX}${end}`,
        rows: page.map((row, index) => ({
          sourceKey: JSON.stringify([row.id, row.timestamp]),
          event: toUsageEvent(sessionId, offset + index, row, context),
        })),
      };
    },
  };
}

type UsagePageReader = (sessionId: string, context: CliUsageContext, cursor: string | null, limit: number) => UsageCaptureRead;

/**
 * Prefers the transcript (complete for warm sessions) and falls back to the
 * store while the transcript is loading, missing or empty. A scan stays on the
 * source that issued its cursor so pages never mix sources.
 */
export function preferTranscriptUsage(transcript: UsagePageReader, store: UsagePageReader): UsagePageReader {
  return (sessionId, context, cursor, limit) => {
    if (isTranscriptUsageCursor(cursor)) return transcript(sessionId, context, cursor, limit);
    if (cursor === null) {
      const result = transcript(sessionId, context, cursor, limit);
      if (result.status === 'ready' && result.rows.length > 0) return result;
    }
    return store(sessionId, context, cursor, limit);
  };
}

function parseRecord(line: string): TranscriptUsage | null {
  let event: { type?: unknown; id?: unknown; timestamp?: unknown; data?: { usage?: Record<string, unknown> } };
  try { event = JSON.parse(line); } catch { return null; }
  const usage = event.data?.usage;
  if (event.type !== 'session.usage_record' || !usage || usage.initiator === 'sub-agent'
    || typeof event.id !== 'string' || typeof event.timestamp !== 'string') return null;
  const total = (usage.copilotUsage as { totalNanoAiu?: unknown } | undefined)?.totalNanoAiu;
  return {
    id: event.id,
    timestamp: event.timestamp,
    model: typeof usage.model === 'string' ? usage.model : null,
    inputTokens: count(usage.inputTokens),
    outputTokens: count(usage.outputTokens),
    reasoningTokens: count(usage.reasoningTokens),
    nanoAiu: typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : null,
  };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function toUsageEvent(sessionId: string, turnIndex: number, row: TranscriptUsage, context: CliUsageContext): UsageEvent {
  return {
    sessionId,
    featureId: context.featureId,
    turnIndex,
    provider: context.provider,
    requestedModel: context.requestedModel,
    resolvedModel: row.model ?? context.requestedModel,
    operation: 'chat',
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    reasoningOutputTokens: row.reasoningTokens,
    cost: row.nanoAiu === null ? null : row.nanoAiu / NANO_AIU_PER_AIC,
    nanoAiu: row.nanoAiu,
    serviceRequestId: null,
    startedAt: row.timestamp,
    endedAt: row.timestamp,
  };
}
