import { useMemo, useState } from 'react';
import type {
  MetaUsageActivity,
  ModelBreakdown,
  ProviderBreakdown,
  UsageGranularity,
  UsagePeriod,
  UsageRollup,
} from '../../lib/types.js';
import { useUsageExplorer } from '../../hooks/use-usage-rollups.js';
import {
  formatAic,
  formatCredits,
  formatDateTime,
  formatTokens,
} from '../../lib/format.js';
import { formatCount } from '../../lib/usage-chart.js';
import { AiIcon, ClockIcon, McpIcon, UsageIcon, WorkspaceContextIcon } from '../../components/icons.js';
import { McpUsageCharts } from '../../components/mcp-usage-charts.js';
import { SkillUsage } from '../../components/skill-usage.js';
import { Insights } from '../monitoring/insights.js';
import { UsageInsights } from './usage-insights.js';
import { OperationInsights } from '../meta-operations/operation-insights.js';
import { Kpi, UsageBarRow, UsageSection } from './usage-charts.js';
import { PromptUsage, type PromptUsageTarget } from './prompt-usage.js';
import { BrandedLoader, LoadingStatus } from '../../components/loading.js';
import { ActivityAic, AicSplit } from './aic-breakdown.js';
import { formatKnownAic, knownNanoAiu, unavailableCharges } from './aic-value.js';

type Scope = 'workspace' | 'ide';

/** Placeholder KPI cards while the first rollup loads (matches the KPI row). */
const SKELETON_KPIS = ['aic', 'credits', 'usd', 'sessions', 'input', 'output'];

const GRANULARITIES: { id: UsageGranularity; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];

/**
 * Consolidated, exploreable IDE usage: billable workspace dev spend and the
 * IDE's own metasession overhead in a selected UTC calendar period. Totals
 * include corresponding usage retained from deleted sessions/features.
 * Kept deliberately simple — pick a time frame and a scope,
 * then drill into periods, models, providers and (for the IDE) exactly what
 * each metasession spent credits on.
 */
export function UsageView({ signal, promptTarget }: { signal: number; promptTarget?: PromptUsageTarget }) {
  const [granularity, setGranularity] = useState<UsageGranularity>('month');
  const [scope, setScope] = useState<Scope>('workspace');
  const state = useUsageExplorer(granularity, signal);
  const rollup = scope === 'workspace' ? state.workspace : state.ide;

  return (
    <div className={`dashboard usage-explorer ${state.loading && rollup ? 'is-refreshing' : ''}`.trim()} aria-busy={state.loading}>
      <header className="dash-header">
        <h1 className="dash-title">Usage</h1>
        <p className="dash-description">
          Recorded AI usage in the selected calendar period, including retained
          usage from deleted features and sessions. Calendar periods use UTC.
        </p>
      </header>

      <div className="usage-controls">
        <div className="usage-tabs" role="tablist" aria-label="Usage scope">
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'workspace'}
            className={`usage-tab ${scope === 'workspace' ? 'is-active' : ''}`.trim()}
            onClick={() => setScope('workspace')}
          >
            <WorkspaceContextIcon size={14} /> Workspace
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'ide'}
            className={`usage-tab ${scope === 'ide' ? 'is-active' : ''}`.trim()}
            onClick={() => setScope('ide')}
          >
            <AiIcon size={14} /> IDE metasessions
          </button>
        </div>
        <div className="usage-granularity" role="group" aria-label="Usage time frame">
          {GRANULARITIES.map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={granularity === g.id}
              className={`usage-seg ${granularity === g.id ? 'is-active' : ''}`.trim()}
              onClick={() => setGranularity(g.id)}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>

      <p className="field-hint usage-window">
        Showing {state.window.from} to {state.window.to} (UTC, end exclusive).
        {state.loading && rollup && ' Updating the selected time frame; the previous window remains visible until it loads.'}
      </p>
      {state.loading && rollup && <LoadingStatus label="Refreshing usage; showing previous results" />}

      {state.error && (
        <div className="dash-empty">
          <p className="muted" role="status">
            {rollup ? "Couldn't refresh usage; showing the last snapshot: " : "Couldn't load usage: "}{state.error}
          </p>
        </div>
      )}

      {rollup ? (
        <>
          <Totals rollup={rollup} />
          {state.workspace && state.ide && <AicSplit workspace={state.workspace} ide={state.ide} />}
          <PeriodBreakdown periods={rollup.periods} granularity={state.granularity} />
        </>
      ) : !state.error && (
        // Reserves the KPI row and period chart at their final size so the
        // sections below never jump when the first rollup arrives (CLS).
        <div className="usage-skeleton" data-testid="usage-skeleton">
          <div className="dash-kpis usage-kpis" aria-hidden="true">
            {SKELETON_KPIS.map((key) => <span key={key} className="usage-skeleton-block usage-skeleton-kpi" />)}
          </div>
          <div className="usage-skeleton-block usage-skeleton-chart">
            <BrandedLoader title="Loading usage" detail="Reading workspace usage, IDE usage and activity"
              progress={state.progress} />
          </div>
        </div>
      )}
      <PromptUsage window={state.window} signal={signal} target={promptTarget} />
      {!rollup && !state.error && <div className="usage-skeleton-block usage-skeleton-split" aria-hidden="true" />}
      {rollup && (
        <>
          <div className="usage-split">
            <ModelTable rows={rollup.byModel} />
            <ProviderTable rows={rollup.byProvider} />
          </div>
          <UsageSection icon={<McpIcon size={16} />} title="MCP servers"
            hint={scope === 'ide' ? 'IDE metasession tool usage' : 'Workspace tool usage'}>
            <McpUsageCharts rows={rollup.byMcpServer} scope={scope === 'ide' ? 'internal' : 'feature'} />
          </UsageSection>
        </>
      )}
      <Insights title="Activity calendar and trends">{() => <UsageInsights scope={scope} signal={signal} window={state.window} />}</Insights>
      <SkillUsage scope={scope === 'ide' ? 'internal' : 'feature'} signal={signal} window={state.window} />

      {scope === 'ide' && (
        <><Insights title="Operation timing and model comparisons">{() => <OperationInsights scope={{
          from: `${state.window.from}T00:00:00.000Z`, to: `${state.window.to}T00:00:00.000Z`,
        }} signal={signal} />}</Insights>
        <ActivityAic window={state.window} signal={signal} />
        <ActivityFeed records={state.activity?.records ?? []} /></>
      )}

    </div>
  );
}

const trendOf = (periods: UsagePeriod[], pick: (period: UsagePeriod) => number | null) =>
  periods.length > 1 ? periods.map(pick) : undefined;

function Totals({ rollup }: { rollup: UsageRollup }) {
  const t = rollup.totals;
  const trends = useMemo(() => ({
    aic: trendOf(rollup.periods, knownNanoAiu),
    credits: trendOf(rollup.periods, (p) => p.credits),
    sessions: trendOf(rollup.periods, (p) => p.sessions),
    input: trendOf(rollup.periods, (p) => p.inputTokens),
    output: trendOf(rollup.periods, (p) => p.outputTokens),
  }), [rollup.periods]);
  const count = (value: number | null) => formatCount(value!);
  const exact = (value: number | null) => formatTokens(Math.round(value!));
  return (
    <section className="dash-kpis usage-kpis" aria-label="Usage totals">
      <Kpi value={knownNanoAiu(t)} format={(value) => formatKnownAic({ ...t, nanoAiu: t.nanoAiu === null ? null : value, knownNanoAiu: value ?? undefined })}
        label="AI credits (AIC)" accent="var(--accent)" trend={trends.aic}
        detail={unavailableCharges(t) > 0 ? `+ ${formatCount(unavailableCharges(t))} unreported` : undefined} />
      <Kpi value={t.credits} format={formatCredits} label="Vendor credits" accent="var(--chart-4)" trend={trends.credits} />
      {t.usdEstimate !== undefined && t.usdEstimate !== null && (
        <Kpi value={t.usdEstimate} format={(value) => `$${value!.toFixed(4)}`} label="USD estimate (not AIC)" accent="var(--chart-4)" />
      )}
      <Kpi value={t.sessions} format={count} exact={exact} label="Sessions" accent="var(--chart-5)" trend={trends.sessions} />
      <Kpi value={t.inputTokens} format={count} exact={exact} label="Input tokens" accent="var(--chart-3)" trend={trends.input} />
      <Kpi value={t.outputTokens} format={count} exact={exact} label="Output tokens" accent="var(--chart-2)" trend={trends.output} />
    </section>
  );
}

function PeriodBreakdown({
  periods,
  granularity,
}: {
  periods: UsagePeriod[];
  granularity: UsageGranularity;
}) {
  const max = useMemo(
    () => periods.reduce((m, p) => Math.max(m, knownNanoAiu(p) ?? 0), 0),
    [periods],
  );
  if (periods.length === 0) {
    return (
      <UsageSection icon={<UsageIcon size={16} />} title="By period">
        <p className="muted">No usage recorded in this window yet.</p>
      </UsageSection>
    );
  }
  return (
    <UsageSection
      icon={<UsageIcon size={16} />}
      title="By period"
      hint={`Grouped by ${granularity}. Bars scale to the busiest period.`}
    >
      <div className="usage-bars">
        {periods.map((p) => (
          <UsageBarRow key={p.key} label={p.label} title={`${p.start} → ${p.end}`} value={knownNanoAiu(p)} max={max}
            display={<>{formatKnownAic(p)} AIC</>}
            sub={`${formatCount(p.sessions)} ${p.sessions === 1 ? 'session' : 'sessions'}`} />
        ))}
      </div>
    </UsageSection>
  );
}

function ModelTable({ rows }: { rows: ModelBreakdown[] }) {
  return (
    <UsageSection icon={<AiIcon size={16} />} title="By model">
      {rows.length === 0 ? (
        <p className="muted">No model usage yet.</p>
      ) : (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Model</th>
              <th className="dash-num">AIC</th>
              <th className="dash-num">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.model}>
                <td title={r.model}>{r.model}</td>
                <td className="dash-num">{formatKnownAic(r)}</td>
                <td className="dash-num">
                  {formatTokens(r.inputTokens + r.outputTokens + r.reasoningOutputTokens)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </UsageSection>
  );
}

function ProviderTable({ rows }: { rows: ProviderBreakdown[] }) {
  const maxNanoAiu = useMemo(
    () => rows.reduce((max, r) => Math.max(max, knownNanoAiu(r) ?? 0), 0),
    [rows],
  );
  return (
    <UsageSection icon={<WorkspaceContextIcon size={16} />} title="By provider">
      {rows.length === 0 ? (
        <p className="muted">No provider usage yet.</p>
      ) : (
        <>
          <div className="usage-bars usage-provider-graph">
            {rows.map((r) => (
              <UsageBarRow key={r.provider} label={r.provider} value={knownNanoAiu(r)} max={maxNanoAiu} display={formatKnownAic(r)} />
            ))}
          </div>
          <table className="usage-table">
            <thead>
              <tr>
                <th>Provider</th>
                <th className="dash-num">AIC</th>
                <th className="dash-num">Sessions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.provider}>
                  <td>{r.provider}</td>
                  <td className="dash-num">{formatKnownAic(r)}</td>
                  <td className="dash-num">{r.sessions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </UsageSection>
  );
}

/** Human-readable reason a metasession spent credits. */
function activityReason(record: MetaUsageActivity): string {
  return record.label ?? record.purpose ?? 'Metasession work';
}

function ActivityFeed({ records }: { records: MetaUsageActivity[] }) {
  return (
    <UsageSection
      icon={<ClockIcon size={16} />}
      title="Recent metasession usage captures"
      hint="Recent captures within the selected UTC window, most recent first. This bounded feed is not the complete retained usage ledger."
    >
      {records.length === 0 ? (
        <p className="muted">No metasession activity captured yet.</p>
      ) : (
        <table className="usage-table usage-activity">
          <thead>
            <tr>
              <th>When</th>
              <th>Why</th>
              <th>Model</th>
              <th className="dash-num">AIC</th>
            </tr>
          </thead>
          <tbody>
            {records.map((r) => (
              <tr key={r.sessionId}>
                <td title={r.capturedAt}>{formatDateTime(r.capturedAt)}</td>
                <td title={activityReason(r)}>{activityReason(r)}</td>
                <td>{r.resolvedModel ?? r.requestedModel}</td>
                <td className="dash-num">
                  {r.nanoAiu === null ? '—' : formatAic(r.nanoAiu)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </UsageSection>
  );
}
