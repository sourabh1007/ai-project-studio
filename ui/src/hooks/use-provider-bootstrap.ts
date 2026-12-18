import { useEffect, useSyncExternalStore } from 'react';
import { useApi } from '../app/api-context.js';
import type { ApiClient, ProviderSelectionInfo } from '../lib/api.js';
import { PROVIDER_CHANGED, PROVIDER_PREFERENCES_CHANGED } from '../lib/provider-selection.js';

/** A bootstrap fetched this recently is reused instead of asking the backend again. */
export const PROVIDER_BOOTSTRAP_FRESH_MS = 10_000;

type Fetch = ApiClient['getProviderBootstrap'];

interface BootstrapStore {
  value: ProviderSelectionInfo | null;
  /** When `value` was fetched; 0 once it is stale. */
  fetchedAt: number;
  inFlight: Promise<ProviderSelectionInfo> | null;
  /** Sequence of the newest request; older responses never overwrite newer state. */
  requested: number;
  applied: number;
  listeners: Set<() => void>;
}

// Keyed by the fetch function rather than the client object: wrapped clients
// (`{ ...api, override }`) share the same method and therefore the same cache.
const stores = new Map<Fetch, BootstrapStore>();
let listening = false;

function publish(store: BootstrapStore, value: ProviderSelectionInfo) {
  store.value = value;
  for (const listener of [...store.listeners]) listener();
}

/** A selection change carries the server's new state; show it now, refetch next time. */
function selectionChanged(event: Event) {
  const detail = (event as CustomEvent<ProviderSelectionInfo>).detail;
  for (const store of stores.values()) {
    store.fetchedAt = 0;
    // Requests sent before the change must neither overwrite it nor be joined.
    store.applied = store.requested;
    store.inFlight = null;
    if (Array.isArray(detail?.providers)) publish(store, detail);
  }
}

function storeFor(api: ApiClient): BootstrapStore {
  if (!listening) {
    listening = true;
    window.addEventListener(PROVIDER_CHANGED, selectionChanged);
    window.addEventListener(PROVIDER_PREFERENCES_CHANGED, selectionChanged);
  }
  let store = stores.get(api.getProviderBootstrap);
  if (!store) {
    store = { value: null, fetchedAt: 0, inFlight: null, requested: 0, applied: 0, listeners: new Set() };
    stores.set(api.getProviderBootstrap, store);
  }
  return store;
}

/**
 * The provider bootstrap shared by every caller of one API client. Concurrent
 * callers share one request and a result younger than
 * {@link PROVIDER_BOOTSTRAP_FRESH_MS} is reused. Pass `force` after an action
 * (install, selection, retry) to bypass both and fetch the current state.
 */
export function loadProviderBootstrap(api: ApiClient, options: { force?: boolean } = {}): Promise<ProviderSelectionInfo> {
  const store = storeFor(api);
  if (!options.force) {
    if (store.value && store.fetchedAt > 0 && Date.now() - store.fetchedAt < PROVIDER_BOOTSTRAP_FRESH_MS) {
      return Promise.resolve(store.value);
    }
    if (store.inFlight) return store.inFlight;
  }
  const sequence = ++store.requested;
  const request = new Promise<ProviderSelectionInfo>((resolve) => resolve(api.getProviderBootstrap())).then((info) => {
    if (sequence > store.applied) {
      store.applied = sequence;
      store.fetchedAt = Date.now();
      publish(store, info);
    }
    return info;
  }).finally(() => {
    if (store.inFlight === request) store.inFlight = null;
  });
  store.inFlight = request;
  return request;
}

/** Forgets all cached bootstraps (test isolation). */
export function resetProviderBootstrapStore(): void {
  stores.clear();
}

/**
 * The shared provider bootstrap, loaded on mount when not fresh; null until the
 * first load. Load failures keep the last known value.
 */
export function useProviderBootstrap(): ProviderSelectionInfo | null {
  const api = useApi();
  const store = storeFor(api);
  useEffect(() => {
    loadProviderBootstrap(api).catch(() => {});
  }, [api]);
  return useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => { store.listeners.delete(listener); };
    },
    () => store.value,
  );
}