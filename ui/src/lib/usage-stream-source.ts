/**
 * One live usage-stream EventSource for the whole window. Every consumer
 * (the app shell, the Review Board, popped-out tabs, agent usage) attaches its
 * own listeners to this shared connection instead of opening another: each
 * extra EventSource permanently held one of the browser's 6 connections and
 * starved Settings and metasession reads into timeouts.
 */
export interface SharedStreamLease {
  source: EventSource;
  /** Detach this consumer; the connection closes when the last one leaves. */
  release(): void;
}

let shared: { url: string; source: EventSource; refs: number } | null = null;

export function acquireUsageStream(
  url: string,
  open: (url: string) => EventSource = (target) => new EventSource(target),
): SharedStreamLease {
  if (!shared || shared.url !== url) {
    shared?.source.close();
    shared = { url, source: open(url), refs: 0 };
  }
  const current = shared;
  current.refs += 1;
  let released = false;
  return {
    source: current.source,
    release() {
      if (released) return;
      released = true;
      current.refs -= 1;
      if (current.refs === 0) {
        current.source.close();
        if (shared === current) shared = null;
      }
    },
  };
}
