import { createContext, useContext, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { applyStreamEvent, initialLiveState, type LiveState, type StreamEvent } from './stream.js';

/** A read-only source of the reduced live stream state. */
export interface LiveStore {
  getState(): LiveState;
  subscribe(listener: () => void): () => void;
}

export interface MutableLiveStore extends LiveStore {
  /** Reduces an event now; subscribers are notified once per batch window. */
  dispatch(event: StreamEvent): void;
  /** Publishes pending events immediately. */
  flush(): void;
  /** Drops all live state (the stream closed) and publishes it. */
  reset(): void;
}

/** Bursts of SSE events within this window cause a single render. */
export const LIVE_NOTIFY_DELAY_MS = 50;

export function createLiveStore(delayMs = LIVE_NOTIFY_DELAY_MS): MutableLiveStore {
  let published = initialLiveState;
  let pending = initialLiveState;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (published === pending) return;
    published = pending;
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => published,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispatch(event) {
      const next = applyStreamEvent(pending, event);
      if (next === pending) return;
      pending = next;
      timer ??= setTimeout(flush, delayMs);
    },
    flush,
    reset() {
      pending = initialLiveState;
      flush();
    },
  };
}

/** The window-wide live state, fed by the shared usage EventSource. */
export const liveStore = createLiveStore();

const noSubscription = () => () => {};

/** A store that always reports one snapshot (explicit `live` props, tests). */
export function fixedLiveStore(state: LiveState): LiveStore {
  return { getState: () => state, subscribe: noSubscription };
}

const LiveStoreContext = createContext<LiveStore>(liveStore);

/** The store a component reads: an explicit `live` snapshot wins over the context store. */
export function useLiveStore(live?: LiveState): LiveStore {
  const context = useContext(LiveStoreContext);
  const fixed = useMemo(() => (live ? fixedLiveStore(live) : null), [live]);
  return fixed ?? context;
}

/** Scopes descendants' live reads to `live` when given, else the inherited store. */
export function LiveStoreProvider({ live, children }: { live?: LiveState; children: ReactNode }) {
  return <LiveStoreContext.Provider value={useLiveStore(live)}>{children}</LiveStoreContext.Provider>;
}

export interface LiveSelectorOptions<T> {
  /** Explicit snapshot to read instead of the store (legacy `live` props). */
  live?: LiveState;
  /** Treats equal selections as unchanged so the component does not re-render. */
  equal?: (previous: T, next: T) => boolean;
}

/**
 * Reads one slice of live state. The component re-renders only when the
 * selection changes, not on every stream event. Selectors may be inline.
 */
export function useLiveSelector<T>(selector: (state: LiveState) => T, options: LiveSelectorOptions<T> = {}): T {
  const store = useLiveStore(options.live);
  const equal = options.equal ?? Object.is;
  const cache = useRef<{ state: LiveState; selector: (state: LiveState) => T; value: T } | null>(null);
  const read = () => {
    const state = store.getState();
    const previous = cache.current;
    if (previous?.state === state && previous.selector === selector) return previous.value;
    const next = selector(state);
    const value = previous && equal(previous.value, next) ? previous.value : next;
    cache.current = { state, selector, value };
    return value;
  };
  return useSyncExternalStore(store.subscribe, read);
}

const identity = (state: LiveState) => state;

/** The whole live state; re-renders on every published batch. Prefer a selector. */
export function useLiveState(live?: LiveState): LiveState {
  return useLiveSelector(identity, { live });
}

/** Shallow equality for selections that build arrays or plain objects. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && Object.is(left[key], right[key]));
}

/** The entries of `record` for `keys` that are present. */
export function pickEntries<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const picked: Record<string, T> = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) picked[key] = record[key];
  }
  return picked;
}
