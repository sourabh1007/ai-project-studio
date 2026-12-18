import { startVisibleInterval } from '../lib/visible-interval.js';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../app/api-context.js';
import { resolveApiBase } from '../lib/api-base.js';
import { acquireUsageStream } from '../lib/usage-stream-source.js';
import { aggregateAgentUsage } from '../lib/agent-usage.js';
import type { MetaOperationSummary } from '../features/meta-operations/meta-operation-types.js';
import { liveSignal, type LiveState } from '../lib/stream.js';
import { useMonitoringHost } from '../features/monitoring/monitoring-host.js';
import { useLiveSelector } from '../lib/live-store.js';

const noSignal = () => 0;

/** Refresh from persisted snapshots on capture, reconnect and late provider writes. */
export function useAgentUsage(
  featureId: string | readonly string[],
  usageLabel: string,
  perspectiveId?: string,
  /** A snapshot, or 'shared' to follow the shared live store without opening a stream. */
  live?: LiveState | 'shared',
) {
  const api = useApi();
  const host = useMonitoringHost();
  const fromStore = live === 'shared' || (live === undefined && host !== null);
  const storeRevision = useLiveSelector(fromStore ? liveSignal : noSignal);
  const featureIds = [...new Set(typeof featureId === 'string' ? [featureId] : featureId)].sort();
  const key = JSON.stringify(featureIds);
  const sharedStream = live !== undefined || host !== null;
  const revision = typeof live === 'object' ? liveSignal(live) : storeRevision;
  const reload = useRef<() => void>(() => {});
  const [state, setState] = useState<{
    key: string; operations: MetaOperationSummary[]; error: boolean; loading: boolean;
  }>({ key, operations: [], error: false, loading: true });
  useEffect(() => {
    const ids = JSON.parse(key) as string[];
    let disposed = false;
    let loading = false;
    let requested = false;
    const load = async () => {
      if (loading) { requested = true; return; }
      loading = true;
      try {
        const operations: MetaOperationSummary[] = [];
        for (const id of ids) {
          let after: string | null = null;
          const cursors = new Set<string>();
          do {
            const page = await api.listMetaOperations({ featureId: id, after, limit: 100 });
            if (disposed) return;
            operations.push(...page.items);
            after = page.nextCursor;
            if (after && cursors.has(after)) throw new Error('Repeated usage cursor');
            if (after) cursors.add(after);
          } while (after !== null);
        }
        setState({ key, operations, error: false, loading: false });
      } catch {
        if (!disposed) setState((current) => current.key === key
          ? { ...current, error: true, loading: false }
          : { key, operations: [], error: true, loading: false });
      } finally {
        loading = false;
        if (requested && !disposed) { requested = false; void load(); }
      }
    };
    void load();
    const base = resolveApiBase(window.__CW_API_BASE__, import.meta.env.VITE_API_BASE);
    const lease = sharedStream ? null : acquireUsageStream(`${base}/stream?output=0`);
    const source = lease?.source;
    const refresh = () => { void load(); };
    reload.current = refresh;
    const updated = (raw: Event) => {
      try {
        const event = JSON.parse((raw as MessageEvent<string>).data) as { featureId?: string };
        if (event.featureId !== undefined && ids.includes(event.featureId)) refresh();
      } catch { /* Reconnect/poll repairs a malformed notification. */ }
    };
    source?.addEventListener('meta.usage.updated', updated);
    source?.addEventListener('open', refresh);
    const stopPolling = startVisibleInterval(refresh, 5000);
    return () => {
      disposed = true;
      stopPolling();
      source?.removeEventListener('meta.usage.updated', updated);
      source?.removeEventListener('open', refresh);
      lease?.release();
    };
  }, [api, key, sharedStream]);
  const previousRevision = useRef(revision);
  useEffect(() => {
    if (previousRevision.current !== revision) reload.current();
    previousRevision.current = revision;
  }, [revision]);
  const current = state.key === key ? state : { operations: [], loading: true, error: false };
  const byFeature = Object.fromEntries(featureIds.map((id) => [
    id, aggregateAgentUsage(current.operations.filter((operation) => operation.featureId === id), usageLabel, perspectiveId),
  ]));
  return {
    ...aggregateAgentUsage(current.operations, usageLabel, perspectiveId),
    byFeature,
    incompleteFeatures: featureIds.filter((id) => byFeature[id].aic === null).length,
    snapshots: current.operations,
    loading: current.loading, error: current.error,
  };
}
