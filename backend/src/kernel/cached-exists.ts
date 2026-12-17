/**
 * Memoized synchronous filesystem probes for executable discovery.
 *
 * Resolving a CLI scans every PATH directory × PATHEXT extension with a
 * synchronous `existsSync`: ~500 checks for a CLI that is not installed. Status
 * routes did this on every request, and on machines with slow or network drives
 * on PATH it froze the whole backend for seconds (every request, including
 * `/health`, timed out). Results are reused for `ttlMs`; PATH changes still take
 * effect immediately because resolution keys on the full candidate path.
 */
export interface TtlMemoDeps {
  now: () => number;
  ttlMs: number;
  /** Oldest entries are dropped beyond this many keys. */
  maxEntries?: number;
}

export interface TtlMemo<T> {
  (key: string): T;
  /** Forget every result, e.g. right after a CLI was installed. */
  clear(): void;
}

export function createTtlMemo<T>(compute: (key: string) => T, deps: TtlMemoDeps): TtlMemo<T> {
  const limit = deps.maxEntries ?? 5_000;
  const entries = new Map<string, { value: T; at: number }>();
  const read = ((key: string): T => {
    const now = deps.now();
    const hit = entries.get(key);
    if (hit && now - hit.at < deps.ttlMs) return hit.value;
    const value = compute(key);
    entries.delete(key);
    entries.set(key, { value, at: now });
    if (entries.size > limit) entries.delete(entries.keys().next().value!);
    return value;
  }) as TtlMemo<T>;
  read.clear = () => entries.clear();
  return read;
}

/** A memoized existence check (see {@link createTtlMemo}). */
export function createCachedExists(deps: TtlMemoDeps & { exists: (path: string) => boolean }): TtlMemo<boolean> {
  return createTtlMemo(deps.exists, deps);
}
