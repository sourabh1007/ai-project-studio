import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { UsageDetailPageQuery, UsageDetailReader } from '../usage-detail/usage-detail-service.js';
import { mapUsage, type UsageRow } from './usage-repo.js';

/**
 * Epoch milliseconds of an ISO start time, matching `Date.parse` for the ISO
 * timestamps providers record. Unparseable times sort last via the same
 * `Number.MAX_SAFE_INTEGER` sentinel the in-memory ordering used.
 */
const sortMs = (expr: string): string =>
  `COALESCE(CAST(ROUND((julianday(${expr}) - 2440587.5) * 86400000.0) AS INTEGER), ${Number.MAX_SAFE_INTEGER})`;

/**
 * SQLite-backed usage-detail pages. One statement per scope joins sessions to
 * usage_events (via idx_sessions_feature_id / idx_features_repo_id and the
 * usage_events session index), orders by (start ms, session id, turn index) and
 * applies the keyset cursor plus LIMIT in SQL, replacing the former per-feature
 * and per-session reads followed by an unbounded in-memory sort.
 */
export function createUsageDetailRepo(db: DatabaseSync): UsageDetailReader {
  const page = (membership: string): { first: StatementSync; next: StatementSync } => {
    const source = `SELECT * FROM (
      SELECT u.*, ${sortMs('u.started_at')} AS sort_ms
        FROM sessions s JOIN usage_events u ON u.session_id = s.id
       WHERE s.scope = 'feature' AND ${membership}
    )`;
    const order = 'ORDER BY sort_ms, session_id, turn_index LIMIT ?';
    return {
      first: db.prepare(`${source} ${order}`),
      next: db.prepare(
        `${source} WHERE (sort_ms, session_id, turn_index) > (${sortMs('?')}, ?, ?) ${order}`,
      ),
    };
  };
  const byFeature = page('s.feature_id = ?');
  const byRepo = page('s.feature_id IN (SELECT id FROM features WHERE repo_id = ?)');

  const run = (
    statements: { first: StatementSync; next: StatementSync },
    scopeId: string,
    { after, limit }: UsageDetailPageQuery,
  ) => {
    const rows = after === null
      ? statements.first.all(scopeId, limit)
      : statements.next.all(scopeId, after.startedAt, after.sessionId, after.turnIndex, limit);
    return (rows as unknown as UsageRow[]).map(mapUsage);
  };

  return {
    pageByFeature: (featureId, query) => run(byFeature, featureId, query),
    pageByRepo: (repoId, query) => run(byRepo, repoId, query),
  };
}
