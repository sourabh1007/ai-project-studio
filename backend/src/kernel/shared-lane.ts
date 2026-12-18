/**
 * A FIFO lane whose width is decided by the task at the head of the queue, so
 * several independent batches (for example concurrent Review Board runs) share
 * one capacity limit instead of each assuming it owns all of it. Tasks start
 * strictly in arrival order; a later batch waits until earlier work frees a
 * slot. A cancelled wait never starts its task.
 */
export interface SharedLane {
  run<T>(limit: () => number, task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  stats(): { active: number; waiting: number };
}

interface Entry {
  limit: () => number;
  start: () => void;
}

export function createSharedLane(): SharedLane {
  let active = 0;
  const waiting: Entry[] = [];
  const pump = () => {
    while (waiting.length > 0 && active < Math.max(1, waiting[0].limit())) {
      const next = waiting.shift()!;
      active += 1;
      next.start();
    }
  };
  return {
    run(limit, task, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        // Only registered while waiting: starting removes it, so the entry is always queued here.
        const cancel = () => {
          waiting.splice(waiting.indexOf(entry), 1);
          reject(signal!.reason);
        };
        const entry: Entry = {
          limit,
          start: () => {
            signal?.removeEventListener('abort', cancel);
            void Promise.resolve().then(task).then(resolve, reject).finally(() => {
              active -= 1;
              pump();
            });
          },
        };
        signal?.addEventListener('abort', cancel, { once: true });
        waiting.push(entry);
        pump();
      });
    },
    stats: () => ({ active, waiting: waiting.length }),
  };
}
