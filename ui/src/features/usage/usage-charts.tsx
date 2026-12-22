import { useId, useMemo, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { useCountUp } from '../../hooks/use-count-up.js';
import { InsightMatrix, type HistoryPoint } from '../monitoring/insights.js';
import {
  barScale,
  formatChartDate,
  formatChartRange,
  formatCompact,
  nearestPoint,
  trendGeometry,
  type PlotPoint,
} from '../../lib/usage-chart.js';

const MAX_POINTS = 600;
/** Plot box in SVG units; the SVG stretches to its container. */
const WIDTH = 1000;
const HEIGHT = 100;
const TOP = 6;

/** A card-style Usage section with an icon header. */
export function UsageSection({ icon, title, hint, className, label, children }: {
  icon: ReactNode; title: string; hint?: string; className?: string; label?: string; children: ReactNode;
}) {
  return (
    <section className={`dash-section usage-card ${className ?? ''}`.trim()} aria-label={label}>
      <header className="dash-section-head">
        <span className="dash-section-icon" aria-hidden="true">{icon}</span>
        <h3 className="dash-section-title">{title}</h3>
        {hint && <span className="dash-section-hint">{hint}</span>}
      </header>
      {children}
    </section>
  );
}

/** A horizontal bar whose fill grows in (scaleX) on mount and on change. */
export function UsageBar({ scale }: { scale: number }) {
  return (
    <span className="usage-bar-track" aria-hidden="true">
      <span className="usage-bar-fill" style={{ transform: `scaleX(${scale})` }} />
    </span>
  );
}

/** One labelled bar row; `value` and `sub` stay readable at any width. */
export function UsageBarRow({ label, title, value, max, display, sub }: {
  label: string; title?: string; value: number | null; max: number; display: ReactNode; sub?: ReactNode;
}) {
  return (
    <div className="usage-bar-row" title={title}>
      <span className="usage-bar-label">{label}</span>
      <UsageBar scale={barScale(value, max)} />
      <span className="usage-bar-value dash-num">{display}</span>
      {sub !== undefined && <span className="usage-bar-sub muted">{sub}</span>}
    </div>
  );
}

/** Compact column chart (one column per bucket); columns grow up from the baseline. */
export function UsageColumns({ label, items }: {
  label: string; items: { key: string; label: string; short: string; value: number; display: string }[];
}) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <div className="usage-columns" aria-label={label}>
      {items.map((item) => (
        <div key={item.key} className="usage-column" title={`${item.label}: ${item.display}`}>
          <span className="usage-column-value" aria-hidden="true">{formatCompact(item.value)}</span>
          <span className="usage-column-track" aria-hidden="true">
            <span className="usage-column-fill" style={{ transform: `scaleY(${barScale(item.value, max)})` }} />
          </span>
          <span className="usage-column-label" aria-hidden="true">{item.short}</span>
          <span className="sr-only">{item.label}: {item.display}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * Stacked column chart: each column's segments (e.g. measured and estimated)
 * stack from the baseline; the whole stack grows in like {@link UsageColumns}.
 */
export function UsageStackedColumns({ label, items, legend }: {
  label: string;
  legend: { key: string; label: string }[];
  items: { key: string; label: string; short: string; display: string; segments: { key: string; value: number }[] }[];
}) {
  const totals = items.map((item) => item.segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0));
  const max = Math.max(1, ...totals);
  return (
    <div className="usage-stacked">
      <div className="usage-legend" aria-hidden="true">
        {legend.map((entry) => <span key={entry.key} className={`usage-legend-item is-${entry.key}`}><span className="usage-legend-swatch" />{entry.label}</span>)}
      </div>
      <div className="usage-columns" aria-label={label}>
        {items.map((item, index) => (
          <div key={item.key} className="usage-column" title={`${item.label}: ${item.display}`}>
            <span className="usage-column-value" aria-hidden="true">{totals[index] ? formatCompact(Math.round(totals[index]! * 10) / 10) : ''}</span>
            <span className="usage-column-track" aria-hidden="true">
              <span className="usage-column-fill usage-column-stack" style={{ transform: `scaleY(${barScale(totals[index]!, max)})` }}>
                {item.segments.map((segment) => segment.value > 0 && (
                  <span key={segment.key} className={`usage-column-segment is-${segment.key}`} style={{ flexGrow: segment.value }} />
                ))}
              </span>
            </span>
            <span className="usage-column-label" aria-hidden="true">{item.short}</span>
            <span className="sr-only">{item.label}: {item.display}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * KPI card: the number counts up toward new values (rAF, full motion only),
 * shows compactly, and keeps the exact value in its accessible name and title.
 */
export function Kpi({ value, format, exact = format, label, accent, trend, detail }: {
  value: number | null; format: (value: number | null) => string; exact?: (value: number | null) => string;
  label: string; accent: string; trend?: (number | null)[]; detail?: ReactNode;
}) {
  const displayed = useCountUp(value);
  const precise = exact(value);
  return (
    <div className="dash-kpi usage-kpi" role="group" aria-label={`${label}: ${precise}`} title={precise}
      style={{ '--kpi-accent': accent } as CSSProperties}>
      <span className="dash-kpi-bar" />
      <span className="dash-kpi-label">{label}</span>
      <span className="dash-kpi-value" aria-hidden="true">{format(displayed)}</span>
      {detail && <span className="usage-kpi-detail">{detail}</span>}
      {trend && <Sparkline values={trend} />}
    </div>
  );
}

/** Decorative smooth sparkline for KPI cards; missing values leave gaps. */
export function Sparkline({ values }: { values: (number | null)[] }) {
  const geometry = useMemo(
    () => trendGeometry(values.map((value, at) => ({ at, value })), { width: 100, height: 28, top: 3 }),
    [values],
  );
  return (
    <svg className="usage-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path className="usage-spark-area" d={geometry.area} />
      <path className="usage-spark-line" d={geometry.line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const at = (point: PlotPoint): CSSProperties => ({ left: `${(100 * point.x) / WIDTH}%`, top: `${point.y}%` });

/**
 * Smooth gradient area chart with an animated left-to-right reveal, a hover
 * tooltip and an accessible data table. Gaps (missing values, long pauses,
 * time reversals) break the line; they are never drawn as zero.
 */
export function TrendChart({ title, unit, points, maxGapMs = Infinity, explain, withTime = false, zone = 'UTC' }: {
  title: string; unit: string; points: HistoryPoint[]; maxGapMs?: number; explain?: string; withTime?: boolean;
  /** Caption for the time zone the points' instants represent. */
  zone?: string;
}) {
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const gradient = `usage-trend-${useId().replace(/[^\w-]/g, '')}`;
  const data = useMemo(() => points.slice(-MAX_POINTS), [points]);
  const geometry = useMemo(() => trendGeometry(data, { width: WIDTH, height: HEIGHT, top: TOP, maxGapMs }), [data, maxGapMs]);
  const measured = geometry.points.length;
  const hovered = geometry.points.find((point) => point.index === hover);
  const hoveredPoint = hovered ? data[hovered.index]! : undefined;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setHover(nearestPoint(geometry.points, ((event.clientX - box.left) / Math.max(1, box.width)) * WIDTH)!.index);
  };
  const ticks = [geometry.ceiling, geometry.ceiling / 2, 0];
  return (
    <section className="monitor-chart usage-trend" aria-label={title}>
      <header className="usage-trend-head">
        <h4>{title}</h4>
        <span className="usage-chip">{unit}</span>
      </header>
      {explain && <p className="field-hint">{explain}</p>}
      {points.length > MAX_POINTS && <p className="field-hint">Showing the latest {MAX_POINTS} points.</p>}
      {measured > 0 && (
        <p className="usage-trend-caption">
          <span>Peak <strong title={`${geometry.peak!.toLocaleString()} ${unit}`}>{formatCompact(geometry.peak!)}</strong> {unit}</span>
          <span>{measured}/{data.length} measured</span>
          <span>{formatChartRange(geometry.from, geometry.to, withTime)} {zone}</span>
        </p>
      )}
      {measured ? (
        <>
          <div className="usage-trend-frame">
            <div className="usage-trend-yaxis" aria-hidden="true">
              {ticks.map((tick, index) => (
                <span key={index} style={{ top: `${HEIGHT - ((HEIGHT - TOP) * tick) / geometry.ceiling}%` }}>{formatCompact(tick)}</span>
              ))}
            </div>
            <div
              className={`usage-trend-plot ${hoveredPoint?.select ? 'is-selectable' : ''}`.trim()}
              onPointerMove={move}
              onPointerLeave={() => setHover(null)}
              onClick={() => hoveredPoint?.select?.()}
            >
              <svg
                key={`${data.length}:${geometry.from}:${geometry.to}:${geometry.ceiling}`}
                className="usage-trend-svg"
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                preserveAspectRatio="none"
                role="img"
                aria-label={`${title}: ${measured} measured of ${data.length} points, maximum ${geometry.peak!.toLocaleString()} ${unit}`}
              >
                <defs>
                  <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="var(--accent)" stopOpacity="0.32" />
                    <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {ticks.map((tick, index) => {
                  const y = HEIGHT - ((HEIGHT - TOP) * tick) / geometry.ceiling;
                  return <line key={index} className="usage-trend-gridline" x1="0" x2={WIDTH} y1={y} y2={y} vectorEffect="non-scaling-stroke" />;
                })}
                <g className="usage-trend-reveal">
                  <path className="usage-trend-area" d={geometry.area} fill={`url(#${gradient})`} />
                  <path className="usage-trend-line" d={geometry.line} vectorEffect="non-scaling-stroke" />
                </g>
              </svg>
              {geometry.singles.map((point) => <span key={point.index} className="usage-trend-dot" style={at(point)} aria-hidden="true" />)}
              {hovered && (
                <>
                  <span className="usage-trend-guide" style={{ left: at(hovered).left }} aria-hidden="true" />
                  <span className="usage-trend-dot is-active" style={at(hovered)} aria-hidden="true" />
                  <div
                    className={`dash-tooltip usage-trend-tooltip ${hovered.x > WIDTH * 0.6 ? 'is-flipped' : ''}`.trim()}
                    style={at(hovered)}
                    role="tooltip"
                  >
                    <span className="dash-tooltip-label">{hoveredPoint!.label}</span>
                    <span className="dash-tooltip-row">
                      <span className="dash-tooltip-dot" style={{ background: 'var(--accent)' }} />
                      <span className="dash-tooltip-value">{hoveredPoint!.value!.toLocaleString('en-US', { maximumFractionDigits: 4 })} {unit}</span>
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="usage-trend-xaxis" aria-hidden="true">
            <span>{formatChartDate(geometry.from, withTime)}</span>
            <span>{formatChartDate(geometry.to, withTime)}</span>
          </div>
        </>
      ) : <p role="status" className="muted">No measured samples yet.</p>}
      <button type="button" className="rb-linkish usage-trend-table" aria-expanded={table} onClick={() => setTable(!table)}>Data table</button>
      {table && (
        <InsightMatrix
          title={`${title} samples`}
          columns={[unit]}
          explanation="Values are measured at the displayed time; unavailable samples are not zero."
          rows={data.map((point) => ({ id: point.id, label: point.label, cells: [{ value: point.value, select: point.select }] }))}
        />
      )}
    </section>
  );
}
