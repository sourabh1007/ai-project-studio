/**
 * Process-wide admission for worker threads. Every worker is a full V8
 * isolate; when the OS cannot back a new one, V8 aborts the whole backend
 * (uncatchable). Runners therefore share one gate that caps live isolates and
 * refuses a spawn, with a retryable error, when measured free memory is low.
 */
export interface WorkerAdmissionDeps {
  maxConcurrent: number;
  /** The shared app-wide reserve (processAdmission.minFreeMemoryMb), read live. */
  minFreeMemoryMb: () => number;
  /** Measured free system memory in MB. */
  freeMemoryMb: () => number;
  onRefused?: (details: { freeMemoryMb: number; minFreeMemoryMb: number }) => void;
}

export interface WorkerAdmission {
  /** Resolves with a one-shot release once a slot is free and memory allows a new isolate. */
  acquire(signal?: AbortSignal): Promise<() => void>;
  stats(): { active: number; waiting: number; maxConcurrent: number };
}

export class WorkerMemoryError extends Error {
  constructor(readonly freeMemoryMb: number, readonly minFreeMemoryMb: number) {
    super(`Background analysis was not started: only ${freeMemoryMb} MB of memory is free `
      + `(needs ${minFreeMemoryMb} MB). Close other apps or sessions, then retry.`);
    this.name = 'WorkerMemoryError';
  }
}

export function createWorkerAdmission(deps: WorkerAdmissionDeps): WorkerAdmission {
  let active = 0;
  const waiting: Array<() => void> = [];
  const grant = (): (() => void) => {
    const free = Math.floor(deps.freeMemoryMb());
    const floor = deps.minFreeMemoryMb();
    if (free < floor) {
      deps.onRefused?.({ freeMemoryMb: free, minFreeMemoryMb: floor });
      throw new WorkerMemoryError(free, floor);
    }
    active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active -= 1;
      waiting.shift()?.();
    };
  };
  return {
    acquire(signal) {
      if (signal?.aborted) return Promise.reject(new Error('Background analysis cancelled.'));
      if (active < deps.maxConcurrent) {
        try {
          return Promise.resolve(grant());
        } catch (error) {
          return Promise.reject(error);
        }
      }
      return new Promise((resolve, reject) => {
        const wake = () => {
          signal?.removeEventListener('abort', abort);
          try {
            resolve(grant());
          } catch (error) {
            reject(error);
            // A refused waiter must not strand the waiters queued behind it.
            if (active < deps.maxConcurrent) waiting.shift()?.();
          }
        };
        const abort = () => {
          const index = waiting.indexOf(wake);
          if (index >= 0) waiting.splice(index, 1);
          reject(new Error('Background analysis cancelled.'));
        };
        signal?.addEventListener('abort', abort, { once: true });
        waiting.push(wake);
      });
    },
    stats: () => ({ active, waiting: waiting.length, maxConcurrent: deps.maxConcurrent }),
  };
}
