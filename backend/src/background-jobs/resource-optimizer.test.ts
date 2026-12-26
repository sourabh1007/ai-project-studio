import { describe, expect, it, vi } from 'vitest';
import type { ResourceSnapshot } from '../resource-pressure/resource-pressure.js';
import { createResourceOptimizer } from './resource-optimizer.js';

type Session = { state: string; startedAt: number; lastActiveAt: number | null; retiring?: boolean };
/** Fake `MetaSessionPool.counts()`: busy derives from the sessions, waiting is set by the test. */
const counts = (size: number, sessions: Session[], waiting = 0) =>
  ({ size, sessions, busy: sessions.filter((session) => session.state === 'busy').length, waiting });

describe('safe automatic resource optimization', () => {
  it('does not undo a manual pool resize or restore removed pools between maintenance passes', () => {
    let size = 2; let present = true;
    const pool = { counts: () => counts(size, Array.from({ length: size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 }))),
      resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => 100, idleWorkerMs: 1, resources: () => ({ status: 'pressure', reasons: ['low-memory'] }) as ResourceSnapshot,
      pools: () => present ? [pool] : [], clearUnusedCaches: vi.fn(),
    });
    optimizer.run(); expect(size).toBe(1);
    size = 4;
    expect(optimizer.restorableSize(pool)).toBe(4);
    optimizer.demand(); expect(size).toBe(4);
    optimizer.run(); expect(size).toBe(1);
    present = false; optimizer.demand(); expect(size).toBe(1);
    present = true; size = 2; optimizer.run(); size = 7; optimizer.run(); expect(size).toBe(1);
    optimizer.forget(pool); optimizer.demand(); expect(size).toBe(1);
  });
  it('only retires stale idle workers, never busy, warming or retiring workers, and restores capacity on demand', () => {
    let now = 0;
    let status: ResourceSnapshot['status'] = 'normal';
    const idle = { state: 'idle', startedAt: 0, lastActiveAt: null };
    let waiting = 0;
    const pool = {
      counts: () => counts(size, sessions, waiting),
      resize: vi.fn((next: number) => { size = next; }),
    };
    let size = 5;
    let sessions: Session[] = [idle, { ...idle, state: 'busy' }, { ...idle, state: 'warming' }, { ...idle, retiring: true }, { ...idle, lastActiveAt: 90 }];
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
    waiting = 4;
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
    let waiting = 0;
    const pool = { counts: () => counts(size, sessions, waiting), resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => 1, idleWorkerMs: 100, resources: () => ({ status: state, reasons: [reason] }) as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    optimizer.run(); expect(pool.resize).toHaveBeenLastCalledWith(1);
    sessions.length = 0;
    optimizer.demand(); expect(size).toBe(1);
    state = 'normal'; waiting = 2; optimizer.demand(); expect(size).toBe(3);
  });
  it('restores at least one requested worker under pressure and never diagnoses unknown measurements as pressure', () => {
    let size = 1;
    let state: ResourceSnapshot['status'] = 'pressure';
    const sessions: Session[] = [{ state: 'idle', startedAt: 0, lastActiveAt: null }];
    const pool = { counts: () => counts(size, sessions), resize: (next: number) => { size = next; } };
    const optimizer = createResourceOptimizer({
      now: () => 0, idleWorkerMs: 100, resources: () => ({ status: state, reasons: ['low-memory'] }) as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    optimizer.run(); expect(size).toBe(1);
    sessions.length = 0;
    optimizer.demand(); expect(size).toBe(1);
    state = 'unknown'; sessions.push({ state: 'idle', startedAt: 0, lastActiveAt: null });
    optimizer.run(); expect(size).toBe(1);
  });
  it('sheds one warm metasession per memory check down to one, then restores the saved size after recovery', () => {
    let size = 4;
    let low = true;
    let waiting = 0;
    const pool = {
      counts: () => counts(size, Array.from({ length: size }, (_, index) => ({
        state: index === 0 ? 'busy' : 'idle', startedAt: 0, lastActiveAt: 0,
      })), waiting),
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
    waiting = 2;
    optimizer.demand();
    expect(size).toBe(4);
  });
  it('restores only the requested lane, leaving other released pools idle', () => {
    let now = 0;
    const make = (lane: 'ide' | 'agent') => {
      const pool = {
        lane, size: 2,
        counts: () => counts(pool.size, Array.from({ length: pool.size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })), 1),
        resize: vi.fn((next: number) => { pool.size = next; }),
      };
      return pool;
    };
    const agent = make('agent');
    const unlabeled = { ...make('agent'), lane: undefined };
    unlabeled.counts = () => counts(unlabeled.size, Array.from({ length: unlabeled.size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })), 1);
    unlabeled.resize = vi.fn((next: number) => { unlabeled.size = next; });
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [agent, unlabeled], clearUnusedCaches: vi.fn(),
    });
    now = 1_000;
    optimizer.run();
    expect([agent.size, unlabeled.size]).toEqual([1, 1]);
    optimizer.demand('ide');
    expect([agent.size, unlabeled.size]).toEqual([1, 1]);
    optimizer.demand('agent');
    expect([agent.size, unlabeled.size]).toEqual([2, 2]);
  });
  it('never retires the IDE reserve for idling and sheds agent sessions before it', () => {
    const make = (lane: 'ide' | 'agent', start: number) => {
      const pool = {
        lane, size: start,
        counts: () => counts(pool.size, Array.from({ length: pool.size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 }))),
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
    expect(agent.size).toBe(1);
    agent.size = 3;
    optimizer.shed();
    expect([ide.size, agent.size]).toEqual([2, 2]);
    optimizer.shed();
    optimizer.shed();
    expect([ide.size, agent.size]).toEqual([1, 1]);
  });
  it('releases stale agent spares while only IDE jobs arrive, keeping one spare beyond recent agent work', () => {
    let now = 0;
    let size = 3;
    const sessions: Session[] = [{ state: 'busy', startedAt: 0, lastActiveAt: 0 },
      { state: 'idle', startedAt: 0, lastActiveAt: 0 }, { state: 'idle', startedAt: 0, lastActiveAt: 0 }];
    const pool = { lane: 'agent' as const, counts: () => counts(size, sessions),
      resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    now = 60; optimizer.demand('ide');
    now = 120; optimizer.demand('ide');
    optimizer.run();
    expect(size).toBe(1);
    size = 3; optimizer.forget(pool);
    now = 200; optimizer.demand('agent');
    optimizer.run();
    expect(size).toBe(2);
  });
  it('restores released capacity in proportion to demand, capped at the saved target', () => {
    let now = 0;
    let size = 5;
    let sessions: Session[] = Array.from({ length: 5 }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 }));
    let waiting = 0;
    const pool = { lane: 'agent' as const, counts: () => counts(size, sessions, waiting),
      resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    now = 1_000; optimizer.run();
    expect(size).toBe(1);
    expect(optimizer.restorableSize(pool)).toBe(5);
    sessions = [{ state: 'idle', startedAt: 0, lastActiveAt: 0 }];
    // One request on the one warm worker: nothing to boot.
    optimizer.demand('agent');
    expect(size).toBe(1);
    sessions = [{ state: 'busy', startedAt: 0, lastActiveAt: 0 }];
    optimizer.demand('agent');
    expect(size).toBe(2);
    waiting = 2;
    optimizer.demand('agent');
    expect(size).toBe(4);
    waiting = 9;
    optimizer.demand('agent');
    expect(size).toBe(5);
    expect(optimizer.restorableSize(pool)).toBe(5);
    pool.resize.mockClear();
    optimizer.demand('agent');
    expect(pool.resize).not.toHaveBeenCalled();
  });
  it('restores a user resize made during a crunch and does nothing when memory is not measured', () => {
    let size = 3;
    let waiting = 0;
    const pool = {
      counts: () => counts(size, Array.from({ length: size }, () => ({ state: 'idle', startedAt: 0, lastActiveAt: 0 })), waiting),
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
    low = false; waiting = 5; optimizer.demand(); expect(size).toBe(6);
    const unmeasured = createResourceOptimizer({
      now: () => 0, idleWorkerMs: 100, resources: () => ({ status: 'normal', reasons: [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    expect(unmeasured.shed()).toBe(false);
    expect(size).toBe(6);
  });
  it('keeps a pinned run width through idle retirement, restores it on pin, and drops expired pins', () => {
    let now = 1_000;
    let size = 4;
    let status: ResourceSnapshot['status'] = 'normal';
    const stale = { state: 'idle', startedAt: 0, lastActiveAt: 0 };
    const pool = { lane: 'agent' as const, counts: () => counts(size, Array.from({ length: size }, () => stale)),
      resize: vi.fn((next: number) => { size = next; }) };
    const optimizer = createResourceOptimizer({
      now: () => now, idleWorkerMs: 100, resources: () => ({ status, reasons: status === 'pressure' ? ['low-memory'] : [] }) as unknown as ResourceSnapshot,
      pools: () => [pool], clearUnusedCaches: vi.fn(),
    });
    const releaseIde = optimizer.pin('ide', 4, 5_000);
    const release = optimizer.pin('agent', 3, 2_000);
    optimizer.run();
    expect(size).toBe(3);
    release();
    optimizer.run();
    expect(size).toBe(1);
    const again = optimizer.pin('agent', 3, 2_000);
    expect(size).toBe(3);
    status = 'pressure';
    optimizer.run();
    expect(size).toBe(1);
    status = 'normal';
    again();
    optimizer.pin('agent', 4, 1_500);
    expect(size).toBe(4);
    now = 1_600;
    optimizer.run();
    expect(size).toBe(1);
    releaseIde();
  });
});
