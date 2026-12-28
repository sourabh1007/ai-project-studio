import type { DatabaseSync } from 'node:sqlite';
import type {
  DailyBreakdown,
  ModelBreakdown,
} from '../aggregation/aggregation-contract.js';
import type { IdeUsageReader } from '../ide-usage/ide-usage-contract.js';
import type { IdeUsageConfig } from '../ide-usage/config.js';
import { cliSource, metaSource, retainedSource } from './usage-rollup-repo.js';
import { TOTALS_COLUMNS, toTotals, type TotalsRow } from './aggregate-repo.js';

/**
 * SQLite-backed read port for the IDE's own AI usage. Filters usage events to
 * the configured meta kinds only, mirroring the dev-cost aggregate-repo shape
 * while remaining fully independent of it.
 */
export function createIdeUsageRepo(
  db: DatabaseSync,
  config: IdeUsageConfig,
): IdeUsageReader {
  const kinds = config.metaKinds;
  const placeholders = kinds.map(() => '?').join(', ');
  // Same sources as the IDE rollup (live, warm-ACP and retained-after-delete)
  // so the status bar never drops usage the analytics view still counts.
  const union = `${cliSource(`kind IN (${placeholders})`)}
    UNION ALL
    ${metaSource('1 = 1')}
    UNION ALL
    ${retainedSource("source = 'meta' OR scope = 'internal'")}`;

  const totalsStmt = db.prepare(`SELECT ${TOTALS_COLUMNS} FROM (${union})`);
  const byModelStmt = db.prepare(
    `SELECT model, ${TOTALS_COLUMNS} FROM (${union}) GROUP BY model ORDER BY model`,
  );
  const byDayStmt = db.prepare(
    `SELECT day, ${TOTALS_COLUMNS} FROM (${union}) GROUP BY day ORDER BY day`,
  );

  return {
    totals() {
      return toTotals(totalsStmt.get(...kinds) as unknown as TotalsRow);
    },
    byModel() {
      return (
        byModelStmt.all(...kinds) as unknown as (TotalsRow & { model: string })[]
      ).map((row): ModelBreakdown => ({ model: row.model, ...toTotals(row) }));
    },
    byDay() {
      return (
        byDayStmt.all(...kinds) as unknown as (TotalsRow & { day: string })[]
      ).map((row): DailyBreakdown => ({ day: row.day, ...toTotals(row) }));
    },
  };
}
