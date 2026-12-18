import { createHash } from 'node:crypto';
import type { ProcessAdmission } from '../kernel/process-admission.js';
import type { McpToolInspection, McpToolInspector } from './mcp-contract.js';

export interface McpInspectionGateDeps {
  inner: McpToolInspector;
  /** Shared AI-process admission: inspections count against the process cap and free-memory reserve. */
  admission: Pick<ProcessAdmission, 'acquireCold'>;
  /** Successful inspections of an identical spec are reused this long; 0 disables the cache. */
  cacheTtlMs: number;
  maxCacheEntries?: number;
  now?: () => number;
}

type InspectInput = Parameters<McpToolInspector['inspect']>[0];

const CANCELLED: McpToolInspection = { status: 'failed', message: 'MCP inspection was cancelled', output: [], tools: [] };
const CAPACITY_BUSY: McpToolInspection = {
  status: 'failed',
  message: 'No AI process slot became free in time to check this MCP server; running AI work is using them. Retry shortly.',
  output: [],
  tools: [],
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/** Stable, non-reversible identity of a server spec (secrets in env values are hashed, never stored). */
export function mcpSpecKey(spec: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(canonical(spec))).digest('hex');
}

interface Shared { promise: Promise<McpToolInspection>; controller: AbortController; subscribers: number }

/**
 * Wraps the process-spawning MCP inspector so every inspection is admitted by
 * the shared {@link ProcessAdmission}, concurrent inspections of the same spec
 * share one process, and successful results are briefly cached. Interactive
 * (progress-reporting) authentication inspections are admitted but never
 * shared or cached.
 */
export function createMcpInspectionGate(deps: McpInspectionGateDeps): Required<McpToolInspector> {
  const now = deps.now ?? Date.now;
  const maxEntries = deps.maxCacheEntries ?? 64;
  const cache = new Map<string, { expiresAt: number; result: McpToolInspection }>();
  const inFlight = new Map<string, Shared>();
  let generation = 0;

  async function admitted(input: InspectInput, signal: AbortSignal | undefined): Promise<McpToolInspection> {
    let permit;
    // The wait for a process slot is bounded by the inspection's own budget, so a
    // check never hangs behind long-running AI work.
    const waitLimit = AbortSignal.timeout(input.timeoutMs);
    try {
      permit = await deps.admission.acquireCold(signal ? AbortSignal.any([signal, waitLimit]) : waitLimit);
    } catch (error) {
      if (signal?.aborted) return structuredClone(CANCELLED);
      if (waitLimit.aborted) return structuredClone(CAPACITY_BUSY);
      throw error;
    }
    let holdPermit = false;
    try {
      const result = await deps.inner.inspect({ ...input, signal });
      // An unconfirmed cleanup may leave the process alive, so its slot stays reserved.
      holdPermit = result.cleanupUnconfirmed === true;
      return result;
    } finally {
      if (!holdPermit) permit.release();
    }
  }

  function join(key: string, shared: Shared, signal: AbortSignal | undefined): Promise<McpToolInspection> {
    if (signal?.aborted) return Promise.resolve(structuredClone(CANCELLED));
    shared.subscribers += 1;
    if (!signal) return shared.promise.then((result) => structuredClone(result));
    return new Promise<McpToolInspection>((resolve, reject) => {
      const onAbort = () => {
        shared.subscribers -= 1;
        if (shared.subscribers === 0) {
          shared.controller.abort();
          // Later callers start a fresh inspection instead of joining the cancelled one.
          if (inFlight.get(key) === shared) inFlight.delete(key);
        }
        resolve(structuredClone(CANCELLED));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      shared.promise.then((result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(structuredClone(result));
      }, (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
    });
  }

  return {
    inspect(input) {
      if (input.onProgress) return admitted(input, input.signal);
      const key = mcpSpecKey(input.spec);
      const cached = cache.get(key);
      if (cached && cached.expiresAt > now()) return Promise.resolve(structuredClone(cached.result));
      cache.delete(key);
      let shared = inFlight.get(key);
      if (!shared) {
        const controller = new AbortController();
        const started = generation;
        const created: Shared = { controller, subscribers: 0, promise: admitted({ ...input, signal: undefined }, controller.signal) };
        shared = created;
        inFlight.set(key, created);
        created.promise.then((result) => {
          if (inFlight.get(key) === created) inFlight.delete(key);
          if (started !== generation || deps.cacheTtlMs <= 0 || result.status !== 'ok'
            || result.cleanupUnconfirmed || result.authenticationInterrupted) return;
          cache.set(key, { expiresAt: now() + deps.cacheTtlMs, result: structuredClone(result) });
          while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
        }, () => {
          if (inFlight.get(key) === created) inFlight.delete(key);
        });
      }
      return join(key, shared, input.signal);
    },
    invalidate() {
      generation += 1;
      cache.clear();
      inFlight.clear();
      deps.inner.invalidate?.();
    },
  };
}
