import { describe, expect, it } from 'vitest';
import {
  areaPath,
  barScale,
  easeOutCubic,
  formatChartDate,
  formatChartRange,
  formatCompact,
  formatCount,
  nearestPoint,
  niceCeiling,
  smoothPath,
  trendGeometry,
} from './usage-chart.js';

describe('usage chart formatting', () => {
  it('compacts large numbers and promotes values that round up to the next unit', () => {
    expect(formatCompact(12.5)).toBe('12.5');
    expect(formatCompact(1000)).toBe('1K');
    expect(formatCompact(129_434)).toBe('129.4K');
    expect(formatCompact(-671_092_248)).toBe('-671.1M');
    expect(formatCompact(999_960)).toBe('1M');
    expect(formatCompact(2.5e9)).toBe('2.5B');
    expect(formatCompact(999.96e12)).toBe('1000T');
    expect(formatCompact(5e15)).toBe('5000T');
  });

  it('keeps small counts exact and compacts above the threshold', () => {
    expect(formatCount(4000)).toBe('4,000');
    expect(formatCount(2.6)).toBe('3');
    expect(formatCount(671_092_248)).toBe('671.1M');
    expect(formatCount(1500, 1000)).toBe('1.5K');
  });

  it('formats UTC dates, times and ranges', () => {
    const at = Date.parse('2026-12-03T00:15:36.885Z');
    expect(formatChartDate(at)).toBe('Dec 3');
    expect(formatChartDate(at, true)).toBe('Dec 3, 00:15');
    expect(formatChartDate(Number.NaN)).toBe('Unknown time');
    expect(formatChartRange(at, Date.parse('2026-12-18T12:22:54Z'))).toBe('Dec 3 – Dec 18');
    expect(formatChartRange(at, at + 1000)).toBe('Dec 3');
  });
});

describe('usage chart geometry', () => {
  it('eases and rounds axis ceilings', () => {
    expect(easeOutCubic(-1)).toBe(0);
    expect(easeOutCubic(0.5)).toBe(0.875);
    expect(easeOutCubic(2)).toBe(1);
    expect([0, Number.NaN, Infinity, 0.7, 1, 1.2, 2.2, 3, 7, 129_434].map(niceCeiling))
      .toEqual([1, 1, 1, 1, 1, 2, 2.5, 5, 10, 200_000]);
  });

  it('draws monotone curves that flatten at extremes and tolerate duplicate x', () => {
    expect(smoothPath([])).toBe('');
    expect(smoothPath([{ x: 1, y: 2, index: 0 }])).toBe('M1,2');
    const peak = smoothPath([{ x: 0, y: 10, index: 0 }, { x: 10, y: 0, index: 1 }, { x: 20, y: 10, index: 2 }]);
    expect(peak).toBe('M0,10 C3.33,6.67 6.67,0 10,0 C13.33,0 16.67,6.67 20,10');
    const rising = smoothPath([{ x: 0, y: 30, index: 0 }, { x: 0, y: 20, index: 1 }, { x: 10, y: 0, index: 2 }]);
    expect(rising).toContain('M0,30');
    expect(smoothPath([{ x: 0, y: 9, index: 0 }, { x: 10, y: 6, index: 1 }, { x: 20, y: 0, index: 2 }])).toContain('C');
    expect(areaPath([{ x: 0, y: 1, index: 0 }], 100)).toBe('');
    expect(areaPath([{ x: 0, y: 1, index: 0 }, { x: 5, y: 1, index: 1 }], 100)).toBe('M0,1 C1.67,1 3.33,1 5,1 L5,100 L0,100 Z');
  });

  it('splits runs at missing values, time reversals and long gaps without plotting zeros', () => {
    const geometry = trendGeometry([
      { at: 0, value: 1 },
      { at: 10, value: 2 },
      { at: 20, value: null },
      { at: 30, value: 4 },
      { at: Number.NaN, value: 1 },
      { at: 40, value: Number.NaN },
      { at: 50, value: 2 },
      { at: 45, value: 3 },
      { at: 100, value: 1 },
    ], { width: 100, height: 100, top: 0, maxGapMs: 20 });
    expect(geometry.points.map((point) => point.index)).toEqual([0, 1, 3, 6, 7, 8]);
    expect(geometry.segments.map((segment) => segment.map((point) => point.index))).toEqual([[0, 1], [3], [6], [7], [8]]);
    expect(geometry.singles.map((point) => point.index)).toEqual([3, 6, 7, 8]);
    expect(geometry.peak).toBe(4);
    expect(geometry.ceiling).toBe(5);
    expect([geometry.from, geometry.to]).toEqual([0, 100]);
    expect(geometry.points[0]).toEqual({ x: 0, y: 80, index: 0 });
    expect(geometry.area.split('Z')).toHaveLength(2);
  });

  it('centres a lone sample and reports nothing measured for empty input', () => {
    expect(trendGeometry([{ at: 5, value: 3 }]).points[0]).toMatchObject({ x: 500 });
    const empty = trendGeometry([]);
    expect([empty.peak, empty.ceiling, empty.line, empty.from, empty.to]).toEqual([null, 1, '', 0, 0]);
  });

  it('finds the nearest point and scales bars', () => {
    const points = [{ x: 0, y: 0, index: 0 }, { x: 50, y: 0, index: 1 }, { x: 100, y: 0, index: 2 }];
    expect(nearestPoint(points, 60)?.index).toBe(1);
    expect(nearestPoint(points, 90)?.index).toBe(2);
    expect(nearestPoint([], 10)).toBeUndefined();
    expect([barScale(null, 10), barScale(5, 0), barScale(5, 10), barScale(20, 10), barScale(-1, 10)]).toEqual([0, 0, 0.5, 1, 0]);
  });
});
