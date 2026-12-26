import type { DatabaseSync } from 'node:sqlite';
import type { McpLogOwners, McpLogOwnership, McpLogSource } from '../mcp-usage/mcp-log-capture.js';

const LIVE_SESSION = "status IN ('created', 'running')";
const OPEN_OPERATION = "state IN ('pending', 'running') AND finished_at IS NULL";

/**
 * Only app-owned CLI identities are scanned. Warm reused sessions are attributed
 * by non-overlapping operation time windows, never to the latest feature.
 */
export function createMcpLogOwners(db: DatabaseSync): McpLogOwners {
  // Indexed by sessions(status, provider) and meta_operations(state, operation_id):
  // per-tick cost follows live sources, not history.
  const active = db.prepare(`
    SELECT provider || ':' || sessionId AS key, provider, sessionId FROM (
      SELECT provider, id AS sessionId FROM sessions
      WHERE ${LIVE_SESSION} AND provider IN ('agency', 'copilot')
      UNION
      SELECT provider_id, provider_session_id FROM meta_operations
      WHERE ${OPEN_OPERATION} AND provider_id IN ('agency', 'copilot') AND transport = 'warm-acp'
        AND provider_session_id IS NOT NULL
    ) WHERE provider || ':' || sessionId > ? ORDER BY key LIMIT ?`);
  // Scans history, so capture runs it only while a backlog exists, after a live
  // source ends, and on the infrequent completed-source sweep.
  const pending = db.prepare(`
    SELECT source.key, source.provider, source.sessionId FROM (
      SELECT provider || ':' || sessionId AS key, provider, sessionId, MAX(live) AS live FROM (
        SELECT provider, id AS sessionId, ${LIVE_SESSION} AS live FROM sessions
        WHERE provider IN ('agency', 'copilot')
        UNION ALL
        SELECT provider_id, provider_session_id, ${OPEN_OPERATION} FROM meta_operations
        WHERE provider_id IN ('agency', 'copilot') AND transport = 'warm-acp'
          AND provider_session_id IS NOT NULL
      ) GROUP BY provider, sessionId
    ) AS source
    LEFT JOIN mcp_log_checkpoints AS checkpoint ON checkpoint.source_key = source.key
    WHERE source.live = 0 AND COALESCE(checkpoint.complete, 0) = 0 AND source.key > ?
    ORDER BY source.key LIMIT ?`);
  const session = db.prepare(`
    SELECT feature_id AS featureId, id AS sessionId, scope
    FROM sessions WHERE id = ? AND provider = ?`);
  const warm = db.prepare(`
    SELECT feature_id AS featureId, COALESCE(session_id, provider_session_id) AS sessionId,
      'internal' AS scope FROM meta_operations
    WHERE provider_session_id = ? AND provider_id = ? AND transport = 'warm-acp'
      AND julianday(COALESCE(started_at, created_at)) <= julianday(?)
      AND (finished_at IS NULL OR julianday(finished_at) >= julianday(?))
    LIMIT 2`);
  return {
    listActive(after, limit) {
      return active.all(after, limit) as unknown as McpLogSource[];
    },
    listPending(after, limit) {
      return pending.all(after, limit) as unknown as McpLogSource[];
    },
    resolve(source, timestamp) {
      const direct = session.get(source.sessionId, source.provider) as McpLogOwnership | undefined;
      if (direct) return direct;
      const matches = warm.all(source.sessionId, source.provider, timestamp, timestamp) as unknown as McpLogOwnership[];
      return matches.length === 1 ? matches[0] : null;
    },
  };
}