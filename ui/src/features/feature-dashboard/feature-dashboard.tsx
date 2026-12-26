import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useApi } from '../../app/api-context.js';
import { formatCompactNumber, formatDuration, nanoAiuToAic } from '../../lib/format.js';
import { McpUsageCharts } from '../../components/mcp-usage-charts.js';
import { SkillUsage } from '../../components/skill-usage.js';
import { PrFeatureSummary, pullRequestUrl } from './pr-feature-summary.js';
import { sessionDisplayName, sessionWorkTitle } from '../../lib/session-names.js';
import { useAsync } from '../../hooks/use-async.js';
import {
  buildUsageTree,
  type FeatureUsageTreeNode,
  type GroupUsageTreeNode,
  type SessionUsageTreeNode,
  type UsageTreeNode,
} from '../../lib/usage-tree.js';
import type {
  ContextStatusPhase,
  FeatureUsage,
  Session,
  UsageOrigin,
} from '../../lib/types.js';
import { Button, EmptyState, ErrorText } from '../../components/ui.js';
import { UsageBreakdownModal } from '../../components/usage-breakdown.js';
import { formatAic } from '../../lib/format.js';
import { Loader } from '../../components/loading.js';
import {
  ActivityIcon,
  ChevronIcon,
  McpIcon,
  OverviewIcon,
  UsageIcon,
} from '../../components/icons.js';
import { FeatureWorkSummaryPanel } from './work-summary.js';
import { SkillTagger } from '../skills/skill-tagger.js';
import { featureUsageRevision } from '../../lib/feature-usage-freshness.js';
import type { LiveState } from '../../lib/stream.js';
import { useLiveSelector } from '../../lib/live-store.js';
import { SharedContextPanel } from '../shared-context/shared-context-panel.js';
import { useMotion } from '../../hooks/use-motion.js';

/** Colour-blind-safe chart tokens (design-tokens.css), themed per light/dark. */
const PALETTE = [
  'var(--chart-1)',
  'var(--chart-5)',
  'var(--chart-3)',
  'var(--chart-2)',
  'var(--chart-6)',
  'var(--chart-4)',
];
const TOKEN_IN = 'var(--chart-5)';
const TOKEN_OUT = 'var(--chart-4)';
const AIC_COLOR = 'var(--chart-1)';
const TIME_COLOR = 'var(--chart-3)';

const numberFmt = new Intl.NumberFormat('en-US');
const snapshotFmt = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function color(i: number): string {
  return PALETTE[i % PALETTE.length];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatSnapshotTime(value: string): string {
  return snapshotFmt.format(new Date(value));
}

function useFeatureUsageSnapshot(featureId: string, revision: string) {
  const api = useApi();
  const visitRef = useRef(0);
  const requestRef = useRef(0);
  const [data, setData] = useState<FeatureUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<string | null>(null);
  const [loadedFeatureId, setLoadedFeatureId] = useState<string | null>(null);
  const [errorFeatureId, setErrorFeatureId] = useState<string | null>(null);

  const load = useCallback(
    async (preserveData: boolean) => {
      const visit = visitRef.current;
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      setErrorFeatureId(null);
      if (!preserveData) {
        setData(null);
        setLastLoadedAt(null);
        setLoadedFeatureId(null);
      }
      try {
        const result = await api.getFeatureUsage(featureId);
        if (visit !== visitRef.current || request !== requestRef.current) {
          return;
        }
        setData(result);
        setLastLoadedAt(new Date().toISOString());
        setLoadedFeatureId(featureId);
      } catch (error: unknown) {
        if (visit !== visitRef.current || request !== requestRef.current) {
          return;
        }
        setError(errorMessage(error));
        setErrorFeatureId(featureId);
      } finally {
        if (visit === visitRef.current && request === requestRef.current) {
          setLoading(false);
        }
      }
    },
    [api, featureId],
  );

  useEffect(() => {
    visitRef.current += 1;
    requestRef.current = 0;
    void load(false);
  }, [featureId, load]);

  // Refresh when the live stream reports work that changes these totals. The
  // events are already flowing, so this costs no traffic while a feature is
  // idle and needs no polling interval to be tuned. Data is preserved across
  // the refetch so the charts never blank out mid-run.
  const seen = useRef({ featureId, revision });
  useEffect(() => {
    const switched = seen.current.featureId !== featureId;
    const unchanged = seen.current.revision === revision;
    seen.current = { featureId, revision };
    // Switching features already triggers a full load above, and the incoming
    // feature's token is new by definition; refetching for it would double up.
    if (switched || unchanged) return;
    void load(true);
  }, [featureId, revision, load]);

  return {
    data: loadedFeatureId === featureId ? data : null,
    loading,
    error: errorFeatureId === featureId ? error : null,
    lastLoadedAt: loadedFeatureId === featureId ? lastLoadedAt : null,
    reload: () => void load(true),
  };
}

function ChartTooltip({
  active,
  payload,
  label,
  unit,
}: {
  active?: boolean;
  payload?: { name: string; value: number; color: string }[];
  label?: string;
  unit: string;
}) {
  if (!active || !payload || payload.length === 0) {
    return null;
  }
  return (
    <div className="dash-tooltip">
      {label && <span className="dash-tooltip-label">{label}</span>}
      {payload.map((p) => (
        <span key={p.name} className="dash-tooltip-row">
          <span className="dash-tooltip-dot" style={{ background: p.color }} />
          <span className="dash-tooltip-name">{p.name}</span>
          <span className="dash-tooltip-value">
            {numberFmt.format(p.value)} {unit}
          </span>
        </span>
      ))}
    </div>
  );
}

function Panel({
  title,
  hint,
  wide,
  children,
}: {
  title: string;
  hint?: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={`dash-panel ${wide ? 'dash-panel-wide' : ''}`.trim()}>
      <header className="dash-panel-head">
        <h3>{title}</h3>
        {hint && <span className="dash-panel-hint">{hint}</span>}
      </header>
      <div className="dash-panel-body">{children}</div>
    </section>
  );
}

function Kpi({
  value,
  label,
  accent,
  onClick,
}: {
  value: string;
  label: string;
  accent: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className="dash-kpi-bar" style={{ background: accent }} />
      <span className="dash-kpi-value">{value}</span>
      <span className="dash-kpi-label">{label}</span>
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className="dash-kpi dash-kpi-button"
        title={`View how each credit and token was used (${label})`}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return <div className="dash-kpi">{content}</div>;
}

function Section({
  icon,
  title,
  hint,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="dash-section">
      <header className="dash-section-head">
        <span className="dash-section-icon" aria-hidden="true">
          {icon}
        </span>
        <h3 className="dash-section-title">{title}</h3>
        {hint && <span className="dash-section-hint">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

function nodeTokens(node: UsageTreeNode): number {
  return (
    node.totals.inputTokens +
    node.totals.outputTokens +
    node.totals.reasoningOutputTokens
  );
}

function originLabel(origin: UsageOrigin): string {
  if (origin === 'ide') {
    return 'IDE metasession';
  }
  if (origin === 'agent') {
    return 'Agent';
  }
  return 'User session';
}

function UsageTreeRows({
  node,
  depth,
  maxAic,
  colorIndex,
  labelFor,
}: {
  node: FeatureUsageTreeNode | GroupUsageTreeNode;
  depth: number;
  maxAic: number;
  colorIndex: (id: string) => number;
  labelFor: (sessionId: string) => string;
}) {
  // Split children so nested groups render first, then sessions are bucketed by
  // their work title. Repeated IDE metasessions (same title) collapse into one
  // summarised row whose totals sum the group, keeping the tree scannable.
  const groupChildren = node.children.filter(
    (c): c is GroupUsageTreeNode => c.type === 'group',
  );
  const sessionChildren = node.children.filter(
    (c): c is SessionUsageTreeNode => c.type === 'session',
  );
  const buckets: Array<{ key: string; sessions: SessionUsageTreeNode[] }> = [];
  const byKey = new Map<string, SessionUsageTreeNode[]>();
  for (const session of sessionChildren) {
    const key = labelFor(session.id);
    let arr = byKey.get(key);
    if (arr === undefined) {
      arr = [];
      byKey.set(key, arr);
      buckets.push({ key, sessions: arr });
    }
    arr.push(session);
  }

  return (
    <>
      {groupChildren.map((child) => (
        <CollapsibleTreeNode
          key={`group-${child.id}`}
          node={child}
          depth={depth}
          maxAic={maxAic}
          colorIndex={colorIndex}
          labelFor={labelFor}
        />
      ))}
      {buckets.map(({ key, sessions }) =>
        sessions.length === 1 ? (
          <SessionRow
            key={`session-${sessions[0].id}`}
            name={key}
            session={sessions[0]}
            depth={depth}
            maxAic={maxAic}
            colorIndex={colorIndex}
          />
        ) : (
          <SessionBucket
            key={`bucket-${key}`}
            name={key}
            sessions={sessions}
            depth={depth}
            maxAic={maxAic}
            colorIndex={colorIndex}
          />
        ),
      )}
    </>
  );
}

function pctOf(aic: number | null, maxAic: number): number {
  if (aic === null) return 0;
  return Math.min(100, Math.max(0, Math.round((aic / maxAic) * 100)));
}

/** Shared presentational row used by every node type in the usage tree. */
function TreeRow({
  type,
  name,
  aic,
  tokens,
  activeMs,
  swatch,
  pct,
  depth,
  badge,
  origin,
  count,
  open,
  onToggle,
}: {
  type: 'group' | 'session' | 'bucket';
  name: string;
  aic: number | null;
  tokens: number;
  activeMs: number;
  swatch: string;
  pct: number;
  depth: number;
  badge?: 'pr';
  origin?: UsageOrigin;
  count?: number;
  open?: boolean;
  onToggle?: () => void;
}) {
  const collapsible = onToggle !== undefined;
  return (
    <div
      className={`dash-table-row dash-tree-row dash-tree-${type}${
        collapsible ? ' dash-tree-clickable' : ''
      }`}
      role="row"
      style={{ '--usage-depth': depth } as React.CSSProperties}
      onClick={collapsible ? onToggle : undefined}
    >
      <span className="dash-cell-name dash-tree-name" role="cell" title={name}>
        {collapsible ? (
          <button
            type="button"
            className="dash-tree-toggle"
            aria-label={open ? 'Collapse' : 'Expand'}
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              onToggle?.();
            }}
          >
            <ChevronIcon size={13} open={open} />
          </button>
        ) : (
          <span className="dash-tree-toggle-spacer" aria-hidden="true" />
        )}
        <span
          className="dash-cell-swatch"
          style={{ background: swatch }}
          aria-hidden="true"
        />
        <span className="dash-tree-label">{name}</span>
        {badge === 'pr' && <span className="dash-pr-badge">PR</span>}
        {count !== undefined && (
          <span className="dash-count-badge">{count} sessions</span>
        )}
        {origin && (
          <span className={`dash-origin-tag dash-origin-${origin}`}>
            {originLabel(origin)}
          </span>
        )}
      </span>
      <span className="dash-cell-aic dash-num" role="cell">
        <span className="dash-bar-track" aria-hidden="true">
          <span
            className="dash-bar-fill"
            style={{ width: `${pct}%`, background: swatch }}
          />
        </span>
        <span className="dash-cell-value">{aic?.toFixed(2) ?? 'Unavailable'}</span>
      </span>
      <span className="dash-num" role="cell">
        {formatCompactNumber(tokens)}
      </span>
      <span className="dash-num" role="cell">
        {formatDuration(activeMs)}
      </span>
    </div>
  );
}

/** A collapsible group/feature node — collapsed by default. */
function CollapsibleTreeNode({
  node,
  depth,
  maxAic,
  colorIndex,
  labelFor,
}: {
  node: GroupUsageTreeNode;
  depth: number;
  maxAic: number;
  colorIndex: (id: string) => number;
  labelFor: (sessionId: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const aic = nanoAiuToAic(node.totals.nanoAiu);
  const swatch = color(colorIndex(node.id));
  return (
    <div className="dash-tree-branch">
      <TreeRow
        type="group"
        name={node.name}
        aic={aic}
        tokens={nodeTokens(node)}
        activeMs={node.totals.activeMs}
        swatch={swatch}
        pct={pctOf(aic, maxAic)}
        depth={depth}
        badge={node.kind === 'pr' ? 'pr' : undefined}
        open={open}
        onToggle={() => setOpen((v) => !v)}
      />
      {open && (
        <UsageTreeRows
          node={node}
          depth={depth + 1}
          maxAic={maxAic}
          colorIndex={colorIndex}
          labelFor={labelFor}
        />
      )}
    </div>
  );
}

/** A single session row. */
function SessionRow({
  name,
  session,
  depth,
  maxAic,
  colorIndex,
}: {
  name: string;
  session: SessionUsageTreeNode;
  depth: number;
  maxAic: number;
  colorIndex: (id: string) => number;
}) {
  const aic = nanoAiuToAic(session.totals.nanoAiu);
  const swatch = color(colorIndex(session.id));
  return (
    <div className="dash-tree-branch">
      <TreeRow
        type="session"
        name={name}
        aic={aic}
        tokens={nodeTokens(session)}
        activeMs={session.totals.activeMs}
        swatch={swatch}
        pct={pctOf(aic, maxAic)}
        depth={depth}
        origin={session.origin}
      />
    </div>
  );
}

/** A collapsed summary of several similar sessions; sums their usage. */
function SessionBucket({
  name,
  sessions,
  depth,
  maxAic,
  colorIndex,
}: {
  name: string;
  sessions: SessionUsageTreeNode[];
  depth: number;
  maxAic: number;
  colorIndex: (id: string) => number;
}) {
  const [open, setOpen] = useState(false);
  const nanoAiu = sessions.reduce<number | null>((sum, s) =>
    sum === null || s.totals.nanoAiu === null ? null : sum + s.totals.nanoAiu, 0);
  const tokens = sessions.reduce((sum, s) => sum + nodeTokens(s), 0);
  const activeMs = sessions.reduce((sum, s) => sum + s.totals.activeMs, 0);
  const aic = nanoAiuToAic(nanoAiu);
  const swatch = color(colorIndex(sessions[0].id));
  return (
    <div className="dash-tree-branch">
      <TreeRow
        type="bucket"
        name={name}
        aic={aic}
        tokens={tokens}
        activeMs={activeMs}
        swatch={swatch}
        pct={pctOf(aic, maxAic)}
        depth={depth}
        count={sessions.length}
        origin={sessions[0].origin}
        open={open}
        onToggle={() => setOpen((v) => !v)}
      />
      {open &&
        sessions.map((session, i) => (
          <SessionRow
            key={`session-${session.id}`}
            name={`Run ${i + 1}`}
            session={session}
            depth={depth + 1}
            maxAic={maxAic}
            colorIndex={colorIndex}
          />
        ))}
    </div>
  );
}

export function FeatureDashboard({
  featureId,
  featureName,
  featureDescription,
  contextPhase,
  live,
}: {
  featureId: string;
  featureName: string;
  featureDescription?: string;
  contextPhase?: ContextStatusPhase;
  live?: LiveState;
}) {
  const revision = useLiveSelector((state) => featureUsageRevision(state, featureId), { live });
  const { data, loading, error, lastLoadedAt, reload } = useFeatureUsageSnapshot(
    featureId,
    revision,
  );

  const description = featureDescription?.trim();
  const prUrl = description ? pullRequestUrl(description) : null;
  const showInitialLoading = loading && !data;
  const showInitialError = !!error && !data;
  const showEmpty = !!data && data.totals.sessions === 0;
  const showCharts = !!data && data.totals.sessions > 0;

  return (
    <div className="dashboard">
      <header className="dash-header">
        <h2 className="dash-title">{featureName}</h2>
        {prUrl ? <PrFeatureSummary key={featureId} featureId={featureId} url={prUrl} />
          : <p className="dash-description">{description || 'No description'}</p>}
        <p className="muted">
          Usage refreshes as work is recorded for this feature. Refresh manually
          to fetch the latest totals at any time.
        </p>
        {lastLoadedAt && (
          <p className="muted">
            <time dateTime={lastLoadedAt}>
              Snapshot captured {formatSnapshotTime(lastLoadedAt)}
            </time>
          </p>
        )}
      </header>

      {error && !showInitialError && (
        <p className="muted" role="status">
          Showing the last loaded usage snapshot for this feature. Refresh failed:{' '}
          {error}
        </p>
      )}
      <ErrorText error={showInitialError ? error : null} />
      {showInitialLoading && <Loader label="Loading analytics" />}
      <div style={{ marginBottom: 12 }}>
        <Button variant="secondary" onClick={reload} loading={loading && !!data}>
          Refresh usage
        </Button>
      </div>

      <section className="dash-skills">
        <SkillTagger
          scope="feature"
          targetId={featureId}
          label="Feature skills"
        />
      </section>

      {showInitialError && (
        <div className="dash-empty">
          <EmptyState
            title="Feature usage is unavailable"
            description="We couldn't load this feature's usage snapshot. Retry to fetch the latest totals."
            action={{ label: 'Retry', onClick: reload }}
          />
        </div>
      )}

      {showEmpty && (
        <div className="dash-empty">
          <EmptyState
            message="No usage recorded for this feature yet. Run a session to see analytics."
            action={{ label: 'Refresh usage', onClick: reload }}
          />
        </div>
      )}

      {showCharts && (
        <Charts data={data} featureId={featureId} featureName={featureName} />
      )}
      <SkillUsage featureId={featureId} signal={`${revision}:${lastLoadedAt ?? ''}`} />

      <section className="dash-shared-context">
        <SharedContextPanel
          scope="feature"
          scopeId={featureId}
          title="Shared context"
          hint="Durable knowledge injected into every session for this feature. Auto-curated after each session; edit freely."
          livePhase={contextPhase}
        />
      </section>

      <FeatureWorkSummaryPanel featureId={featureId} />
    </div>
  );
}

function Charts({
  data,
  featureId,
  featureName,
}: {
  data: FeatureUsage;
  featureId: string;
  featureName: string;
}) {
  const api = useApi();
  const motion = useMotion();
  const [viewingUsage, setViewingUsage] = useState(false);
  const { totals, groups, byDay, byModel, bySession, byMcpServer, timing } = data;
  const totalAic = nanoAiuToAic(totals.nanoAiu);

  // Resolve human session labels: custom name, launch prompt, CLI-history work
  // title, then "Session #N" — so IDE metasessions are not cryptic ordinals.
  const { data: sessions } = useAsync<Session[]>(
    () => api.listSessions(featureId, { includeInternal: true }),
    [featureId],
  );
  const sessionById = useMemo(() => {
    const map = new Map<string, Session>();
    (sessions ?? []).forEach((s) => {
      map.set(s.id, s);
    });
    return map;
  }, [sessions]);
  const ordinalById = useMemo(() => {
    const map = new Map<string, number>();
    bySession.forEach((s, i) => {
      map.set(s.sessionId, i + 1);
    });
    return map;
  }, [bySession]);
  // Warm-ACP agent runs have no persisted session record; their display name
  // comes from the label captured with their usage instead.
  const agentLabelById = useMemo(() => {
    const map = new Map<string, string>();
    bySession.forEach((s) => {
      if (s.label) {
        map.set(s.sessionId, s.label);
      }
    });
    return map;
  }, [bySession]);
  const labelFor = (sessionId: string): string => {
    const ordinal = ordinalById.get(sessionId)!;
    const session = sessionById.get(sessionId);
    if (session) {
      return sessionWorkTitle(
        session.name,
        session.prompt,
        session.workTitle,
        ordinal,
        64,
        session.kind,
      );
    }
    const agentLabel = agentLabelById.get(sessionId);
    if (agentLabel) {
      return agentLabel;
    }
    return sessionDisplayName(null, ordinal);
  };

  const dayData = useMemo(
    () =>
      byDay.map((d) => ({
        day: d.day.slice(5),
        aic: nanoAiuToAic(d.nanoAiu),
        input: d.inputTokens,
        output: d.outputTokens,
      })),
    [byDay],
  );

  const modelData = useMemo(
    () =>
      byModel
        .map((m) => ({ name: m.model || 'unknown', aic: nanoAiuToAic(m.nanoAiu) }))
        .sort((a, b) => (b.aic ?? -1) - (a.aic ?? -1)),
    [byModel],
  );

  const usageTree = useMemo(
    () => buildUsageTree(groups, bySession, data.retained),
    [groups, bySession, data.retained],
  );
  const maxAic = useMemo(
    () => Math.max(1e-9, ...bySession.map((s) => nanoAiuToAic(s.nanoAiu) ?? 0)),
    [bySession],
  );
  const colorIndex = (id: string): number => {
    // Tree nodes are built from bySession and groups, so one lookup always hits.
    const index = bySession.findIndex((s) => s.sessionId === id);
    if (index >= 0) {
      return index;
    }
    return groups.findIndex((g) => g.id === id) + bySession.length;
  };

  return (
    <>
      <Section icon={<OverviewIcon size={15} />} title="Overview">
        <div className="dash-kpis">
          <Kpi
            value={totalAic?.toFixed(2) ?? 'Unavailable'}
            label="AIC used"
            accent={AIC_COLOR}
            onClick={() => setViewingUsage(true)}
          />
          <Kpi
            value={numberFmt.format(totals.inputTokens + totals.outputTokens)}
            label="Total tokens"
            accent={TOKEN_IN}
            onClick={() => setViewingUsage(true)}
          />
          <Kpi value={String(totals.sessions)} label="Sessions" accent={PALETTE[2]} />
          <Kpi
            value={formatDuration(timing.totalActiveMs)}
            label="Time spent"
            accent={TIME_COLOR}
          />
        </div>
      </Section>

      <Section
        icon={<UsageIcon size={15} />}
        title="Usage & cost"
        hint={`${totalAic?.toFixed(2) ?? 'Unavailable'} AIC total`}
      >
        <div className="dash-grid">
          <Panel title="AIC over time" hint={`${totalAic?.toFixed(2) ?? 'Unavailable'} total`}>
            <ResponsiveContainer width="100%" height={132}>
              <AreaChart data={dayData} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                <defs>
                  <linearGradient id="aicFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={AIC_COLOR} stopOpacity={0.4} />
                    <stop offset="100%" stopColor={AIC_COLOR} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="day"
                  stroke="var(--text-faint)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  stroke="var(--text-faint)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  width={40}
                />
                <Tooltip
                  content={<ChartTooltip unit="AIC" />}
                  cursor={{ stroke: 'var(--border)' }}
                />
                <Area
                  type="monotone"
                  dataKey="aic"
                  name="AIC"
                  stroke={AIC_COLOR}
                  strokeWidth={2}
                  fill="url(#aicFill)"
                  isAnimationActive={motion === 'full'}
                  animationDuration={220}
                />
              </AreaChart>
            </ResponsiveContainer>
          </Panel>

          <Panel title="AIC by model">
            <div className="dash-donut">
              <ResponsiveContainer width="100%" height={132}>
                <PieChart>
                  <Pie
                    data={modelData}
                    dataKey="aic"
                    nameKey="name"
                    innerRadius={38}
                    outerRadius={60}
                    paddingAngle={2}
                    stroke="none"
                    isAnimationActive={motion === 'full'}
                    animationDuration={220}
                  >
                    {modelData.map((m, i) => (
                      <Cell key={m.name} fill={color(i)} />
                    ))}
                  </Pie>
                  <Tooltip content={<ChartTooltip unit="AIC" />} />
                </PieChart>
              </ResponsiveContainer>
              <ul className="dash-legend">
                {modelData.map((m, i) => (
                  <li key={m.name}>
                    <span className="dash-legend-dot" style={{ background: color(i) }} />
                    <span className="dash-legend-label">{m.name}</span>
                    <span className="dash-legend-value">{m.aic?.toFixed(2) ?? 'Unavailable'}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Panel>

          <Panel title="Tokens over time" hint="input vs output" wide>
            <ResponsiveContainer width="100%" height={132}>
              <BarChart data={dayData} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
                <XAxis
                  dataKey="day"
                  stroke="var(--text-faint)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  stroke="var(--text-faint)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  width={40}
                />
                <Tooltip
                  content={<ChartTooltip unit="tokens" />}
                  cursor={{ fill: 'var(--item-hover)' }}
                />
                <Bar
                  dataKey="input"
                  name="input"
                  fill={TOKEN_IN}
                  radius={[3, 3, 0, 0]}
                  isAnimationActive={motion === 'full'}
                  animationDuration={220}
                />
                <Bar
                  dataKey="output"
                  name="output"
                  fill={TOKEN_OUT}
                  radius={[3, 3, 0, 0]}
                  isAnimationActive={motion === 'full'}
                  animationDuration={220}
                />
              </BarChart>
            </ResponsiveContainer>
            <ul className="dash-legend dash-legend-row">
              <li>
                <span className="dash-legend-dot" style={{ background: TOKEN_IN }} />
                <span className="dash-legend-label">input</span>
              </li>
              <li>
                <span className="dash-legend-dot" style={{ background: TOKEN_OUT }} />
                <span className="dash-legend-label">output</span>
              </li>
            </ul>
          </Panel>
        </div>
      </Section>

      <Section
        icon={<ActivityIcon size={15} />}
        title="Usage tree"
        hint={`${totals.sessions} sessions · ${totalAic?.toFixed(2) ?? 'Unavailable'} AIC · ${formatDuration(timing.totalActiveMs)} active`}
      >
      <div className="dash-table dash-usage-tree" role="table" aria-label="Nested usage activity">
          <div className="dash-table-head" role="row">
          <span role="columnheader">Feature / group / session</span>
            <span role="columnheader" className="dash-num">AIC</span>
            <span role="columnheader" className="dash-num">Tokens</span>
            <span role="columnheader" className="dash-num">Time</span>
          </div>
        <div className="dash-table-row dash-tree-row dash-tree-feature" role="row">
          <span className="dash-cell-name dash-tree-name" role="cell">
            <span
              className="dash-cell-swatch"
              style={{ background: AIC_COLOR }}
              aria-hidden="true"
            />
            <span className="dash-tree-label">{featureName}</span>
          </span>
          <span className="dash-cell-aic dash-num" role="cell">
            <span className="dash-bar-track" aria-hidden="true">
              <span
                className="dash-bar-fill"
                style={{ width: '100%', background: AIC_COLOR }}
              />
            </span>
            <span className="dash-cell-value">
              {formatAic(usageTree.totals.nanoAiu)}
              </span>
          </span>
          <span className="dash-num" role="cell">
            {formatCompactNumber(nodeTokens(usageTree))}
          </span>
          <span className="dash-num" role="cell">
            {formatDuration(usageTree.totals.activeMs)}
          </span>
        </div>
        <UsageTreeRows
          node={usageTree}
          depth={1}
          maxAic={maxAic}
          colorIndex={colorIndex}
          labelFor={labelFor}
        />
        {data.retained && <TreeRow type="bucket" name="Retained usage from deleted sessions"
          aic={nanoAiuToAic(data.retained.nanoAiu)}
          tokens={data.retained.inputTokens + data.retained.outputTokens}
          activeMs={0} swatch={AIC_COLOR}
          pct={pctOf(nanoAiuToAic(data.retained.nanoAiu), maxAic)}
          depth={1} count={data.retained.sessions} />}
      </div>
      </Section>

      <Section icon={<McpIcon size={15} />} title="MCP servers" hint="Feature tool usage">
        <McpUsageCharts rows={byMcpServer} featureId={featureId} />
      </Section>

      {viewingUsage && (
        <UsageBreakdownModal
          scope={{ kind: 'feature', id: featureId, label: featureName }}
          onClose={() => setViewingUsage(false)}
        />
      )}
    </>
  );
}
