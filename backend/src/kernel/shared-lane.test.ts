import { describe, expect, it } from 'vitest';
import { createSharedLane } from './shared-lane.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('createSharedLane', () => {
  it('shares one width across batches and starts tasks in arrival order', async () => {
    const lane = createSharedLane();
    const started: string[] = [];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const task = (id: string) => () => {
      started.push(id);
      const gate = deferred();
      gates.set(id, gate);
      return gate.promise.then(() => id);
    };
    const width = () => 2;
    const first = ['a1', 'a2', 'a3'].map((id) => lane.run(width, task(id)));
    const second = ['b1'].map((id) => lane.run(width, task(id)));
    await flush();
    expect(started).toEqual(['a1', 'a2']);
    expect(lane.stats()).toEqual({ active: 2, waiting: 2 });
    gates.get('a1')!.resolve();
    await flush();
    expect(started).toEqual(['a1', 'a2', 'a3']);
    gates.get('a2')!.resolve();
    await flush();
    expect(started).toEqual(['a1', 'a2', 'a3', 'b1']);
    gates.get('a3')!.resolve();
    gates.get('b1')!.resolve();
    await expect(Promise.all([...first, ...second])).resolves.toEqual(['a1', 'a2', 'a3', 'b1']);
    expect(lane.stats()).toEqual({ active: 0, waiting: 0 });
  });

  it('never starts a cancelled wait, rejects an already-aborted request and passes task failures through', async () => {
    const lane = createSharedLane();
    const hold = deferred();
    const busy = lane.run(() => 0, () => hold.promise);
    const controller = new AbortController();
    let ran = false;
    const queued = lane.run(() => 1, async () => { ran = true; }, controller.signal);
    controller.abort(new Error('stop'));
    await expect(queued).rejects.toThrow('stop');
    controller.abort();
    await expect(lane.run(() => 1, async () => undefined, controller.signal)).rejects.toThrow('stop');
    hold.resolve();
    await busy;
    await flush();
    expect(ran).toBe(false);
    await expect(lane.run(() => 1, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(lane.stats().active).toBe(0);
  });
});
