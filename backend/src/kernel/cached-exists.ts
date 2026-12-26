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
interface TtlMemoDeps {
  now: () => number;
  ttlMs: number;
  /** Oldest entries are dropped beyond this many keys. */
  maxEntries?: number;
}

interface TtlMemo<T> {
  (key: string): T;
  /** Forget every result, e.g. right after a CLI was installed. */
  clear(): void;
  /**
   * Computes never-seen keys asynchronously (via evalidate) so later
   * synchronous reads hit the cache. Fresh keys are skipped and stale ones are
   * only revalidated in the background, so a warm cache resolves immediately.
   */
  prewarm(keys: Iterable<string>): Promise<void>;
}

/**
 * Optional asynchronous recomputation. When present, an expired entry is
 * returned as-is and refreshed in the background instead of being recomputed
 * synchronously; only a key never seen before (or after {@link TtlMemo.clear})
 * is computed on the calling thread. Without it, every TTL expiry re-ran the
 * whole synchronous PATH scan inside a request (~0.7 s on some machines, every
 * 15 s), freezing every API call in flight.
 */
export type Revalidate<T> = (key: string) => Promise<T>;

export function createTtlMemo<T>(compute: (key: string) => T, deps: TtlMemoDeps, revalidate?: Revalidate<T>): TtlMemo<T> {
  const limit = deps.maxEntries ?? 5_000;
  const entries = new Map<string, { value: T; at: number }>();
  const refreshing = new Set<string>();
  const warming = new Map<string, Promise<void>>();
  const store = (key: string, value: T, at: number) => {
    entries.delete(key);
    entries.set(key, { value, at });
    if (entries.size > limit) entries.delete(entries.keys().next().value!);
  };
  const read = ((key: string): T => {
    const now = deps.now();
    const hit = entries.get(key);
    if (hit && now - hit.at < deps.ttlMs) return hit.value;
    if (hit && revalidate) {
      if (!refreshing.has(key)) {
        refreshing.add(key);
        void revalidate(key).then(
          (value) => { if (entries.has(key)) store(key, value, deps.now()); },
          () => undefined,
        ).finally(() => refreshing.delete(key));
      }
      return hit.value;
    }
    const value = compute(key);
    store(key, value, now);
    return value;
  }) as TtlMemo<T>;
  read.clear = () => entries.clear();
  read.prewarm = async (keys) => {
    const pending: Promise<void>[] = [];
    for (const key of new Set(keys)) {
      if (entries.has(key)) { if (revalidate) read(key); continue; }
      let warm = warming.get(key);
      if (!warm) {
        const probe = revalidate ? revalidate(key) : Promise.resolve().then(() => compute(key));
        warm = probe.then((value) => { if (!entries.has(key)) store(key, value, deps.now()); }, () => undefined)
          .finally(() => warming.delete(key));
        warming.set(key, warm);
      }
      pending.push(warm);
    }
    await Promise.all(pending);
  };
  return read;
}

/** A memoized existence check (see {@link createTtlMemo}). */
export function createCachedExists(deps: TtlMemoDeps & {
  exists: (path: string) => boolean;
  existsAsync?: (path: string) => Promise<boolean>;
}): TtlMemo<boolean> {
  return createTtlMemo(deps.exists, deps, deps.existsAsync);
}
