import { ValidationError } from '../kernel/error-types.js';
import type { StoredUsage, UsageRepo } from '../usage/usage-repo-port.js';
import type { UsageDetailConfig } from './config.js';

/**
 * Keyset position of the last row a client has already read. Rows are ordered
 * by start time (unparseable times last), then session id, then turn index, so
 * the next page starts strictly after this tuple.
 */
export interface UsageDetailCursor {
  startedAt: string;
  sessionId: string;
  turnIndex: number;
}

export interface UsageDetailPageQuery {
  after: UsageDetailCursor | null;
  limit: number;
}

/**
 * Read port for bounded, ordered feature/repository usage pages. Membership
 * follows the session's current feature placement (feature-scope sessions only),
 * resolved in a single joined query rather than one read per feature/session.
 */
export interface UsageDetailReader {
  pageByFeature(featureId: string, query: UsageDetailPageQuery): StoredUsage[];
  pageByRepo(repoId: string, query: UsageDetailPageQuery): StoredUsage[];
}

export interface UsageDetailDeps {
  usage: Pick<UsageRepo, 'listBySession'>;
  reader: UsageDetailReader;
  config: UsageDetailConfig;
}

/** Raw paging parameters as received from the transport. */
export interface UsageDetailPageRequest {
  limit?: string;
  cursor?: string;
}

/**
 * Per-turn usage detail: the granular "how every credit and token was spent"
 * view that backs the UI drill-down. Rollups (feature-analytics) group usage;
 * this exposes each individual usage event (one per turn/request) at the
 * session, feature, and repository scopes. Feature and repository scopes are
 * paged: a page shorter than the requested limit is the last one, and the next
 * page's cursor is {@link usageDetailCursorOf} the last row.
 */
export interface UsageDetailService {
  forSession(sessionId: string): StoredUsage[];
  forFeature(featureId: string, page?: UsageDetailPageRequest): StoredUsage[];
  forRepo(repoId: string, page?: UsageDetailPageRequest): StoredUsage[];
}

/** Encodes the cursor that resumes paging after `row`. */
export function usageDetailCursorOf(row: Pick<StoredUsage, 'startedAt' | 'sessionId' | 'turnIndex'>): string {
  return JSON.stringify([row.startedAt, row.sessionId, row.turnIndex]);
}

function parseCursor(raw: string | undefined): UsageDetailCursor | null {
  if (raw === undefined || raw === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('Invalid usage cursor.');
  }
  if (
    !Array.isArray(parsed) || parsed.length !== 3
    || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string'
    || !Number.isInteger(parsed[2])
  ) {
    throw new ValidationError('Invalid usage cursor.');
  }
  return { startedAt: parsed[0], sessionId: parsed[1], turnIndex: parsed[2] as number };
}

function parseLimit(raw: string | undefined, config: UsageDetailConfig): number {
  if (raw === undefined || raw === '') return config.defaultPageSize;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new ValidationError('"limit" must be a positive integer.');
  }
  return Math.min(limit, config.maxPageSize);
}

export function createUsageDetailService(
  deps: UsageDetailDeps,
): UsageDetailService {
  const { usage, reader, config } = deps;
  const query = (page: UsageDetailPageRequest = {}): UsageDetailPageQuery => ({
    after: parseCursor(page.cursor),
    limit: parseLimit(page.limit, config),
  });

  return {
    forSession(sessionId) {
      return usage.listBySession(sessionId);
    },
    forFeature(featureId, page) {
      return reader.pageByFeature(featureId, query(page));
    },
    forRepo(repoId, page) {
      return reader.pageByRepo(repoId, query(page));
    },
  };
}