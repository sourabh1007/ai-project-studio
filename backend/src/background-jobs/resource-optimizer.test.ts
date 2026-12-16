import { describe, expect, it, vi } from 'vitest';
import type { ResourceSnapshot } from '../resource-pressure/resource-pressure.js';
import { createResourceOptimizer } from './resource-optimizer.js';

describe('safe automatic resource optimization', () => {
  it('does not undo a manual pool resize or restore removed pools between maintenance passes', () => {
    let size = 2; let present = true;
    const pool = { stats: () => ({ size, sessions: Array.from({ length: size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })) }),
      resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => 100, idleWorkerMs: 1, resources: () => ({ status: 'pressure', reasons: ['low-memory'] }) as ResourceSnapshot,
      pools: () => present ? [pool] : [], clearUnusedCaches: vi.fn(),
    });
    optimizer.run(); expect(size).toBe(0);
    size = 4;
    optimizer.demand(); expect(size).toBe(4);
    optimizer.run(); expect(size).toBe(0);
    present = false; optimizer.demand(); expect(size).toBe(0);
    present = true; size = 2; optimizer.run(); size = 7; optimizer.run(); expect(size).toBe(0);
    optimizer.forget(pool); optimizer.demand(); expect(size).toBe(0);
  });
  it('only retires stale idle workers, never busy, warming or retiring workers, and restores capacity on demand', () => {
    let now = 0;
    let status: ResourceSnapshot['status'] = 'normal';
    const idle = { state: 'idle', startedAt: 0, lastActiveAt: null };
    const pool = {
      stats: () => ({ size: size, sessions }),
      resize: vi.fn((next: number) => { size = next; }),
    };
    let size = 5;
    let sessions = [idle, { ...idle, state: 'busy' }, { ...idle, state: 'warming' }, { ...idle, retiring: true }, { ...idle, lastActiveAt: 90 }];
    const clearUnusedCaches = vi.fn();
    let present = true;
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status, reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => present ? [pool] : [], clearUnusedCaches,
    });
    optimizer.run(); expect(pool.resize).not.toHaveBeenCalled();
    now = 101; optimizer.run();
    expect(pool.resize).toHaveBeenLastCalledWith(3);
    sessions = [];
    optimizer.run();
    expect(clearUnusedCaches).toHaveBeenCalledTimes(3);
    optimizer.demand();
    expect(pool.resize).toHaveBeenLastCalledWith(5);
    expect(size).toBe(5);
    now = 1000; sessions = [idle]; optimizer.run();
    present = false; optimizer.run();
    pool.resize.mockClear(); optimizer.demand();
    expect(pool.resize).not.toHaveBeenCalled();
    status = 'unknown'; optimizer.demand();
  });
  it.each(['low-memory', 'high-cpu'] as const)('responds to measured %s without killing active work or filling spare capacity again', (reason) => {
    let state: ResourceSnapshot['status'] = 'pressure';
    let size = 3;
    const sessions = [{ state: 'idle', startedAt: 0, lastActiveAt: 0 }, { state: 'busy', startedAt: 0, lastActiveAt: 0 }];
    const pool = { stats: () => ({ size, sessions }), resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => 1, idleWorkerMs: 100, resources: () => ({ status: state, reasons: [reason] }) as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    optimizer.run(); expect(pool.resize).toHaveBeenLastCalledWith(1);
    sessions.length = 0;
    optimizer.demand(); expect(size).toBe(1);
    state = 'normal'; optimizer.demand(); expect(size).toBe(3);
  });
  it('restores at least one requested worker under pressure and never diagnoses unknown measurements as pressure', () => {
    let size = 1;
    let state: ResourceSnapshot['status'] = 'pressure';
    const sessions = [{ state: 'idle', startedAt: 0, lastActiveAt: null }];
    const pool = { stats: () => ({ size, sessions }), resize: (next: number) => { size = next; } };
    const optimizer = createResourceOptimizer({
      now: () => 0, idleWorkerMs: 100, resources: () => ({ status: state, reasons: ['low-memory'] }) as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    optimizer.run(); expect(size).toBe(0);
    sessions.length = 0;
    optimizer.demand(); expect(size).toBe(1);
    state = 'unknown'; sessions.push({ state: 'idle', startedAt: 0, lastActiveAt: null });
    optimizer.run(); expect(size).toBe(1);
  });
});
