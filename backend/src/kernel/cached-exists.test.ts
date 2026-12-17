import { describe, expect, it, vi } from 'vitest';
import { createCachedExists } from './cached-exists.js';
import { resolveExecutable } from '../terminal/executable-resolver.js';

describe('cached executable existence checks', () => {
  it('reuses results within the TTL, rechecks after it, and can be cleared', () => {
    let now = 0;
    const exists = vi.fn((path: string) => path === 'a');
    const check = createCachedExists({ exists, now: () => now, ttlMs: 1_000 });
    expect([check('a'), check('a'), check('b'), check('b')]).toEqual([true, true, false, false]);
    expect(exists).toHaveBeenCalledTimes(2);
    now = 1_000;
    check('a');
    expect(exists).toHaveBeenCalledTimes(3);
    check.clear();
    check('a');
    expect(exists).toHaveBeenCalledTimes(4);
  });

  it('bounds memory by dropping the oldest path', () => {
    const exists = vi.fn(() => true);
    const check = createCachedExists({ exists, now: () => 0, ttlMs: 1_000, maxEntries: 2 });
    check('a'); check('b'); check('c');
    check('b'); check('c');
    expect(exists).toHaveBeenCalledTimes(3);
    check('a');
    expect(exists).toHaveBeenCalledTimes(4);
    const unbounded = createCachedExists({ exists, now: () => 0, ttlMs: 1_000 });
    unbounded('x');
    expect(unbounded('x')).toBe(true);
  });

  it('turns a repeated PATH scan for a missing CLI into a single pass', () => {
    const exists = vi.fn(() => false);
    const check = createCachedExists({ exists, now: () => 0, ttlMs: 30_000 });
    const deps = { fileExists: check, isWindows: true, pathEnv: 'C:\\a;C:\\b;C:\\c', pathExt: '.EXE;.CMD' };
    for (let i = 0; i < 20; i += 1) expect(resolveExecutable('claude', deps)).toBe('claude');
    expect(exists).toHaveBeenCalledTimes(9);
  });
});
