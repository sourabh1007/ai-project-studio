/**
 * Metasession usage grouped by the IDE service that asked for it (Review
 * board, PR review, Repo insights, …), from the persisted operation records —
 * the only source that covers warm and cold turns, failures and usage.
 */

export interface MetaUsageRow {
  purpose: string | null;
  label: string | null;
  agentId: string | null;
  state: 'pending' | 'running' | 'interrupted' | 'failed' | 'completed';
  transport: 'unknown' | 'session' | 'warm-acp';
  inputTokens: number;
  outputTokens: number;
  credits: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface MetaServiceUsage {
  service: string;
  turns: number;
  failed: number;
  running: number;
  warm: number;
  cold: number;
  inputTokens: number;
  outputTokens: number;
  credits: number;
  /** Mean duration of finished turns, or null when none finished. */
  avgDurationMs: number | null;
}

export interface MetaUsageSummary {
  hours: number;
  services: MetaServiceUsage[];
  totals: Omit<MetaServiceUsage, 'service' | 'avgDurationMs'>;
}

const GENERIC_PURPOSES = new Set(['general', '']);

/** "Review board · security" → "Review board"; falls back to purpose, then agent. */
export function metaServiceName(row: Pick<MetaUsageRow, 'purpose' | 'label' | 'agentId'>): string {
  const fromLabel = row.label?.split(' · ')[0]?.trim();
  if (fromLabel) return fromLabel;
  const purpose = row.purpose?.trim() ?? '';
  if (!GENERIC_PURPOSES.has(purpose)) return humanize(purpose);
  if (row.agentId) return humanize(row.agentId);
  return 'Other';
}

function humanize(id: string): string {
  const text = id.replace(/[-_]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function aggregateMetaUsage(rows: readonly MetaUsageRow[], hours: number): MetaUsageSummary {
  const services = new Map<string, MetaServiceUsage & { durationTotal: number; finished: number }>();
  for (const row of rows) {
    const name = metaServiceName(row);
    const entry = services.get(name) ?? {
      service: name, turns: 0, failed: 0, running: 0, warm: 0, cold: 0,
      inputTokens: 0, outputTokens: 0, credits: 0, avgDurationMs: null, durationTotal: 0, finished: 0,
    };
    entry.turns += 1;
    if (row.state === 'failed' || row.state === 'interrupted') entry.failed += 1;
    if (row.state === 'pending' || row.state === 'running') entry.running += 1;
    if (row.transport === 'warm-acp') entry.warm += 1;
    else if (row.transport === 'session') entry.cold += 1;
    entry.inputTokens += row.inputTokens;
    entry.outputTokens += row.outputTokens;
    entry.credits += row.credits;
    if (row.startedAt && row.finishedAt) {
      const duration = Date.parse(row.finishedAt) - Date.parse(row.startedAt);
      if (Number.isFinite(duration) && duration >= 0) {
        entry.durationTotal += duration;
        entry.finished += 1;
      }
    }
    services.set(name, entry);
  }
  const list = [...services.values()].map(({ durationTotal, finished, ...entry }) => ({
    ...entry,
    credits: Math.round(entry.credits * 100) / 100,
    avgDurationMs: finished > 0 ? Math.round(durationTotal / finished) : null,
  })).sort((a, b) => b.turns - a.turns || a.service.localeCompare(b.service));
  const totals = list.reduce((sum, entry) => ({
    turns: sum.turns + entry.turns, failed: sum.failed + entry.failed, running: sum.running + entry.running,
    warm: sum.warm + entry.warm, cold: sum.cold + entry.cold,
    inputTokens: sum.inputTokens + entry.inputTokens, outputTokens: sum.outputTokens + entry.outputTokens,
    credits: Math.round((sum.credits + entry.credits) * 100) / 100,
  }), { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 });
  return { hours, services: list, totals };
}
