/** Pure formatting and geometry helpers for the animated Usage charts. */

const UNITS: [suffix: string, size: number][] = [['', 1], ['K', 1e3], ['M', 1e6], ['B', 1e9], ['T', 1e12]];

/** Compact display number: 129434 → "129.4K", 671092248 → "671.1M", 12.5 → "12.5". */
export function formatCompact(value: number): string {
  const abs = Math.abs(value);
  let unit = 0;
  while (unit < UNITS.length - 1 && abs >= UNITS[unit + 1]![1]) unit++;
  if (unit === 0) return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  let scaled = Math.round((value / UNITS[unit]![1]) * 10) / 10;
  // 999,960 rounds to "1000K"; promote it to the next unit instead.
  if (Math.abs(scaled) >= 1000 && unit < UNITS.length - 1) {
    unit++;
    scaled = Math.round((value / UNITS[unit]![1]) * 10) / 10;
  }
  return `${scaled}${UNITS[unit]![0]}`;
}

/** Exact counts below `threshold`, compact above it (the exact value belongs in a title). */
export function formatCount(value: number, threshold = 10_000): string {
  return Math.abs(value) < threshold ? Math.round(value).toLocaleString('en-US') : formatCompact(value);
}

const DAY = { month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
const TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' } as const;

/** UTC chart label: "Dec 3", or "Dec 3, 00:15" with a time of day. */
export function formatChartDate(at: number, withTime = false): string {
  if (!Number.isFinite(at)) return 'Unknown time';
  const date = new Date(at);
  const day = date.toLocaleDateString('en-US', DAY);
  return withTime ? `${day}, ${date.toLocaleTimeString('en-US', TIME)}` : day;
}

/** UTC range label; collapses to one label when both ends match. */
export function formatChartRange(from: number, to: number, withTime = false): string {
  const start = formatChartDate(from, withTime);
  const end = formatChartDate(to, withTime);
  return start === end ? start : `${start} – ${end}`;
}

/** Ease-out cubic for 0..1 progress. */
export function easeOutCubic(progress: number): number {
  const clamped = Math.min(1, Math.max(0, progress));
  return 1 - (1 - clamped) ** 3;
}

/** A rounded axis ceiling (1, 2, 2.5, 5 × 10ⁿ) at or above `value`. */
export function niceCeiling(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((candidate) => value <= candidate * magnitude * (1 + 1e-9))!;
  return step * magnitude;
}

export interface PlotPoint { x: number; y: number; index: number }

const round = (n: number) => Math.round(n * 100) / 100;

/** Smooth monotone cubic path through points sorted by x (no overshoot past data). */
export function smoothPath(points: PlotPoint[]): string {
  if (points.length === 0) return '';
  const first = points[0]!;
  if (points.length === 1) return `M${round(first.x)},${round(first.y)}`;
  const slopes: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1]!.x - points[i]!.x;
    slopes.push(dx === 0 ? 0 : (points[i + 1]!.y - points[i]!.y) / dx);
  }
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0]!;
    if (i === points.length - 1) return slopes[i - 1]!;
    const before = slopes[i - 1]!;
    const after = slopes[i]!;
    if (before * after <= 0) return 0;
    const limit = 3 * Math.min(Math.abs(before), Math.abs(after));
    return Math.sign(before) * Math.min(Math.abs((before + after) / 2), limit);
  });
  let path = `M${round(first.x)},${round(first.y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const third = (b.x - a.x) / 3;
    path += ` C${round(a.x + third)},${round(a.y + tangents[i]! * third)} ${round(b.x - third)},${round(b.y - tangents[i + 1]! * third)} ${round(b.x)},${round(b.y)}`;
  }
  return path;
}

/** Closes a smooth line down to the baseline for a gradient area fill. */
export function areaPath(points: PlotPoint[], baseline: number): string {
  if (points.length < 2) return '';
  return `${smoothPath(points)} L${round(points[points.length - 1]!.x)},${baseline} L${round(points[0]!.x)},${baseline} Z`;
}

export interface TrendInput { at: number; value: number | null }

export interface TrendGeometry {
  /** Measured, plottable points in input order. */
  points: PlotPoint[];
  /** Contiguous runs, split at missing values, time reversals and long gaps. */
  segments: PlotPoint[][];
  line: string;
  area: string;
  /** Measured points that sit alone between gaps and need a visible dot. */
  singles: PlotPoint[];
  peak: number | null;
  ceiling: number;
  from: number;
  to: number;
}

/**
 * Lays out a time series in a `width × height` box (y grows downward; `top`
 * leaves headroom). Missing values are gaps, never zeros.
 */
export function trendGeometry(input: TrendInput[], { width = 1000, height = 100, top = 6, maxGapMs = Infinity } = {}): TrendGeometry {
  const times = input.filter((point) => Number.isFinite(point.at)).map((point) => point.at);
  const from = times.length ? Math.min(...times) : 0;
  const to = times.length ? Math.max(...times) : 0;
  const values = input.flatMap((point) => Number.isFinite(point.at) && point.value != null && Number.isFinite(point.value) ? [point.value] : []);
  const peak = values.length ? Math.max(...values) : null;
  const ceiling = niceCeiling(peak ?? 0);
  const span = to - from;
  const points: PlotPoint[] = [];
  const segments: PlotPoint[][] = [];
  let current: PlotPoint[] = [];
  let previous: TrendInput | undefined;
  input.forEach((point, index) => {
    if (!Number.isFinite(point.at) || point.value == null || !Number.isFinite(point.value)) {
      previous = undefined;
      if (current.length) segments.push(current);
      current = [];
      return;
    }
    if (previous && (point.at - previous.at > maxGapMs || point.at < previous.at)) {
      segments.push(current);
      current = [];
    }
    const plotted = {
      x: span > 0 ? (width * (point.at - from)) / span : width / 2,
      y: height - ((height - top) * Math.max(0, point.value)) / ceiling,
      index,
    };
    points.push(plotted);
    current.push(plotted);
    previous = point;
  });
  if (current.length) segments.push(current);
  return {
    points,
    segments,
    line: segments.map(smoothPath).filter(Boolean).join(' '),
    area: segments.map((segment) => areaPath(segment, height)).filter(Boolean).join(' '),
    singles: segments.filter((segment) => segment.length === 1).map((segment) => segment[0]!),
    peak,
    ceiling,
    from,
    to,
  };
}

/** The plotted point horizontally closest to `x`, or undefined when none. */
export function nearestPoint(points: PlotPoint[], x: number): PlotPoint | undefined {
  let best: PlotPoint | undefined;
  for (const point of points) if (!best || Math.abs(point.x - x) < Math.abs(best.x - x)) best = point;
  return best;
}

/** Bar fill as a 0..1 scale of the largest value; missing values draw nothing. */
export function barScale(value: number | null, max: number): number {
  return value == null || !(max > 0) ? 0 : Math.min(1, Math.max(0, value / max));
}
