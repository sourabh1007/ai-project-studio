import type { AggregateReader } from './aggregation-contract.js';

/** Source of the current usage revision; `null` disables caching for a read. */
export interface UsageRevisionSource {
  current(): number | null;
}

export interface CachedAggregateReaderDeps {
  reader: AggregateReader;
  revision: UsageRevisionSource;
  /** LRU bound on cached (method, feature) results. */
  maxEntries: number;
}

type CachedMethod = Exclude<keyof AggregateReader, 'byMcpServer'>;

/**
 * Serves AggregateReader results from a bounded LRU while the usage revision is
 * unchanged, so repeated dashboard polls stop re-running the same UNION ALL
 * scans on the API thread. Any usage write bumps the revision, so a hit is
 * always identical to a fresh read. MCP observations are not tracked by the
 * revision and always read through.
 */
export function createCachedAggregateReader(deps: CachedAggregateReaderDeps): AggregateReader {
  const { reader, revision, maxEntries } = deps;
  const cache = new Map<string, { revision: number; value: unknown }>();

  const memo = <T>(key: string, read: () => T): T => {
    const current = revision.current();
    if (current === null) return read();
    const hit = cache.get(key);
    cache.delete(key);
    if (hit?.revision === current) {
      cache.set(key, hit);
      return structuredClone(hit.value as T);
    }
    const value = read();
    cache.set(key, { revision: current, value });
    while (cache.size > maxEntries) {
      cache.delete(cache.keys().next().value!);
    }
    return structuredClone(value);
  };

  const perFeature = <M extends CachedMethod>(method: M) =>
    (featureId: string) =>
      memo(`${method}:${featureId}`, () => (reader[method] as (id: string) => ReturnType<AggregateReader[M]>)(featureId));

  return {
    featureTotals: perFeature('featureTotals'),
    byModel: perFeature('byModel'),
    byProvider: perFeature('byProvider'),
    byDay: perFeature('byDay'),
    bySession: perFeature('bySession'),
    warmAgentSessions: perFeature('warmAgentSessions'),
    retainedTotals: perFeature('retainedTotals'),
    byMcpServer: (featureId) => reader.byMcpServer(featureId),
    workspaceTotals: () => memo('workspaceTotals', () => reader.workspaceTotals()),
  };
}
