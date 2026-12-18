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
  it('sheds one warm metasession per memory check down to one, then restores the saved size after recovery', () => {
    let size = 4;
    let low = true;
    const pool = {
      stats: () => ({ size, sessions: Array.from({ length: size }, (_, index) => ({
        state: index === 0 ? 'busy' : 'idle', startedAt: 0, lastActiveAt: 0,
      })) }),
      resize: vi.fn((next: number) => { size = next; }),
    };
    const onShed = vi.fn();
    const optimizer = createResourceOptimizer({
      now: () => 0, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(), onShed,
      memory: () => ({ freeMemoryMb: low ? 300 : 2000, minFreeMemoryMb: 768, low }),
    });
    expect(optimizer.shed()).toBe(true);
    expect(size).toBe(3);
    expect(onShed).toHaveBeenLastCalledWith({ freeMemoryMb: 300, minFreeMemoryMb: 768, from: 4, to: 3 });
    optimizer.shed(); optimizer.shed(); optimizer.shed();
    expect(size).toBe(1);
    expect(onShed).toHaveBeenCalledTimes(3);
    optimizer.demand();
    expect(size).toBe(1);
    low = false;
    expect(optimizer.shed()).toBe(false);
    optimizer.demand();
    expect(size).toBe(4);
  });
  it('restores only the requested lane, leaving other released pools idle', () => {
    let now = 0;
    const make = (lane: 'ide' | 'agent') => {
      const pool = {
        lane, size: 2,
        stats: () => ({ size: pool.size, sessions: Array.from({ length: pool.size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })) }),
        resize: vi.fn((next: number) => { pool.size = next; }),
      };
      return pool;
    };
    const agent = make('agent');
    const unlabeled = { ...make('agent'), lane: undefined };
    unlabeled.stats = () => ({ size: unlabeled.size, sessions: Array.from({ length: unlabeled.size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })) });
    unlabeled.resize = vi.fn((next: number) => { unlabeled.size = next; });
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [agent, unlabeled], clearUnusedCaches: vi.fn(),
    });
    now = 1_000;
    optimizer.run();
    expect([agent.size, unlabeled.size]).toEqual([0, 0]);
    optimizer.demand('ide');
    expect([agent.size, unlabeled.size]).toEqual([0, 0]);
    optimizer.demand('agent');
    expect([agent.size, unlabeled.size]).toEqual([2, 2]);
  });
  it('never retires the IDE reserve for idling and sheds agent sessions before it', () => {
    const make = (lane: 'ide' | 'agent', start: number) => {
      const pool = {
        lane, size: start,
        stats: () => ({ size: pool.size, sessions: Array.from({ length: pool.size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })) }),
        resize: vi.fn((next: number) => { pool.size = next; }),
      };
      return pool;
    };
    const ide = make('ide', 2);
    const agent = make('agent', 3);
    let now = 0;
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [ide, agent], clearUnusedCaches: vi.fn(),
      memory: () => ({ freeMemoryMb: 10, minFreeMemoryMb: 768, low: true }),
    });
    now = 1_000;
    optimizer.run();
    expect(ide.resize).not.toHaveBeenCalled();
    expect(agent.size).toBe(0);
    agent.size = 3;
    optimizer.shed();
    expect([ide.size, agent.size]).toEqual([2, 2]);
    optimizer.shed();
    optimizer.shed();
    expect([ide.size, agent.size]).toEqual([1, 1]);
  });
  it('restores a user resize made during a crunch and does nothing when memory is not measured', () => {
    let size = 3;
    const pool = {
      stats: () => ({ size, sessions: Array.from({ length: size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })) }),
      resize: vi.fn((next: number) => { size = next; }),
    };
    let low = true;
    const optimizer = createResourceOptimizer({
      now: () => 0, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
      memory: () => ({ freeMemoryMb: 10, minFreeMemoryMb: 768, low }),
    });
    optimizer.shed(); expect(size).toBe(2);
    size = 6;
    optimizer.shed(); expect(size).toBe(5);
    low = false; optimizer.demand(); expect(size).toBe(6);
    const unmeasured = createResourceOptimizer({
      now: () => 0, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    expect(unmeasured.shed()).toBe(false);
    expect(size).toBe(6);
  });
});
