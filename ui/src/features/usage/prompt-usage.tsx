import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { UsageIcon } from '../../components/icons.js';
import { Button } from '../../components/ui.js';
import { formatAic, formatTokens } from '../../lib/format.js';
import { formatChartDate, formatCount } from '../../lib/usage-chart.js';
import type { MetaOperation } from '../meta-operations/meta-operation-types.js';
import { PROMPT_CATALOG } from '../settings/prompts-catalog.js';
import { TrendChart, UsageColumns, UsageSection } from './usage-charts.js';

export const OPEN_PROMPT_USAGE_EVENT = 'cw:open-prompt-usage';
export interface PromptUsageTarget { promptRef: string; nonce: number }
export interface PromptUsageSnapshot {
  events: Array<{
    eventId: string; promptRefs: string[]; sessionId: string | null; providerId: string | null;
    kind: 'request' | 'context-prepared' | 'context-injected'; recordedAt: string;
    state: string; usage: MetaOperation['usage'];
  }>;
  limited: boolean;
  maxEvents: number;
}

export function PromptUsageMarker({ promptRef, label }: { promptRef: string; label: string }) {
  return <Button variant="ghost" className="btn-sm"
    ariaLabel={`View ${label} prompt usage`} title="View recorded prompt usage and charts"
    onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PROMPT_USAGE_EVENT, { detail: promptRef }))}>
    <UsageIcon size={14} />
  </Button>;
}

const catalog = PROMPT_CATALOG.flatMap((section) => [
  ...section.fields.map((field) => ({ ref: `${field.namespace}.${field.key}`, label: field.label })),
  ...(section.readOnly ?? []).map((entry) => ({ ref: entry.id, label: entry.label })),
]);

const FIELDS = [
  { field: 'inputTokens', title: 'Prompt request input tokens', unit: 'tokens', scale: 1 },
  { field: 'outputTokens', title: 'Prompt request output tokens', unit: 'tokens', scale: 1 },
  { field: 'nanoAiu', title: 'Prompt request AIC', unit: 'AIC', scale: 1e9 },
] as const;

function summarize(events: PromptUsageSnapshot['events']) {
  const requests = events.filter((event) => event.kind === 'request');
  const days = new Map<string, number>();
  for (const event of events) {
    const day = event.recordedAt.slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + 1);
  }
  const totals = (field: 'inputTokens' | 'outputTokens' | 'nanoAiu') => {
    const values = requests.flatMap((event) => event.usage?.[field] == null ? [] : [event.usage[field]!]);
    return { value: values.length ? values.reduce((a, b) => a + b, 0) : null, reported: values.length };
  };
  const chronological = [...requests].reverse();
  return {
    requests,
    prepared: events.filter((event) => event.kind === 'context-prepared').length,
    injected: events.filter((event) => event.kind === 'context-injected').length,
    days: [...days].sort(([a], [b]) => a.localeCompare(b)),
    input: totals('inputTokens'), output: totals('outputTokens'), aic: totals('nanoAiu'),
    charts: FIELDS.map(({ field, title, unit, scale }) => ({
      field, title, unit,
      points: chronological.map((event) => {
        const at = Date.parse(event.recordedAt);
        return {
          id: event.eventId, at,
          label: `${formatChartDate(at, true)} UTC · ${event.state}`,
          value: event.usage?.[field] == null ? null : event.usage[field]! / scale,
        };
      }),
    })),
  };
}

function Stat({ label, value, title, reported }: { label: string; value: string; title?: string; reported?: string }) {
  return (
    <div className="usage-stat" role="group" aria-label={`${label}: ${value}${reported ? ` (${reported})` : ''}`} title={title}>
      <span className="usage-stat-value">{value}</span>
      <span className="usage-stat-label">{label}</span>
      {reported && <span className="usage-stat-sub">{reported}</span>}
    </div>
  );
}

function tokenStat(label: string, total: { value: number | null; reported: number }, requests: number) {
  return <Stat label={label} value={total.value === null ? 'Unavailable' : formatCount(total.value)}
    title={total.value === null ? undefined : formatTokens(total.value)} reported={`${total.reported}/${requests} reported`} />;
}

export function PromptUsage({ window, signal, target }: {
  window: { from: string; to: string }; signal: number; target?: PromptUsageTarget;
}) {
  const api = useApi();
  const section = useRef<HTMLDivElement>(null);
  const [promptRef, setPromptRef] = useState(target?.promptRef ?? '');
  const [data, setData] = useState<PromptUsageSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!target) return;
    setPromptRef(target.promptRef);
    section.current?.scrollIntoView?.({ block: 'start' });
  }, [target]);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError(null);
    api.getPromptUsage({
      from: `${window.from}T00:00:00.000Z`, to: `${window.to}T00:00:00.000Z`,
      ...(promptRef ? { promptRef } : {}),
    }, controller.signal).then((value) => {
      if (!controller.signal.aborted) setData(value);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => controller.abort();
  }, [api, window.from, window.to, promptRef, signal, refresh]);
  const summary = useMemo(() => data && summarize(data.events), [data]);
  return <div ref={section} className="usage-prompt-anchor"><UsageSection icon={<UsageIcon size={16} />} title="Prompt usage"
    label="Prompt usage" className="usage-prompt">
    <p className="field-hint">IDE requests and workspace skill context, across both usage scopes. Uses the selected UTC time frame.</p>
    <div className="usage-controls usage-prompt-controls">
      <label className="usage-prompt-filter">Prompt <select className="input" value={promptRef} onChange={(event) => setPromptRef(event.target.value)}>
        <option value="">All attributed prompts</option>
        {catalog.map((entry) => <option key={entry.ref} value={entry.ref}>{entry.label}</option>)}
      </select></label>
      <Button variant="ghost" className="btn-sm" onClick={() => setRefresh((value) => value + 1)}>Refresh prompt usage</Button>
    </div>
    <details className="usage-about"><summary>About prompt attribution</summary><p className="field-hint">
      Attribution starts with this update; older requests are unattributed, not zero usage.
      Requests record template participation, not success. Context preparation or injection is not a model invocation.
      Request-level tokens and AIC are shared by all participating templates; do not add per-template totals.
      Shared-session totals are never assigned to a prompt. Overall Usage remains the accounting authority.
    </p></details>
    {error && <p role="alert">Could not load prompt usage: {error}</p>}
    {!data && !error && <p role="status" className="muted usage-loading">Loading prompt usage...</p>}
    {summary && <>
      {data!.limited && <p role="status" className="field-hint">Showing the latest {data!.maxEvents} matching events only; charts and totals are partial.</p>}
      <div className="usage-stat-grid" aria-label="Prompt usage summary">
        <Stat label="Requests" value={formatCount(summary.requests.length)} />
        <Stat label="Context preparations" value={formatCount(summary.prepared)} />
        <Stat label="Context injections" value={formatCount(summary.injected)} />
        <Stat label="Request AIC" value={formatAic(summary.aic.value)} reported={`${summary.aic.reported}/${summary.requests.length} reported`} />
        {tokenStat('Request input tokens', summary.input, summary.requests.length)}
        {tokenStat('Request output tokens', summary.output, summary.requests.length)}
      </div>
      {summary.days.length === 0 ? <p className="muted">No attributed events recorded in this window. Historical attribution is unavailable.</p> :
        <UsageColumns label="Prompt activity by UTC day" items={summary.days.map(([day, count], index) => {
          const at = Date.parse(day);
          return { key: day, label: formatChartDate(at), short: index === 0 ? formatChartDate(at) : String(new Date(at).getUTCDate()),
            value: count, display: `${count} ${count === 1 ? 'event' : 'events'}` };
        })} />}
      {summary.requests.length > 0 && <>
        <p className="field-hint">One point per request, including failed attempts. Gaps are unavailable metering, not zero; values are shared by participating templates.</p>
        <div className="usage-trend-grid">
          {summary.charts.map((chart) =>
            <TrendChart key={chart.field} title={chart.title} unit={chart.unit} withTime points={chart.points} />)}
        </div>
      </>}
    </>}
  </UsageSection></div>;
}
