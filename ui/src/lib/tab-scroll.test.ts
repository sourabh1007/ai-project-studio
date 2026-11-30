import { describe, expect, it } from 'vitest';
import { tabScrollDelta } from './tab-scroll.js';

describe('tabScrollDelta', () => {
  const strip = { left: 100, right: 600 };

  it('leaves a fully visible tab alone', () => {
    expect(tabScrollDelta(strip, { left: 200, right: 400 })).toBe(0);
  });

  it('scrolls left or right just enough to show a clipped tab with a margin', () => {
    expect(tabScrollDelta(strip, { left: 80, right: 280 })).toBe(-44);
    expect(tabScrollDelta(strip, { left: 500, right: 700 })).toBe(124);
    expect(tabScrollDelta(strip, { left: 900, right: 1100 }, 0)).toBe(500);
  });

  it('aligns the start of a tab wider than the strip', () => {
    expect(tabScrollDelta(strip, { left: 300, right: 900 })).toBe(176);
  });
});
