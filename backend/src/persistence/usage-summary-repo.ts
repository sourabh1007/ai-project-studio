import type { DatabaseSync } from 'node:sqlite';
import type { AggregationConfig } from '../aggregation/config.js';
import type {
  UsageSummaryFeatureRow,
  UsageSummaryGroupRow,
  UsageSummaryIdleRow,
  UsageSummaryReader,
} from '../usage-summary/usage-summary-contract.js';
import { TOTALS_COLUMNS, toTotals, type TotalsRow } from './aggregate-repo.js';

/**
 * Four queries whose result size follows the feature tree, not history. The
 * whole (small) feature/group catalog is read because the summary is a tree
 * rollup; usage and usage-less sessions are aggregated per node in SQL so
 * sessions and usage rows are never materialized.
 */
export function createUsageSummaryRepo(
  db: Pick<DatabaseSync, 'prepare'>,
  config: Pick<AggregationConfig, 'rollupKinds'>,
): UsageSummaryReader {
  const kinds = config.rollupKinds;
  const kindsPlaceholders = kinds.map(() => '?').join(', ');
  const featuresStmt = db.prepare(
    'SELECT id, parent_feature_id AS parentFeatureId, parent_group_id AS parentGroupId FROM features',
  );
  const groupsStmt = db.prepare(
    'SELECT id, feature_id AS featureId, parent_group_id AS parentGroupId FROM feature_groups',
  );
  // A live session's usage lands in its own feature/group; usage of deleted
  // sessions (no session row) falls back to the recorded feature.
  const usageStmt = db.prepare(
    `SELECT COALESCE(owner.feature_id, charge.feature_id) AS featureId, owner.group_id AS groupId, ${TOTALS_COLUMNS}
     FROM (
       SELECT feature_id, session_id, input_tokens, output_tokens, reasoning_output_tokens,
              cost, credits, nano_aiu, usd_estimate
         FROM usage_events WHERE feature_id IS NOT NULL AND kind IN (${kindsPlaceholders})
       UNION ALL
       SELECT feature_id, session_id, COALESCE(input_tokens, 0), COALESCE(output_tokens, 0), 0,
              CASE WHEN credits IS NULL THEN NULL ELSE 0 END, credits, nano_aiu, NULL
         FROM meta_usage_records WHERE feature_id IS NOT NULL
       UNION ALL
       SELECT feature_id, session_id, input_tokens, output_tokens, reasoning_output_tokens,
              cost, credits, nano_aiu, usd_estimate
         FROM retained_usage
     ) AS charge
     LEFT JOIN sessions AS owner ON owner.id = charge.session_id
     GROUP BY 1, 2`,
  );
  // Indexed anti-joins: usage_events(session_id, ...), meta_usage_records PK, retained_usage(session_id).
  const idleStmt = db.prepare(
    `SELECT feature_id AS featureId, group_id AS groupId, COUNT(*) AS sessions FROM sessions AS session
     WHERE NOT EXISTS (SELECT 1 FROM usage_events AS event WHERE event.session_id = session.id
         AND event.feature_id IS NOT NULL AND event.kind IN (${kindsPlaceholders}))
       AND NOT EXISTS (SELECT 1 FROM meta_usage_records AS meta WHERE meta.session_id = session.id
         AND meta.feature_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM retained_usage AS retained WHERE retained.session_id = session.id)
     GROUP BY feature_id, group_id`,
  );
  return {
    features: () => featuresStmt.all() as unknown as UsageSummaryFeatureRow[],
    groups: () => groupsStmt.all() as unknown as UsageSummaryGroupRow[],
    usage: () =>
      (usageStmt.all(...kinds) as unknown as (TotalsRow & { featureId: string; groupId: string | null })[]).map(
        (row) => ({ featureId: row.featureId, groupId: row.groupId, ...toTotals(row) }),
      ),
    idleSessions: () =>
      (idleStmt.all(...kinds) as unknown as UsageSummaryIdleRow[]).map((row) => ({ ...row, sessions: Number(row.sessions) })),
  };
}