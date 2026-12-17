import { describe, expect, it } from 'vitest';
import { createRequestLane } from './request-lane.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('request lane', () => {
  it('runs at most `limit` tasks at once and starts waiters FIFO as slots free', async () => {
    const lane = createRequestLane(2);
    const gates = [deferred<number>(), deferred<number>(), deferred<number>(), deferred<number>()];
    const started: number[] = [];
    const runs = gates.map((gate, index) => lane.run(() => { started.push(index); return gate.promise; }));
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    expect(lane.stats()).toEqual({ active: 2, waiting: 2, limit: 2 });
    gates[1].resolve(1);
    await runs[1];
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);
    gates[0].resolve(0);
    gates[2].resolve(2);
    await Promise.all([runs[0], runs[2]]);
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 3]);
    gates[3].resolve(3);
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3]);
    expect(lane.stats()).toEqual({ active: 0, waiting: 0, limit: 2 });
  });

  it('frees the slot when a task fails', async () => {
    const lane = createRequestLane(1);
    await expect(lane.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(lane.run(async () => 'ok')).resolves.toBe('ok');
  });

  it('never starts a task whose signal aborted before or while waiting', async () => {
    const lane = createRequestLane(1);
    const pre = new AbortController();
    pre.abort(new Error('gone'));
    let ran = false;
    await expect(lane.run(async () => { ran = true; }, pre.signal)).rejects.toThrow('gone');
    const blocker = deferred<void>();
    const holding = lane.run(() => blocker.promise);
    const waiting = new AbortController();
    const queued = lane.run(async () => { ran = true; }, waiting.signal);
    const behind = lane.run(async () => 'behind');
    expect(lane.stats().waiting).toBe(2);
    waiting.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(lane.stats().waiting).toBe(1);
    blocker.resolve();
    await holding;
    await expect(behind).resolves.toBe('behind');
    expect(ran).toBe(false);
  });

  it('starts a waiter that has a signal once a slot frees', async () => {
    const lane = createRequestLane(1);
    const blocker = deferred<void>();
    const holding = lane.run(() => blocker.promise);
    const queued = lane.run(async () => 'started', new AbortController().signal);
    blocker.resolve();
    await holding;
    await expect(queued).resolves.toBe('started');
  });
});
