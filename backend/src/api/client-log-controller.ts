import type { Route } from './http-contract.js';
import type { Logger } from '../kernel/logger.js';
import { ValidationError } from '../kernel/error-types.js';

export interface ClientLogControllerDeps {
  logger: Pick<Logger, 'error' | 'warn'>;
  now: () => number;
  /** Entries accepted per minute across all windows; the rest are counted and dropped. */
  perMinute?: number;
}

const MAX_ENTRIES = 20;
const TEXT_LIMIT = 2_000;
const STACK_LIMIT = 8_000;
const SOURCES = new Set(['window', 'promise', 'render', 'api', 'activity']);

function text(value: unknown, limit: number): string | null {
  return typeof value === 'string' && value.trim() ? value.slice(0, limit) : null;
}

/**
 * Lets IDE windows record what went wrong on their side — uncaught errors,
 * failed renders, failing API calls, errors shown to the user — in the same log
 * as the backend, so one file tells the whole story. Bounded per request and
 * rate-limited so a looping failure cannot flood the log.
 */
export function createClientLogRoutes(deps: ClientLogControllerDeps): Route[] {
  const perMinute = deps.perMinute ?? 120;
  let windowStart = 0;
  let accepted = 0;
  let dropped = 0;
  return [{
    method: 'post',
    path: '/client-logs',
    handler: (req) => {
      const entries = (req.body as { entries?: unknown } | null)?.entries;
      if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) {
        throw new ValidationError(`Send between 0 and ${MAX_ENTRIES} log entries.`);
      }
      const now = deps.now();
      if (now - windowStart >= 60_000) {
        if (dropped > 0) deps.logger.warn('UI log entries dropped by the rate limit', { dropped });
        windowStart = now;
        accepted = 0;
        dropped = 0;
      }
      let logged = 0;
      for (const raw of entries) {
        const entry = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
        const message = text(entry.message, TEXT_LIMIT);
        if (!message) continue;
        if (accepted >= perMinute) {
          dropped += 1;
          continue;
        }
        accepted += 1;
        logged += 1;
        const source = typeof entry.source === 'string' && SOURCES.has(entry.source) ? entry.source : 'window';
        const data = {
          source,
          message,
          ...(text(entry.detail, TEXT_LIMIT) ? { detail: text(entry.detail, TEXT_LIMIT) } : {}),
          ...(text(entry.stack, STACK_LIMIT) ? { stack: text(entry.stack, STACK_LIMIT) } : {}),
          ...(text(entry.view, 200) ? { view: text(entry.view, 200) } : {}),
          ...(text(entry.at, 64) ? { at: text(entry.at, 64) } : {}),
        };
        if (entry.level === 'warn') deps.logger.warn('UI warning', data);
        else deps.logger.error('UI error', data);
      }
      return { status: 200, body: { logged } };
    },
  }];
}
