import type { UsageTotals } from '../aggregation/aggregation-contract.js';

/**
 * Explicit reliability of a node's native charge total:
 * `none` no sessions; `empty` sessions exist but none has recorded usage yet;
 * `complete` every charge reported; `partial` some reported, some unavailable
 * (`known*` is a lower bound); `unavailable` no charge reported at all.
 * Token counts are always valid.
 */
export type UsageSummaryState = 'none' | 'empty' | 'complete' | 'partial' | 'unavailable';

/** Rolled-up usage for one feature or group, including every nested descendant once. */
export interface UsageSummaryNode {
  totals: UsageTotals;
  state: UsageSummaryState;
  /** Sessions in the node that have no usage rows yet (not counted as zero charges). */
  sessionsWithoutUsage: number;
}

/** Summary for one feature: its own sessions, groups, child features and retained deleted work. */
export interface FeatureUsageSummary extends UsageSummaryNode {
  featureId: string;
  /** Group id -> rolled-up usage, including nested groups and features nested under the group. */
  groups: Record<string, UsageSummaryNode>;
}

/** Workspace-wide batch summary produced from a fixed number of bounded queries. */
export interface UsageSummary {
  features: Record<string, FeatureUsageSummary>;
  /** Usage whose feature no longer exists in the feature table; null when none. */
  unattributed: UsageSummaryNode | null;
}

export interface UsageSummaryFeatureRow {
  id: string;
  parentFeatureId: string | null;
  parentGroupId: string | null;
}

export interface UsageSummaryGroupRow {
  id: string;
  featureId: string;
  parentGroupId: string | null;
}

/**
 * Usage aggregated in SQL per tree node: a live session's own feature/group,
 * or (for usage whose session row is gone) the recorded feature with no group.
 * `sessions` counts distinct sessions with usage in the node.
 */
export interface UsageSummaryUsageRow extends UsageTotals {
  featureId: string;
  groupId: string | null;
}

/** Live sessions with no usage rows yet, counted per node (never as zero charges). */
export interface UsageSummaryIdleRow {
  featureId: string;
  groupId: string | null;
  sessions: number;
}

/**
 * Read port: four queries. Features and groups are the (small) tree catalog;
 * usage and idle sessions arrive pre-aggregated per node, so the result size
 * follows the number of tree nodes rather than sessions or usage rows.
 */
export interface UsageSummaryReader {
  features(): UsageSummaryFeatureRow[];
  groups(): UsageSummaryGroupRow[];
  usage(): UsageSummaryUsageRow[];
  idleSessions(): UsageSummaryIdleRow[];
}
export interface UsageSummaryService {
  summary(): UsageSummary;
}

export type { UsageTotals };
