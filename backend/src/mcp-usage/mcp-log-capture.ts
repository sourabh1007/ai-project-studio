import type { Logger } from '../kernel/logger.js';
import type { McpObservedCall, McpObservedCompletion, McpObservedUsageRepo } from './mcp-usage-contract.js';

export interface McpLogSource {
  key: string;
  provider: string;
  sessionId: string;
}

export interface McpLogOwnership {
  featureId: string;
  sessionId: string;
  scope: 'feature' | 'internal';
}

export interface McpLogOwners {
  /** Sources with a live owner (running session or open warm operation), paged by key. */
  listActive(after: string, limit: number): McpLogSource[];
  /** Sources without a live owner whose checkpoint is not complete, paged by key. */
  listPending(after: string, limit: number): McpLogSource[];
  /** Rechecked after IO; removed or ambiguously shared sessions have no owner. */
  resolve(source: McpLogSource, timestamp: string): McpLogOwnership | null;
}

/** Identity of the log file a cursor points into; a change resets or re-opens the source. */
export interface McpLogFile {
  size: number;
  mtimeMs: number;
  fileId: string;
}

export interface McpLogCursor {
  offset: number;
  skipping: boolean;
  /** File identity the offset belongs to; a different file restarts at offset 0. */
  fileId: string | null;
}

export interface McpLogPage {
  lines: string[];
  cursor: McpLogCursor;
  oversized: boolean;
  /** The file read, or null when the log does not exist. */
  file: McpLogFile | null;
}

export interface McpLogReader {
  read(sessionId: string, cursor: McpLogCursor, maxBytes: number): Promise<McpLogPage>;
  stat(sessionId: string): Promise<McpLogFile | null>;
}

/** Durable per-source progress, so restarts resume instead of re-parsing history. */
export interface McpLogCheckpoint {
  cursor: McpLogCursor;
  file: McpLogFile | null;
  /** The owner ended and the cursor reached the end of an unchanged file. */
  complete: boolean;
  /** The once-per-source "partial capture" warning was already emitted. */
  partialReported: boolean;
}

export interface McpLogCheckpoints {
  get(key: string): McpLogCheckpoint | null;
  save(source: McpLogSource, checkpoint: McpLogCheckpoint): void;
  /** Completed sources, paged by key, for infrequent change detection. */
  listComplete(after: string, limit: number): McpLogSource[];
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512
    && !/[\u0000-\u001f\u007f]/.test(value);
}

/** Only explicit public CLI MCP identity fields qualify; tool-name prefixes do not. */
export function mcpCallFromEvent(value: unknown): Pick<McpObservedCall, 'server' | 'tool' | 'callId' | 'origin' | 'recordedAt'> | null {
  const event = object(value);
  if (event?.type !== 'tool.execution_start') return null;
  const data = object(event.data);
  if (!data || !identifier(data.toolCallId)) return null;
  const server = data.mcpConfigServerName ?? data.mcpServerName;
  if (!identifier(server) || typeof event.timestamp !== 'string'
    || !Number.isFinite(Date.parse(event.timestamp))) return null;
  const source = data.mcpConfigSource;
  // The tool name is a public identifier (e.g. `repo_pull_request`); arguments
  // and results are never read. Absent/invalid names degrade to '' so the call
  // still counts toward the server total without a per-tool attribution.
  const tool = identifier(data.toolName) ? data.toolName : '';
  return {
    server, tool, callId: data.toolCallId, recordedAt: new Date(event.timestamp).toISOString(),
    origin: source === 'builtin' ? 'built-in'
      : source === 'user' || source === 'workspace' || source === 'plugin' ? 'configured' : 'unknown',
  };
}

/**
 * The payload-free identity of a `tool.execution_complete` event: just the call
 * id, finish time and explicitly reported outcome. Completion events carry no server/tool identity, so
 * they only time a call already seen as a start. Arguments/results are ignored.
 */
export function mcpCompletionFromEvent(value: unknown): Pick<McpObservedCompletion, 'callId' | 'completedAt' | 'outcome'> | null {
  const event = object(value);
  if (event?.type !== 'tool.execution_complete') return null;
  const data = object(event.data);
  if (!data || !identifier(data.toolCallId) || typeof event.timestamp !== 'string'
    || !Number.isFinite(Date.parse(event.timestamp))) return null;
  return {
    callId: data.toolCallId, completedAt: new Date(event.timestamp).toISOString(),
    outcome: data.success === true ? 'succeeded' : data.success === false ? 'failed' : 'unknown',
  };
}

export interface McpLogCaptureDeps {
  owners: McpLogOwners;
  reader: McpLogReader;
  checkpoints: McpLogCheckpoints;
  usage: McpObservedUsageRepo;
  logger: Pick<Logger, 'warn' | 'debug'>;
  now(): number;
  /** Lets other event-loop work run between sources; defaults to `setImmediate`. */
  yieldToEventLoop?: () => Promise<void>;
  sourcesPerTick: number;
  bytesPerSource: number;
  completedSweepIntervalMs: number;
  completedSweepPerTick: number;
  /** Generic telemetry observers share the bounded provider log read. */
  observeEvent?: (event: unknown, source: McpLogSource) => void;
}

const PARTIAL = 'MCP usage log capture is partial';

function sameFile(left: McpLogFile | null, right: McpLogFile | null): boolean {
  return left === right || (left !== null && right !== null && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.fileId === right.fileId);
}

function sameCheckpoint(left: McpLogCheckpoint, right: McpLogCheckpoint): boolean {
  return left.cursor.offset === right.cursor.offset && left.cursor.skipping === right.cursor.skipping
    && left.cursor.fileId === right.cursor.fileId && sameFile(left.file, right.file)
    && left.complete === right.complete && left.partialReported === right.partialReported;
}

/**
 * Bounded, resumable log reconciliation. Every tick reads live sources; ended
 * sources are drained once and marked complete, then only `stat`-checked on an
 * infrequent sweep. Checkpoints are durable, so a restart resumes instead of
 * re-parsing history; replays stay idempotent because the sink owns call identities.
 */
export function createMcpLogCapture(deps: McpLogCaptureDeps) {
  const yieldToEventLoop = deps.yieldToEventLoop ?? (() => new Promise<void>((resolve) => { setImmediate(resolve); }));
  let afterActive = '';
  let afterPending = '';
  let afterComplete = '';
  // The pending backlog is scanned at startup, while it has more pages, when a
  // live source ends, and at each completed-source sweep; otherwise ticks only
  // touch live sources.
  let pendingDue = true;
  let sweeping = false;
  let sweepAt = deps.now() + deps.completedSweepIntervalMs;
  let seenActive = new Set<string>();
  let running = false;
  let stopped = false;

  async function capture(source: McpLogSource, active: boolean): Promise<void> {
    const saved = deps.checkpoints.get(source.key);
    const cursor = saved?.cursor ?? { offset: 0, skipping: false, fileId: null };
    const page = await deps.reader.read(source.sessionId, cursor, deps.bytesPerSource);
    if (stopped) return;
    let malformed = 0;
    let unattributed = 0;
    for (const line of page.lines) {
      let event: unknown;
      try { event = JSON.parse(line); } catch { malformed += 1; continue; }
      deps.observeEvent?.(event, source);
      const call = mcpCallFromEvent(event);
      if (call) {
        const owner = deps.owners.resolve(source, call.recordedAt);
        if (!owner) { unattributed += 1; continue; }
        deps.usage.recordObserved({
          ...call, ...owner, provider: source.provider,
          callId: JSON.stringify([source.sessionId, call.callId]),
        });
        continue;
      }
      const completion = mcpCompletionFromEvent(event);
      if (completion) {
        deps.usage.recordCompletion({
          provider: source.provider,
          callId: JSON.stringify([source.sessionId, completion.callId]),
          completedAt: completion.completedAt,
          outcome: completion.outcome,
        });
      }
    }
    let partialReported = saved?.partialReported ?? false;
    if (page.oversized || malformed || unattributed) {
      // The signal is "this source drops some records"; it is persisted so it
      // is reported once per source ever, not after every restart.
      const detail = { source: source.key, oversized: page.oversized, malformed, unattributed };
      if (partialReported) deps.logger.debug(PARTIAL, detail);
      else deps.logger.warn(PARTIAL, detail);
      partialReported = true;
    }
    const atEnd = page.file !== null && !page.cursor.skipping && page.cursor.offset >= page.file.size;
    // No progress (absent log or an unterminated final record) also settles an ended source.
    const stalled = !page.oversized && page.cursor.offset === cursor.offset
      && page.cursor.fileId === cursor.fileId;
    const next: McpLogCheckpoint = {
      cursor: page.cursor, file: page.file, complete: !active && (atEnd || stalled), partialReported,
    };
    if (!saved || !sameCheckpoint(saved, next)) deps.checkpoints.save(source, next);
  }

  async function each(sources: McpLogSource[], active: boolean): Promise<void> {
    for (const source of sources) {
      if (stopped) return;
      try {
        await capture(source, active);
      } catch {
        // Do not log the event, arguments, result, or filesystem error text.
        deps.logger.warn('MCP usage log unavailable; capture will retry', { source: source.key });
      }
      await yieldToEventLoop();
    }
  }

  async function sweep(): Promise<void> {
    if (!sweeping) {
      if (deps.now() < sweepAt) return;
      sweeping = true;
      pendingDue = true;
    }
    const sources = deps.checkpoints.listComplete(afterComplete, deps.completedSweepPerTick);
    for (const source of sources) {
      if (stopped) return;
      try {
        const file = await deps.reader.stat(source.sessionId);
        const saved = deps.checkpoints.get(source.key);
        if (saved?.complete && !sameFile(saved.file, file)) {
          deps.checkpoints.save(source, { ...saved, complete: false });
          pendingDue = true;
        }
      } catch {
        deps.logger.warn('MCP usage log unavailable; capture will retry', { source: source.key });
      }
    }
    if (sources.length === deps.completedSweepPerTick) {
      afterComplete = sources[sources.length - 1].key;
      return;
    }
    afterComplete = '';
    sweeping = false;
    sweepAt = deps.now() + deps.completedSweepIntervalMs;
  }

  return {
    async tick(): Promise<void> {
      if (running || stopped) return;
      running = true;
      try {
        const from = afterActive;
        const active = deps.owners.listActive(from, deps.sourcesPerTick);
        afterActive = active.length === deps.sourcesPerTick ? active[active.length - 1].key : '';
        if (from === '' && active.length < deps.sourcesPerTick) {
          // A full view of live sources: any that disappeared ended and need a final drain.
          const current = new Set(active.map((source) => source.key));
          if ([...seenActive].some((key) => !current.has(key))) pendingDue = true;
          seenActive = current;
        } else {
          for (const source of active) seenActive.add(source.key);
        }
        await each(active, true);
        if (!stopped && pendingDue) {
          const pending = deps.owners.listPending(afterPending, deps.sourcesPerTick);
          pendingDue = pending.length === deps.sourcesPerTick;
          afterPending = pendingDue ? pending[pending.length - 1].key : '';
          await each(pending, false);
        }
        if (!stopped) await sweep();
      } catch {
        deps.logger.warn('MCP usage source enumeration failed; capture will retry');
      } finally {
        running = false;
      }
    },
    stop(): void { stopped = true; },
  };
}