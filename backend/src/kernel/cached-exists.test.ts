import { describe, expect, it, vi } from 'vitest';
import { createCachedExists, createTtlMemo } from './cached-exists.js';
import { executableCandidates, resolveExecutable } from '../terminal/executable-resolver.js';

describe('cached executable existence checks', () => {
  it('serves an expired result while re-checking asynchronously, once per key', async () => {
    let now = 0;
    let installed = false;
    const exists = vi.fn(() => installed);
    let finish!: (value: boolean) => void;
    const existsAsync = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const check = createCachedExists({ exists, existsAsync, now: () => now, ttlMs: 1_000 });
    expect(check('copilot')).toBe(false);
    now = 2_000;
    installed = true;
    expect([check('copilot'), check('copilot')]).toEqual([false, false]);
    expect(exists).toHaveBeenCalledOnce();
    expect(existsAsync).toHaveBeenCalledOnce();
    finish(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(check('copilot')).toBe(true);
    now = 4_000;
    check('copilot');
    check.clear();
    finish(false);
    await new Promise((resolve) => setImmediate(resolve));
    // A refresh that lands after clear() must not resurrect the forgotten entry.
    expect(check('copilot')).toBe(true);
    expect(exists).toHaveBeenCalledTimes(2);
  });

  it('keeps the last result when an asynchronous re-check fails', async () => {
    let now = 0;
    const existsAsync = vi.fn(() => Promise.reject(new Error('io')));
    const check = createCachedExists({ exists: () => true, existsAsync, now: () => now, ttlMs: 1_000 });
    check('agency');
    now = 2_000;
    expect(check('agency')).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(check('agency')).toBe(true);
    expect(existsAsync).toHaveBeenCalledTimes(2);
  });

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
  it('prewarms never-seen keys asynchronously so later sync reads never probe on the caller', async () => {
    let now = 0;
    const exists = vi.fn(() => { throw new Error('synchronous probe on the request thread'); });
    let finish!: (value: boolean) => void;
    const existsAsync = vi.fn((path: string) => path === 'slow'
      ? new Promise<boolean>((resolve) => { finish = resolve; }) : Promise.resolve(path === 'a'));
    const check = createCachedExists({ exists, existsAsync, now: () => now, ttlMs: 1_000 });
    const ready = check.prewarm(['a', 'b', 'a', 'slow']);
    const again = check.prewarm(['slow']);
    finish(true);
    await Promise.all([ready, again]);
    expect(existsAsync).toHaveBeenCalledTimes(3);
    expect([check('a'), check('b'), check('slow')]).toEqual([true, false, true]);
    // Warm keys resolve without awaiting IO; stale ones revalidate in the background.
    now = 2_000;
    await check.prewarm(['a']);
    expect(existsAsync).toHaveBeenCalledTimes(4);
    expect(exists).not.toHaveBeenCalled();
  });
  it('keeps a value read synchronously during a prewarm and tolerates failed probes', async () => {
    let finish!: (value: boolean) => void;
    const check = createCachedExists({
      exists: () => false, now: () => 0, ttlMs: 1_000,
      existsAsync: (path) => path === 'bad' ? Promise.reject(new Error('EIO')) : new Promise((resolve) => { finish = resolve; }),
    });
    const ready = check.prewarm(['x', 'bad']);
    expect(check('x')).toBe(false);
    finish(true);
    await ready;
    expect(check('x')).toBe(false);
    expect(check('bad')).toBe(false);
  });
  it('prewarms a memo without async revalidation by computing off the caller', async () => {
    const compute = vi.fn((key: string) => key.length);
    const memo = createTtlMemo(compute, { now: () => 5_000, ttlMs: 1_000 });
    const ready = memo.prewarm(['abc']);
    expect(compute).not.toHaveBeenCalled();
    await ready;
    expect(memo('abc')).toBe(3);
    await memo.prewarm(['abc']);
    expect(compute).toHaveBeenCalledOnce();
  });
  it('lists the exact candidates the resolver probes, in order', () => {
    const deps = { pathEnv: 'C:\\a;C:\\b', pathExt: '.EXE;.CMD', isWindows: true };
    expect(executableCandidates('copilot', deps)).toEqual([
      'C:\\a\\copilot.EXE', 'C:\\a\\copilot.CMD', 'C:\\a\\copilot',
      'C:\\b\\copilot.EXE', 'C:\\b\\copilot.CMD', 'C:\\b\\copilot',
    ]);
    expect(executableCandidates('/usr/bin/gh', { isWindows: false })).toEqual(['/usr/bin/gh']);
    const probed: string[] = [];
    resolveExecutable('copilot', { ...deps, fileExists: (path) => { probed.push(path); return false; } });
    expect(probed).toEqual(executableCandidates('copilot', deps));
  });
});