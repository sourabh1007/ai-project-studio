import { describe, expect, it } from 'vitest';
import { createAutoEffortFallback } from './auto-effort-fallback.js';

describe('createAutoEffortFallback', () => {
  it('turns on once the CLI rejects a reasoning effort on auto, and only for auto', () => {
    const fallback = createAutoEffortFallback();
    expect(fallback.args('auto')).toEqual([]);
    expect(fallback.observe('ACP error: initialize timed out')).toBe(false);
    expect(fallback.active).toBe(false);
    expect(fallback.observe('session construction failed: Reasoning effort is not supported when using the "auto" model.')).toBe(true);
    expect(fallback.observe('Reasoning effort is not supported when using the auto model')).toBe(false);
    expect(fallback.active).toBe(true);
    expect(fallback.args('auto')).toEqual(['--reasoning-effort', 'none']);
    expect(fallback.args('gpt-5')).toEqual([]);
  });
});