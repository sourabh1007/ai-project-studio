import type { DatabaseSync } from 'node:sqlite';

/**
 * Re-homes a session's *stored usage* onto a new feature. Usage tables
 * (`usage_events`, `meta_usage_records`, `meta_operations`, the retention
 * ledger, MCP measurements and skill usage) denormalize `feature_id` for fast
 * per-feature rollups, so a drag-and-drop move that only updates the session's
 * placement would leave its credits credited to the old feature. Callers run
 * this in the same unit of work as the placement change, so totals move
 * atomically and are never double counted or lost.
 */
export interface UsageAttributionRepo {
  reassignSessionFeature(sessionId: string, featureId: string): void;
}

export function createUsageAttributionRepo(
  db: DatabaseSync,
): UsageAttributionRepo {
  const statements = [
    'UPDATE usage_events SET feature_id = ? WHERE session_id = ?',
    'UPDATE meta_usage_records SET feature_id = ? WHERE session_id = ?',
    `UPDATE meta_operations SET feature_id = ?
     WHERE operation_id IN (
       SELECT operation_id FROM meta_operation_sessions WHERE session_id = ?
     )`,
    'UPDATE retained_usage SET feature_id = ? WHERE session_id = ?',
    'UPDATE mcp_server_usage SET feature_id = ? WHERE session_id = ?',
    'UPDATE mcp_observed_calls SET feature_id = ? WHERE session_id = ?',
    'UPDATE skill_usage SET feature_id = ? WHERE session_id = ?',
  ].map((sql) => db.prepare(sql));

  return {
    reassignSessionFeature(sessionId, featureId) {
      for (const statement of statements) statement.run(featureId, sessionId);
    },
  };
}
