import type { OperationUsageRow } from './usage-rollup-contract.js';

export interface ActivityUsageDetail {
  label: string;
  operations: number;
  /** Operations without captured AIC; their charge is unknown, not zero. */
  unavailable: number;
  nanoAiu: number;
}

export interface ActivityUsage extends ActivityUsageDetail {
  activity: string;
  inputTokens: number;
  outputTokens: number;
  details: ActivityUsageDetail[];
}

const humanize = (value: string): string => {
  const text = value.replace(/[-_]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** "Review board · final-decision" belongs to the "Review board" activity. */
function activityOf(row: OperationUsageRow): string {
  const label = row.label?.split(' · ')[0]?.trim();
  if (label) return label;
  if (row.agentId) return humanize(row.agentId);
  return row.purpose ? humanize(row.purpose) : 'Other background work';
}

const byAic = (key: (item: ActivityUsageDetail) => string) => (a: ActivityUsageDetail, b: ActivityUsageDetail) =>
  b.nanoAiu - a.nanoAiu || b.operations - a.operations || key(a).localeCompare(key(b));

/**
 * Folds per-purpose/label operation usage into activities (what the IDE spent
 * AIC on), each with its labelled steps, sorted by known AIC.
 */
export function foldActivityUsage(rows: readonly OperationUsageRow[]): ActivityUsage[] {
  const activities = new Map<string, ActivityUsage>();
  for (const row of rows) {
    const name = activityOf(row);
    const activity = activities.get(name) ?? {
      activity: name, label: name, operations: 0, unavailable: 0, nanoAiu: 0, inputTokens: 0, outputTokens: 0, details: [],
    };
    const unavailable = row.operations - row.billed;
    activity.operations += row.operations;
    activity.unavailable += unavailable;
    activity.nanoAiu += row.nanoAiu;
    activity.inputTokens += row.inputTokens;
    activity.outputTokens += row.outputTokens;
    const label = row.label ?? (row.purpose ? humanize(row.purpose) : name);
    const detail = activity.details.find((item) => item.label === label);
    if (detail) {
      detail.operations += row.operations;
      detail.unavailable += unavailable;
      detail.nanoAiu += row.nanoAiu;
    } else {
      activity.details.push({ label, operations: row.operations, unavailable, nanoAiu: row.nanoAiu });
    }
    activities.set(name, activity);
  }
  return [...activities.values()].map((activity) => ({ ...activity, details: activity.details.sort(byAic((d) => d.label)) })).sort(byAic((a) => a.label));
}
