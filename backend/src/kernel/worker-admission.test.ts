import { describe, expect, it, vi } from 'vitest';
import { createWorkerAdmission, WorkerMemoryError } from './worker-admission.js';

describe('worker admission', () => {
  it('caps live isolates across callers and hands slots over FIFO', async () => {
    const admission = createWorkerAdmission({ maxConcurrent: 1, minFreeMemoryMb: () => 0, freeMemoryMb: () => 1000 });
    const releaseFirst = await admission.acquire();
    const order: number[] = [];
    const second = admission.acquire().then((release) => { order.push(2); return release; });
    const third = admission.acquire().then((release) => { order.push(3); return release; });
    expect(admission.stats()).toEqual({ active: 1, waiting: 2, maxConcurrent: 1 });
    releaseFirst();
    releaseFirst();
    (await second)();
    (await third)();
    expect(order).toEqual([2, 3]);
    expect(admission.stats()).toEqual({ active: 0, waiting: 0, maxConcurrent: 1 });
  });

  it('refuses a new isolate when measured free memory is below the floor', async () => {
    let free = 100.7;
    const onRefused = vi.fn();
    const admission = createWorkerAdmission({ maxConcurrent: 2, minFreeMemoryMb: () => 384, freeMemoryMb: () => free, onRefused });
    const error = await admission.acquire().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WorkerMemoryError);
    expect(error).toMatchObject({ freeMemoryMb: 100, minFreeMemoryMb: 384, message: expect.stringContaining('100 MB') });
    expect(onRefused).toHaveBeenCalledWith({ freeMemoryMb: 100, minFreeMemoryMb: 384 });
    expect(admission.stats().active).toBe(0);
    free = 2048;
    (await admission.acquire())();
  });

  it('refuses a queued waiter on low memory without stranding the next one', async () => {
    let free = 1000;
    const admission = createWorkerAdmission({ maxConcurrent: 1, minFreeMemoryMb: () => 500, freeMemoryMb: () => free });
    const release = await admission.acquire();
    const refused = admission.acquire();
    const next = admission.acquire();
    free = 10;
    const nextSettled = next.then(() => 'granted', () => 'refused');
    release();
    await expect(refused).rejects.toBeInstanceOf(WorkerMemoryError);
    expect(await nextSettled).toBe('refused');
    expect(admission.stats()).toMatchObject({ active: 0, waiting: 0 });
  });

  it('honours cancellation before and while waiting', async () => {
    const admission = createWorkerAdmission({ maxConcurrent: 1, minFreeMemoryMb: () => 0, freeMemoryMb: () => 1000 });
    const aborted = new AbortController();
    aborted.abort();
    await expect(admission.acquire(aborted.signal)).rejects.toThrow('cancelled');
    const release = await admission.acquire();
    const waiting = new AbortController();
    const pending = admission.acquire(waiting.signal);
    waiting.abort();
    await expect(pending).rejects.toThrow('cancelled');
    expect(admission.stats().waiting).toBe(0);
    release();
    expect(admission.stats().active).toBe(0);
  });
});
