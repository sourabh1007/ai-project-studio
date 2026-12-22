import { ValidationError } from '../kernel/error-types.js';
import type { MetaPoolsStatus } from '../meta/pooled-meta-runner.js';
import type { Route } from './http-contract.js';
import type { MetaUsageSummary } from '../meta/meta-usage-by-service.js';

/** The pool status without per-session turn history or capacity samples. */
export function summarize(status: MetaPoolsStatus): MetaPoolsStatus {
  const { history: _history, ...rest } = status;
  const strip = <T extends { sessions: Array<{ history: unknown[] }> }>(pool: T): T =>
    ({ ...pool, sessions: pool.sessions.map((session) => ({ ...session, history: [] })) });
  return {
    ...rest,
    ...(rest.pool ? { pool: strip(rest.pool) } : {}),
    ...(rest.reserved ? { reserved: strip(rest.reserved) } : {}),
  };
}

export interface MetaPoolsControllerDeps {
  /** Live warm-pool status snapshot (enabled + capacity). */
  status: () => MetaPoolsStatus;
  /**
   * Live-resizes the shared warm pool to `size` sessions, applying the change
   * immediately (no restart), and returns the refreshed status. Throws when
   * warm pools are disabled.
   */
  resize: (size: number, limits?: MetaPoolLimits) => MetaPoolsStatus;
  /**
   * Live shared headless process budget. Stamped onto *every* response here
   * rather than by each caller: the mutation previously returned a status
   * without it, so the settings page lost the capacity readout after a resize
   * even though both routes are declared to return the same refreshed status.
   * Optional so a deployment without an admission gate still serves.
   */
  processAdmission?: () => MetaPoolsStatus['processAdmission'];
  /** Starts recovery now (verify, refresh credentials, try each source); returns at once. */
  recover: () => MetaPoolsStatus;
  /** Replaces every session and clears backoff (starts the pool if it never started). */
  restart: () => MetaPoolsStatus;
  /** Replaces one session (after its turn when busy). Throws NotFoundError for an unknown id. */
  recycleSession: (sessionId: string) => MetaPoolsStatus;
  /** Cancels one session's running turn and replaces it. Throws NotFoundError for an unknown id. */
  stopSession: (sessionId: string) => MetaPoolsStatus;
  /**
   * Runs one prompt on that exact metasession (the session console) and
   * resolves with its reply. Rejects with a conflict when it is not idle.
   */
  promptSession?: (sessionId: string, prompt: string) => Promise<{ text: string }>;
  /** Pins (or un-pins with `auto`) the credential metasessions sign in with, then re-verifies. */
  setCredentialSource: (source: MetaCredentialSourceSetting) => MetaPoolsStatus;
  /** Metasession usage grouped by IDE service over the last `hours`. */
  usage: (hours: number) => MetaUsageSummary;
}

/** Optional pool limits applied with a resize: the IDE reserve and the per-session memory estimate. */
export interface MetaPoolLimits {
  reservedSize?: number;
  sessionMemoryMb?: number;
}

export type MetaCredentialSourceSetting = 'auto' | 'ide-token' | 'provider-default';
const SOURCES: readonly MetaCredentialSourceSetting[] = ['auto', 'ide-token', 'provider-default'];
const MAX_USAGE_HOURS = 24 * 30;
const MAX_CONSOLE_PROMPT_CHARS = 20_000;

function assertPrompt(body: unknown): string {
  const prompt = (body as { prompt?: unknown } | null)?.prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0 || prompt.length > MAX_CONSOLE_PROMPT_CHARS) {
    throw new ValidationError(`prompt must be non-empty text of at most ${MAX_CONSOLE_PROMPT_CHARS} characters`);
  }
  return prompt;
}

function assertSource(body: unknown): MetaCredentialSourceSetting {
  const source = (body as { source?: unknown } | null)?.source;
  if (typeof source !== 'string' || !SOURCES.includes(source as MetaCredentialSourceSetting)) {
    throw new ValidationError(`source must be one of ${SOURCES.join(', ')}`);
  }
  return source as MetaCredentialSourceSetting;
}

function usageHours(value: string | undefined): number {
  if (value === undefined) return 24;
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_USAGE_HOURS) {
    throw new ValidationError(`hours must be a whole number from 1 to ${MAX_USAGE_HOURS}`);
  }
  return hours;
}

function optionalInteger(record: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${key} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function assertResize(body: unknown): { size: number; limits: MetaPoolLimits } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ValidationError('body must be an object');
  }
  const record = body as Record<string, unknown>;
  if (
    typeof record.size !== 'number' ||
    !Number.isInteger(record.size) ||
    record.size < 0
  ) {
    throw new ValidationError('size must be a whole number of 0 or more');
  }
  const reservedSize = optionalInteger(record, 'reservedSize', 0, 4);
  const sessionMemoryMb = optionalInteger(record, 'sessionMemoryMb', 64, 8192);
  return {
    size: record.size,
    limits: {
      ...(reservedSize === undefined ? {} : { reservedSize }),
      ...(sessionMemoryMb === undefined ? {} : { sessionMemoryMb }),
    },
  };
}

/**
 * Routes exposing the shared warm metasession pool so the Settings page can
 * show how much warm AI capacity is ready and live-resize it without a
 * restart. `GET` reflects live pool state; `POST /meta/pools/resize` grows or
 * shrinks the pool immediately, so the change animates in.
 */
export function createMetaPoolsRoutes(deps: MetaPoolsControllerDeps): Route[] {
  // One place decides what a pool status response looks like, so a route can
  // never again answer with a partially-populated status.
  const respond = (status: MetaPoolsStatus) => {
    const admission = deps.processAdmission?.();
    return {
      status: 200,
      body: admission ? { ...status, processAdmission: admission } : status,
    };
  };
  return [
    {
      method: 'get',
      path: '/meta/pools',
      // `?view=summary` drops per-session turn history (~50 KB per session) for
      // frequent pollers such as the Review Board fan-out and the status bar.
      handler: (req) => respond(req.query?.view === 'summary' ? summarize(deps.status()) : deps.status()),
    },
    {
      method: 'post',
      path: '/meta/pools/resize',
      handler: (req) => {
        const { size, limits } = assertResize(req.body);
        return respond(deps.resize(size, limits));
      },
    },
    { method: 'post', path: '/meta/pools/recover', handler: () => respond(deps.recover()) },
    { method: 'post', path: '/meta/pools/restart', handler: () => respond(deps.restart()) },
    {
      method: 'post',
      path: '/meta/pools/sessions/:id/recycle',
      handler: (req) => respond(deps.recycleSession(req.params.id)),
    },
    {
      method: 'post',
      path: '/meta/pools/sessions/:id/stop',
      handler: (req) => respond(deps.stopSession(req.params.id)),
    },
    ...(deps.promptSession ? [{
      method: 'post' as const,
      path: '/meta/pools/sessions/:id/prompt',
      handler: async (req: Parameters<Route['handler']>[0]) =>
        ({ status: 200, body: await deps.promptSession!(req.params.id, assertPrompt(req.body)) }),
    }] : []),
    {
      method: 'put',
      path: '/meta/pools/credential-source',
      handler: (req) => respond(deps.setCredentialSource(assertSource(req.body))),
    },
    {
      method: 'get',
      path: '/meta/pools/usage',
      handler: (req) => ({ status: 200, body: deps.usage(usageHours(req.query.hours)) }),
    },
  ];
}
