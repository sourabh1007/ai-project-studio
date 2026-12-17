/**
 * A tiny FIFO semaphore for browser requests.
 *
 * Chromium allows 6 HTTP/1.1 connections per origin, and a request queued for
 * a socket counts against the client timeout before it is ever sent. Long-lived
 * requests (AI turns, NDJSON streams) therefore run in a bounded lane, so the
 * remaining connections always stay free for quick control-plane reads such as
 * Settings, `/config` and `/meta/pools`.
 */
export interface RequestLane {
  /** Runs `task` once a slot is free; a cancelled wait never starts it. */
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  stats(): { active: number; waiting: number; limit: number };
}

// `abort()` always records a reason (an AbortError DOMException by default).
const abortReason = (signal: AbortSignal): unknown => signal.reason;

export function createRequestLane(limit: number): RequestLane {
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    active -= 1;
    waiting.shift()?.();
  };
  const acquire = (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', cancel);
        active += 1;
        resolve();
      };
      const cancel = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(abortReason(signal!));
      };
      signal?.addEventListener('abort', cancel, { once: true });
      waiting.push(start);
    });
  };
  return {
    async run(task, signal) {
      await acquire(signal);
      try {
        return await task();
      } finally {
        release();
      }
    },
    stats: () => ({ active, waiting: waiting.length, limit }),
  };
}
