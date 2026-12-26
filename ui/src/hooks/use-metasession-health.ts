import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useApi } from '../app/api-context.js';
import type { ApiClient } from '../lib/api.js';
import { healthTransition, OPEN_METASESSIONS_EVENT } from '../lib/metasession-view.js';
import { notify } from '../lib/toasts.js';
import type { MetaHealth } from '../lib/types.js';

/** How often the shared metasession health is refreshed while anything shows it. */
const HEALTH_POLL_MS = 15_000;

interface Snapshot {
  health?: MetaHealth;
  providerId?: string;
}

type Client = Pick<ApiClient, 'getMetaPoolsSummary'>;

let snapshot: Snapshot = {};
const listeners = new Set<() => void>();
let client: Client | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let latestRequest = 0;

async function poll(): Promise<void> {
  if (!client || document.hidden) return;
  const source = client;
  const request = ++latestRequest;
  try {
    const status = await source.getMetaPoolsSummary();
    // An older or other-client response must not overwrite a newer one.
    if (request !== latestRequest || source !== client) return;
    const next: Snapshot = { health: status.health, providerId: status.availability?.providerId };
    if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  } catch {
    // A failed poll keeps the last known health; the connection banner covers outages.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!timer) {
    void poll();
    timer = setInterval(() => void poll(), HEALTH_POLL_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Forces an immediate refresh (e.g. after a recovery action). */
export function refreshMetasessionHealth(): Promise<void> {
  return poll();
}

/** Test hook: forget shared state between tests. */
export function resetMetasessionHealth(): void {
  snapshot = {};
  client = null;
  latestRequest = 0;
  if (timer) clearInterval(timer);
  timer = null;
  listeners.clear();
}

/**
 * Metasession health shared by every surface (status bar, Review Board, the
 * app-wide alert): one poll, however many components show it.
 */
export function useMetasessionHealth(): Snapshot {
  const api = useApi();
  client = api;
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/**
 * Tells the user when metasessions need them (a sticky notification with a Fix
 * action that opens Settings › Metasession) and when they recover.
 */
export function useMetasessionHealthAlerts(): void {
  const { health } = useMetasessionHealth();
  const previous = useRef<MetaHealth['state'] | undefined>(undefined);
  useEffect(() => {
    const change = healthTransition(previous.current, health?.state);
    previous.current = health?.state;
    if (change === 'needs-action') {
      notify({
        kind: 'error', critical: true, key: 'metasession-health', title: 'Metasessions need your help',
        message: health!.message, category: 'system', source: 'Metasessions',
        action: { label: 'Fix', onSelect: () => window.dispatchEvent(new Event(OPEN_METASESSIONS_EVENT)) },
      });
    } else if (change === 'recovered') {
      notify({ kind: 'success', key: 'metasession-health', title: 'Metasessions recovered', message: health!.message,
        category: 'system', source: 'Metasessions', toast: true });
    } else if (change === 'degraded') {
      notify({ kind: 'warning', severity: 'info', key: 'metasession-degraded', title: 'Metasession pool degraded',
        message: health!.message, category: 'system', source: 'Metasessions',
        target: { kind: 'view', view: 'settings', section: 'metasession' }, actionLabel: 'Open' });
    } else if (change === 'degraded-recovered') {
      notify({ kind: 'success', key: 'metasession-degraded:recovered', title: 'Metasession pool recovered', message: health!.message,
        category: 'system', source: 'Metasessions' });
    }
  }, [health?.state, health?.message]);
}
