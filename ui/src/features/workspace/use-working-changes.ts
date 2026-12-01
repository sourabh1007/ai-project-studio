import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import type { PullRequestPreview, SessionChangeGraph, SessionCodeGraph, WorkingChanges } from '../../lib/types.js';

/** The message to show for a failed request. */
export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Refresh cadence while the view is visible; doubled (up to 4x) after failures. */
export const CHANGES_POLL_MS = 5000;
/** Delay that coalesces a burst of reported file edits into one refresh. */
export const LIVE_REFRESH_DEBOUNCE_MS = 300;
/** How long after the last reported edit a view shows that it is updating live. */
export const LIVE_INDICATOR_MS = 10_000;

interface Snapshot<T> {
  key: string;
  data: T | null;
  error: string | null;
  /** Successful loads so far; dependents can reload whenever it changes. */
  version: number;
}

/**
 * Polls `fetch` while `active` and the window is visible. Results are keyed so
 * a switch (e.g. to another session) never shows stale data; failures keep the
 * last good value and back off.
 */
function usePolled<T>(key: string, active: boolean, fetch: () => Promise<T>, signal = 0) {
  const [snapshot, setSnapshot] = useState<Snapshot<T> | null>(null);
  const [tick, setTick] = useState(0);
  const failures = useRef(0);
  const refresh = useCallback(() => setTick((value) => value + 1), []);
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const data = await fetchRef.current();
        if (cancelled) return;
        failures.current = 0;
        setSnapshot((previous) => ({ key, data, error: null, version: previous?.key === key ? previous.version + 1 : 1 }));
      } catch (cause) {
        if (cancelled) return;
        failures.current = Math.min(failures.current + 1, 2);
        const message = errorText(cause);
        setSnapshot((previous) => (previous?.key === key ? { ...previous, error: message } : { key, data: null, error: message, version: 0 }));
      }
      if (!cancelled) timer = setTimeout(() => {
        // While hidden, stop polling; the visibilitychange listener refreshes on return.
        if (document.visibilityState !== 'hidden') void load();
      }, CHANGES_POLL_MS * 2 ** failures.current);
    };
    void load();
    const wake = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [key, active, tick, refresh]);

  // A file edit reported by the session refreshes at once (bursts coalesce)
  // instead of waiting for the next poll, and marks the view as live.
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!active || signal === 0) {
      setLive(false);
      return;
    }
    setLive(true);
    const refreshTimer = setTimeout(refresh, LIVE_REFRESH_DEBOUNCE_MS);
    const liveTimer = setTimeout(() => setLive(false), LIVE_INDICATOR_MS);
    return () => {
      clearTimeout(refreshTimer);
      clearTimeout(liveTimer);
    };
  }, [signal, active, refresh]);

  const current = snapshot?.key === key ? snapshot : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: current === null,
    version: current?.version ?? 0,
    live,
    refresh,
  };
}

/** A session's working changes (HEAD → working tree), refreshed while visible. */
export function useWorkingChanges(sessionId: string, options: { active: boolean; scanUntracked: boolean; signal?: number }) {
  const api = useApi();
  return usePolled<WorkingChanges>(`${sessionId}\0${options.scanUntracked}`, options.active,
    () => api.getWorkingChanges(sessionId, { scanUntracked: options.scanUntracked }), options.signal);
}

/** The pull request a session's checkout would open now, refreshed while visible. */
export function usePullRequestPreview(sessionId: string, options: { active: boolean; signal?: number }) {
  const api = useApi();
  return usePolled<PullRequestPreview>(`preview\0${sessionId}`, options.active, () => api.getPullRequestPreview(sessionId), options.signal);
}

/** A session's Change graph (files and their links), refreshed while visible. */
export function useSessionChangeGraph(sessionId: string, options: { active: boolean; signal?: number }) {
  const api = useApi();
  return usePolled<SessionChangeGraph>(`change-graph\0${sessionId}`, options.active, () => api.getSessionChangeGraph(sessionId), options.signal);
}

/** A session's Code graph (affected projects), refreshed while visible. */
export function useSessionCodeGraph(sessionId: string, options: { active: boolean; signal?: number }) {
  const api = useApi();
  return usePolled<SessionCodeGraph>(`code-graph\0${sessionId}`, options.active, () => api.getSessionCodeGraph(sessionId), options.signal);
}
