import { describe, expect, it } from 'vitest';
import { createAutoEffortFallback } from './auto-effort-fallback.js';

const refusal = 'session construction failed: Reasoning effort is not supported when using the "auto" model.';

describe('createAutoEffortFallback', () => {
  it('first adds --reasoning-effort none, then drops the auto model if it is still refused', () => {
    let time = 0;
    const fallback = createAutoEffortFallback(() => time);
    expect(fallback.args('auto')).toEqual([]);
    expect(fallback.model('auto')).toBe('auto');
    expect(fallback.observe('ACP error: initialize timed out')).toBe(false);
    expect(fallback.observe(refusal)).toBe(true);
    expect(fallback.step).toBe(1);
    expect(fallback.args('auto')).toEqual(['--reasoning-effort', 'none']);
    expect(fallback.args('gpt-5')).toEqual([]);
    expect(fallback.model('auto')).toBe('auto');
    // Late errors from sessions started before step 1 do not escalate.
    time = 29_999;
    expect(fallback.observe(refusal)).toBe(false);
    time = 30_000;
    expect(fallback.observe(refusal)).toBe(true);
    expect(fallback.step).toBe(2);
    expect(fallback.args('auto')).toEqual([]);
    expect(fallback.model('auto')).toBe('');
    expect(fallback.model('gpt-5')).toBe('gpt-5');
    expect(fallback.observe(refusal)).toBe(false);
  });

  it('uses the real clock by default', () => {
    expect(createAutoEffortFallback().observe(refusal)).toBe(true);
  });
});