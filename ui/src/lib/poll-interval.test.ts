import { describe, expect, it } from 'vitest';
import { clampPollMs, MIN_POLL_MS } from './poll-interval.js';

describe('clampPollMs', () => {
  it('falls back for missing or non-finite values and never polls faster than the minimum', () => {
    expect(clampPollMs(undefined, 3_000)).toBe(3_000);
    expect(clampPollMs(Number.NaN, 3_000)).toBe(3_000);
    expect(clampPollMs('5000', 3_000)).toBe(3_000);
    expect(clampPollMs(0, 3_000)).toBe(MIN_POLL_MS);
    expect(clampPollMs(-5, 3_000)).toBe(MIN_POLL_MS);
    expect(clampPollMs(undefined, Number.NaN)).toBe(MIN_POLL_MS);
    expect(clampPollMs(2_500, 3_000)).toBe(2_500);
    expect(clampPollMs(120_000, 3_000, 60_000)).toBe(60_000);
  });
});
