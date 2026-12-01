import { useEffect, useRef, useState } from 'react';
import { changedKeys } from '../lib/live-changes.js';

/** How long a just-changed row stays highlighted. */
export const FRESH_ROW_MS = 2500;

/**
 * Keys of rows that were added or changed since the previous render of the
 * same list (`scope`), held for {@link FRESH_ROW_MS} so they can animate.
 * Switching `scope` (e.g. to another session) starts over without highlights.
 */
export function useFreshRows(scope: string, rows: ReadonlyArray<readonly [key: string, signature: string]>): ReadonlySet<string> {
  const previous = useRef<{ scope: string; rows: Map<string, string> } | null>(null);
  const timers = useRef(new Set<number>());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  // `rows` is a new array every render; this string changes only when a row does.
  const signature = rows.map(([key, value]) => `${key}\u0000${value}`).join('\u0001');

  useEffect(() => () => {
    for (const timer of timers.current) window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const next = new Map(rows);
    const before = previous.current?.scope === scope ? previous.current.rows : null;
    previous.current = { scope, rows: next };
    if (before === null) {
      setFresh(new Set());
      return;
    }
    const changed = changedKeys(before, next);
    if (changed.length === 0) return;
    setFresh((current) => new Set([...current, ...changed]));
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setFresh((current) => new Set([...current].filter((key) => !changed.includes(key))));
    }, FRESH_ROW_MS);
    timers.current.add(timer);
  }, [scope, signature]); // eslint-disable-line react-hooks/exhaustive-deps

  return fresh;
}
