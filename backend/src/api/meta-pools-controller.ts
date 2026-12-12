import { ValidationError } from '../kernel/error-types.js';
import type { MetaPoolsStatus } from '../meta/pooled-meta-runner.js';
import type { Route } from './http-contract.js';
import type { MetaUsageSummary } from '../meta/meta-usage-by-service.js';

export interface MetaPoolsControllerDeps {
  /** Live warm-pool status snapshot (enabled + capacity). */
  status: () => MetaPoolsStatus;
  /**
   * Live-resizes the shared warm pool to `size` sessions, applying the change
   * immediately (no restart), and returns the refreshed status. Throws when
   * warm pools are disabled.
   */
  resize: (size: number) => MetaPoolsStatus;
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
  /** Pins (or un-pins with `auto`) the credential metasessions sign in with, then re-verifies. */
  setCredentialSource: (source: MetaCredentialSourceSetting) => MetaPoolsStatus;
  /** Metasession usage grouped by IDE service over the last `hours`. */
  usage: (hours: number) => MetaUsageSummary;
}

export type MetaCredentialSourceSetting = 'auto' | 'ide-token' | 'provider-default';
const SOURCES: readonly MetaCredentialSourceSetting[] = ['auto', 'ide-token', 'provider-default'];
const MAX_USAGE_HOURS = 24 * 30;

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

function assertResize(body: unknown): { size: number } {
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
  return { size: record.size };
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
      handler: () => respond(deps.status()),
    },
    {
      method: 'post',
      path: '/meta/pools/resize',
      handler: (req) => {
        const { size } = assertResize(req.body);
        return respond(deps.resize(size));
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
