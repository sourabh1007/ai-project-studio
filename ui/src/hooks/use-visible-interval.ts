import { useContext, useLayoutEffect, useRef } from 'react';
import { PageVisibility } from '../app/page-cache.js';
import { startVisibleInterval } from '../lib/visible-interval.js';
import { clampPollMs } from '../lib/poll-interval.js';

/**
 * Polls `tick` every `intervalMs` while both the window and the surrounding
 * view are visible. App keeps recently used views mounted but hidden and marks
 * them through `PageVisibility`; a hidden view's poller is stopped, and on
 * re-show it ticks once immediately if the last tick is older than the
 * interval. Outside any view (status bar, global hosts) it behaves like
 * `startVisibleInterval`. A falsy `intervalMs` disables polling.
 *
 * Runs in a layout effect so a re-show catch-up `reload()` is applied before
 * `useAsync`'s own reveal revalidation, letting both share one in-flight read.
 */
export function useVisibleInterval(tick: () => void, intervalMs: number | null | undefined | false): void {
  const viewActive = useContext(PageVisibility);
  const tickRef = useRef(tick);
  tickRef.current = tick;
  const lastRun = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!intervalMs) {
      lastRun.current = null;
      return undefined;
    }
    if (!viewActive) return undefined;
    const ms = clampPollMs(intervalMs, intervalMs);
    const run = () => {
      lastRun.current = Date.now();
      tickRef.current();
    };
    if (lastRun.current === null) lastRun.current = Date.now();
    else if (Date.now() - lastRun.current >= ms) run();
    return startVisibleInterval(run, ms);
  }, [intervalMs, viewActive]);
}
