import { describe, expect, it } from 'vitest';
import type { ConfigValue, MetaSessionTurn } from './types.js';
import {
  formatClock,
  formatDuration,
  formatTokens,
  poolLimits,
  poolLimitsError,
  purposeLabel,
  readWarmPool,
  savedWarmPool,
  sessionSeq,
  turnWork,
} from './metasession-format.js';

function turn(overrides: Partial<MetaSessionTurn> = {}): MetaSessionTurn {
  return {
    at: 0,
    purpose: 'general',
    inputTokens: 0,
    outputTokens: 0,
    ...overrides,
  };
}

describe('readWarmPool', () => {
  it('rejects null and non-object values', () => {
    expect(readWarmPool(null)).toBeNull();
    expect(readWarmPool('nope' as ConfigValue)).toBeNull();
  });

  it('rejects objects missing a boolean enabled or a numeric size', () => {
    expect(readWarmPool({ size: 2 } as unknown as ConfigValue)).toBeNull();
    expect(
      readWarmPool({ enabled: true } as unknown as ConfigValue),
    ).toBeNull();
  });

  it('returns the config when well-formed', () => {
    const value = { enabled: true, size: 2 } as unknown as ConfigValue;
    expect(readWarmPool(value)).toEqual({ enabled: true, size: 2 });
  });
});

describe('savedWarmPool', () => {
  const running = {
    enabled: true,
    executable: 'copilot',
    size: 5,
  } as unknown as ConfigValue;

  it('shows the stored size rather than the one the backend booted with', () => {
    // The regression: the running config never moves when an override is
    // saved, so reading it alone made every saved edit look reverted.
    const saved = savedWarmPool(running, {
      enabled: true,
      size: 9,
    } as unknown as ConfigValue);
    expect(saved?.size).toBe(9);
    // Untouched keys still track the running config.
    expect(saved?.executable).toBe('copilot');
  });

  it('falls back to the running config when nothing is stored', () => {
    expect(savedWarmPool(running, null)?.size).toBe(5);
  });

  it('lets a stored value override the running one wholesale', () => {
    const saved = savedWarmPool(running, {
      enabled: false,
      size: 1,
    } as unknown as ConfigValue);
    expect(saved?.enabled).toBe(false);
    expect(saved?.size).toBe(1);
  });

  it('is null when neither source is usable', () => {
    expect(savedWarmPool(null, null)).toBeNull();
    expect(savedWarmPool('nope' as ConfigValue, 'nope' as ConfigValue)).toBeNull();
  });
});

describe('sessionSeq', () => {
  it('reads the trailing number of a prefixed id', () => {
    expect(sessionSeq('meta-12')).toBe(12);
  });

  it('falls back to 0 when there is no number', () => {
    expect(sessionSeq('meta-')).toBe(0);
  });
});

describe('formatDuration', () => {
  it.each([
    [500, '0s'],
    [5000, '5s'],
    [65000, '1m 5s'],
    [3661000, '1h 1m 1s'],
  ])('formats %ims as "%s"', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe('formatClock / formatTokens', () => {
  it('renders a clock string for an epoch time', () => {
    expect(typeof formatClock(0)).toBe('string');
    expect(formatClock(0).length).toBeGreaterThan(0);
  });

  it('formats token counts with grouping', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(1234)).toMatch(/1.?234/);
  });
});

describe('purposeLabel / turnWork', () => {
  it('labels a known purpose and passes through an unknown one', () => {
    expect(purposeLabel('general')).toBe('General');
    expect(purposeLabel('mystery')).toBe('mystery');
  });

  it('prefers a turn label and falls back to the purpose label', () => {
    expect(turnWork(turn({ label: 'Repository analysis' }))).toBe(
      'Repository analysis',
    );
    expect(turnWork(turn({ purpose: 'general' }))).toBe('General');
  });
});

describe('pool limits', () => {
  it('fills backend defaults and validates edited limits', () => {
    expect(poolLimits({ enabled: true, size: 1 })).toEqual({ reservedSize: 2, sessionMemoryMb: 400 });
    expect(poolLimits({ enabled: true, size: 1, reservedSize: 0, sessionMemoryMb: 600 })).toEqual({ reservedSize: 0, sessionMemoryMb: 600 });
    expect(poolLimitsError(0, 64)).toBeNull();
    expect(poolLimitsError(4, 8192)).toBeNull();
    expect(poolLimitsError(-1, 400)).toMatch(/IDE pool sessions/);
    expect(poolLimitsError(1.5, 400)).toMatch(/IDE pool sessions/);
    expect(poolLimitsError(2, 63)).toMatch(/Memory per session/);
    expect(poolLimitsError(2, 8193)).toMatch(/Memory per session/);
    expect(poolLimitsError(2, Number.NaN)).toMatch(/Memory per session/);
  });
});