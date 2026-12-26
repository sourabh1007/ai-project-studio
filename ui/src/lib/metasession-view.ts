import type {
  MetaCredentialSource, MetaHealth, MetaHealthState, MetaPoolsStatus, MetaRecoveryAction, MetaServiceUsage, MetaSessionInfo,
} from './types.js';

/** Window event that opens Settings › Metasession (handled by the app shell). */
export const OPEN_METASESSIONS_EVENT = 'studio:open-metasessions';

export const HEALTH_TONE: Record<MetaHealthState, 'success' | 'info' | 'warning' | 'error'> = {
  healthy: 'success',
  recovering: 'info',
  degraded: 'warning',
  'needs-action': 'error',
};

export const HEALTH_TITLE: Record<MetaHealthState, string> = {
  healthy: 'Metasessions are healthy',
  recovering: 'Restoring metasessions',
  degraded: 'Metasessions are struggling',
  'needs-action': 'Metasessions need your help',
};

export const ACTION_LABEL: Record<MetaRecoveryAction, string> = {
  'sign-in-github': 'Sign in to GitHub',
  'open-cli-login': 'Sign in to the CLI',
  retry: 'Retry now',
  restart: 'Restart sessions',
};

export const SOURCE_LABEL: Record<MetaCredentialSource, string> = {
  'ide-token': 'IDE GitHub sign-in (gh token)',
  'provider-default': 'The CLI’s own sign-in',
};

/** The command that opens the provider CLI where `/login` can be run. */
export function cliLoginCommand(providerId: string | undefined): string {
  return providerId === 'agency' ? 'agency copilot' : 'copilot';
}

/**
 * Health worth interrupting the user for (and the moment it recovered).
 * degraded and degraded-recovered are quieter: only a real change from a
 * known healthy state counts, never the first reading.
 */
export function healthTransition(
  previous: MetaHealthState | undefined,
  next: MetaHealthState | undefined,
): 'needs-action' | 'recovered' | 'degraded' | 'degraded-recovered' | null {
  if (next === 'needs-action' && previous !== 'needs-action') return 'needs-action';
  if (next === 'healthy' && (previous === 'needs-action' || previous === 'recovering')) return 'recovered';
  if (next === 'degraded' && (previous === 'healthy' || previous === 'recovering')) return 'degraded';
  if (next === 'healthy' && previous === 'degraded') return 'degraded-recovered';
  return null;
}

/** "Review board · security" → "Review board"; same rule as the backend usage view. */
export function serviceName(purpose: string | undefined, label: string | undefined): string {
  const fromLabel = label?.split(' · ')[0]?.trim();
  if (fromLabel) return fromLabel;
  const id = purpose?.trim() ?? '';
  if (!id || id === 'general') return 'General';
  const text = id.replace(/[-_]+/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A stable hue per service so it keeps its colour across views and refreshes. */
export function serviceHue(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 3600;
  return Math.round((hash / 10 + 200) % 360);
}

/** A stable colour-blind-safe chart token (`--chart-1`…`--chart-6`) for a service name. */
export function serviceColor(name: string): string {
  return `var(--chart-${(serviceHue(name) % 6) + 1})`;
}

type MetaLaneId = 'ide' | 'agent' | 'other';

/** How each kind of CLI capacity is named, tagged and explained everywhere it is shown. */
export const LANE_INFO: Record<MetaLaneId, { title: string; tag: string; description: string }> = {
  ide: {
    title: 'IDE pool',
    tag: 'IDE',
    description: 'Reserved for IDE background jobs (summaries, tracking, context merges and health checks). Agents never use these sessions.',
  },
  agent: {
    title: 'Agent pool',
    tag: 'AGENT',
    description: 'Used by agents such as Review Board, Bug Bash and New Task. The configured size is a maximum: sessions are added only while memory, CPU and process slots allow.',
  },
  other: {
    title: 'Other CLI',
    tag: 'CLI',
    description: 'Interactive terminals and one-shot CLI runs outside the warm pools. They share the same machine resources.',
  },
};

const AGENT_NAMES: Record<string, string> = {
  'review-board': 'Review Board', 'bug-bash': 'Bug Bash', 'new-task': 'New Task',
};

/** "review-board" → "Review Board"; unknown ids are title-cased. */
export function agentName(agentId: string): string {
  return AGENT_NAMES[agentId] ?? agentId.split(/[-_]+/).filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/** What a session is doing right now, as one short line. */
export function sessionWork(session: MetaSessionInfo, lane: 'ide' | 'agent'): string {
  if (session.retiring) return 'Being replaced';
  if (session.state === 'warming') return 'Starting up';
  if (session.state === 'idle') return lane === 'ide' ? 'Ready for IDE jobs' : 'Ready for agents';
  const live = session.live;
  if (!live) return 'Leased';
  if (!live.agentId) return serviceName(live.purpose, live.label);
  const detail = live.label?.split(' · ').slice(1).join(' · ').trim();
  return detail ? `${agentName(live.agentId)} · ${detail}` : agentName(live.agentId);
}

/** Lifecycle notices (a replaced session) stay visible this long, then stop cluttering the view. */
const NOTICE_WINDOW_MS = 2 * 60_000;

export function isRecent(at: number, now: number, windowMs = NOTICE_WINDOW_MS): boolean {
  return now - at < windowMs;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

type Sample = NonNullable<MetaPoolsStatus['history']>['samples'][number];

/**
 * Stacked area paths (busy below idle below warming) plus a queued line for the
 * capacity chart, scaled to `width` × `height`. Missing measurements count as 0.
 */
export function capacityPaths(samples: readonly Sample[], width: number, height: number): {
  busy: string; idle: string; warming: string; queued: string; max: number;
} {
  const empty = { busy: '', idle: '', warming: '', queued: '', max: 0 };
  if (samples.length < 2) return empty;
  const rows = samples.map((sample) => ({
    busy: sample.busy ?? 0, idle: sample.idle ?? 0, warming: sample.warming ?? 0, queued: sample.queued ?? 0,
  }));
  const max = Math.max(1, ...rows.map((row) => Math.max(row.busy + row.idle + row.warming, row.queued)));
  const x = (index: number) => round((index / (rows.length - 1)) * width);
  const y = (value: number) => round(height - (value / max) * height);
  const band = (lower: (row: typeof rows[number]) => number, upper: (row: typeof rows[number]) => number) => {
    const top = rows.map((row, index) => `${x(index)},${y(upper(row))}`);
    const bottom = rows.map((row, index) => `${x(index)},${y(lower(row))}`).reverse();
    return `M${top.join(' L')} L${bottom.join(' L')} Z`;
  };
  return {
    busy: band(() => 0, (row) => row.busy),
    idle: band((row) => row.busy, (row) => row.busy + row.idle),
    warming: band((row) => row.busy + row.idle, (row) => row.busy + row.idle + row.warming),
    queued: `M${rows.map((row, index) => `${x(index)},${y(row.queued)}`).join(' L')}`,
    max,
  };
}

export type UsageMetric = 'turns' | 'tokens' | 'credits';

export function usageValue(service: MetaServiceUsage, metric: UsageMetric): number {
  if (metric === 'tokens') return service.inputTokens + service.outputTokens;
  return metric === 'credits' ? service.credits : service.turns;
}

/** Bar widths (0–100%) relative to the busiest service for the chosen metric. */
export function usageBars(services: readonly MetaServiceUsage[], metric: UsageMetric): Array<{ service: MetaServiceUsage; value: number; percent: number }> {
  const max = Math.max(0, ...services.map((service) => usageValue(service, metric)));
  return services.map((service) => {
    const value = usageValue(service, metric);
    return { service, value, percent: max === 0 ? 0 : Math.max(2, Math.round((value / max) * 100)) };
  });
}

/** Compact counts: 950, 1.2k, 3.4M. */
export function compactNumber(value: number): string {
  if (value >= 1_000_000) return `${round(value / 1_000_000)}M`;
  if (value >= 1_000) return `${round(value / 1_000)}k`;
  return String(Math.round(value * 100) / 100);
}

/** What an incident attempt means, in one short line. */
export function attemptLine(attempt: { source: MetaCredentialSource; ok: boolean; summary?: string }): string {
  return attempt.ok
    ? `${SOURCE_LABEL[attempt.source]} worked`
    : `${SOURCE_LABEL[attempt.source]} failed${attempt.summary ? `: ${attempt.summary}` : ''}`;
}

/** True when the pool needs the user's eyes (anything but healthy). */
export function healthNeedsAttention(health: MetaHealth | undefined): boolean {
  return Boolean(health && health.state !== 'healthy');
}
