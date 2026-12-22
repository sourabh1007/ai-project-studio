import { MetaAbortError, type MetaRequest, type MetaRunResult, type MetaRunner } from './meta-runner.js';
import { AcpRequestError } from './acp/acp-client.js';
import type { MetaPoolLane, MetaSessionPoolStats } from './acp/acp-pool.js';
import type { PoolDemand, PoolDemandPort } from './pool-demand.js';
import type { MetaOperationPhysicalRegistration } from './meta-operation-contract.js';
import { registerUnstartedMetaAttempt } from './meta-operation-physical-ownership.js';

/**
 * The single warm pool. Every meta AI turn leases from it, so warm capacity is
 * one shared resource rather than something to partition per workflow.
 */
export interface WarmPool {
  /** Live warm-capacity snapshot for status surfaces and routing. */
  stats(): MetaSessionPoolStats;
  /** Runs a single turn on a warm session, waiting for one to free if needed. */
  runDetailed(request: MetaRequest): Promise<MetaRunResult>;
}

interface PooledMetaRunnerDeps {
  physicalOwnership?: MetaOperationPhysicalRegistration;
  /** The shared warm pool every request leases from. */
  pool: WarmPool;
  /** Cold runner used while the pool warms up or when a warm turn fails pre-dispatch. */
  fallback: MetaRunner;
  /** Default request timeout budget when the caller did not set one. */
  defaultTimeoutMs: number;
  /** Logs a warm-turn failure before falling back (optional). */
  onFallback?: (error: unknown) => void;
  /**
   * When it returns `true` the warm pools are skipped entirely and the request
   * runs on the cold {@link fallback}. Used to honor a runtime model override:
   * warm ACP sessions are pinned to the CLI's default model, so a request that
   * needs a specific model must take the cold path where the model is applied.
   * Also lets ordinary work skip a pool that is recovering.
   */
  bypass?: (request: MetaRequest) => boolean;
  /** True when the warm ACP path can honor this request's exact constraints. */
  supportsWarm?: (request: MetaRequest) => boolean;
  /**
   * Optional demand telemetry. Every routed turn (warm or spilled to cold) is
   * counted so the Settings page can suggest a warm size from observed peak
   * concurrency.
   */
  demand?: PoolDemandPort;
}

/** Purpose recorded for requests that don't name one. */
export const GENERAL_PURPOSE = 'general';

/**
 * Which warm pool serves a request: agent work (anything correlated to an
 * agent run, and warm-only reviews) uses the agent pool; everything else is an
 * IDE background job and uses the IDE reserve.
 */
export function metaLaneOf(request: Pick<MetaRequest, 'requireWarm' | 'correlation'>): MetaPoolLane {
  return request.requireWarm || request.correlation?.agentId ? 'agent' : 'ide';
}

/**
 * Sends each request to its lane's runner, so IDE jobs and agents never queue
 * behind each other. While the IDE reserve is resized to zero, IDE work shares
 * the agent runner instead of falling back to one-shot launches.
 */
export function createLaneRoutedMetaRunner(
  runners: Record<MetaPoolLane, MetaRunner>,
  ideAvailable: () => boolean = () => true,
): MetaRunner {
  const pick = (request: MetaRequest) =>
    runners[metaLaneOf(request) === 'ide' && ideAvailable() ? 'ide' : 'agent'];
  return {
    runDetailed: (request) => pick(request).runDetailed(request),
    run: (request) => pick(request).run(request),
  };
}

/**
 * A {@link MetaRunner} that prefers warm `copilot --acp` sessions from the one
 * shared pool and falls back to the cold runner only when no warm session
 * exists yet.
 *
 * As long as the pool has at least one *live* (booted) session, every eligible
 * turn leases from it — and when they are all busy it **waits** in the pool's
 * bounded queue for one to free rather than cold-spawning a new CLI. The wait
 * is bounded by the request's own deadline, so a saturated pool degrades to a
 * slower turn (or a surfaced timeout), never an unbounded stall or a storm of
 * cold processes. The cold runner is used only while the pool is still warming
 * from a cold start (no live sessions yet) or failed to start, so enabling the
 * pool never leaves the IDE unable to respond. Once a warm turn was actually
 * dispatched, its failure is surfaced rather than retried cold, preventing
 * duplicate provider work.
 */
export function createPooledMetaRunner(deps: PooledMetaRunnerDeps): MetaRunner {
  function canFallback(error: unknown): boolean {
    return error instanceof AcpRequestError && error.allowFallbackToCold;
  }

  async function runDetailed(request: MetaRequest): Promise<MetaRunResult> {
    if (request.signal?.aborted) {
      registerUnstartedMetaAttempt(deps.physicalOwnership, request.operationId);
      throw new MetaAbortError({
        kind: 'aborted',
        termination: 'not-started',
      });
    }
    const timeoutMs = request.timeoutMs ?? deps.defaultTimeoutMs;
    const bounded: MetaRequest = {
      ...request,
      timeoutMs,
      deadlineAt: request.deadlineAt ?? Date.now() + timeoutMs,
    };
    const bypass = deps.bypass?.(bounded) ?? false;
    if (bounded.requireWarm && (bypass || bounded.forceCold)) {
      throw new Error('A warm-only review cannot be routed to a cold launch.');
    }
    if (bypass || bounded.forceCold) {
      return deps.fallback.runDetailed(bounded);
    }
    deps.demand?.begin();
    try {
      // Route warm whenever the pool has a live session, or is bringing one up
      // toward a positive target with no capacity limit or failing boot (for
      // example right after idle workers were released and restored on demand).
      // `pool.runDetailed` leases a session, waiting in the pool's bounded queue
      // (capped by the request deadline). Only spill to cold when the pool has
      // nothing it can start (resources refuse growth, boots keep failing, or
      // the target is zero), so the IDE always responds — but a warm pool never
      // sits idle while the same work runs in a hidden one-off CLI.
      const supported = deps.supportsWarm?.(bounded) ?? true;
      if (bounded.requireWarm && !supported) {
        throw new Error('The warm pool cannot honor this review provider, model or tool policy. Restart the pool with the selected review settings.');
      }
      const stats = deps.pool.stats();
      const warmComing = stats.size > 0 && !stats.capacityLimit && !stats.bootFailure;
      if (supported && (bounded.requireWarm || stats.live > 0 || warmComing)) {
        try {
          return await deps.pool.runDetailed(bounded);
        } catch (error) {
          if (bounded.requireWarm || !canFallback(error)) {
            throw error;
          }
          deps.onFallback?.(error);
        }
      }
      return await deps.fallback.runDetailed(bounded);
    } finally {
      deps.demand?.end();
    }
  }

  return {
    runDetailed,
    async run(request: MetaRequest): Promise<string> {
      return (await runDetailed(request)).text;
    },
  };
}

/** Aggregate warm-pool status for the settings surface. */
export interface MetaPoolsStatus {
  availability?: {
    state: 'disabled' | 'unavailable' | 'starting' | 'running' | 'failed';
    providerId: string;
    message: string;
  };
  history?: { samples: import('./capacity-history.js').CapacityPoint[]; error: string | null };
  /** Self-healing state: incidents, attempts and the actions the user can take. */
  health?: import('./meta-recovery.js').MetaHealth;
  /** Shared native headless reservations; interactive PTYs and descendants are excluded. */
  processAdmission?: {
    processes: number;
    warmProcesses: number;
    queued: number;
    closed: boolean;
    maxProcesses: number;
    maxWarmProcesses: number;
    maxQueued: number;
  };
  enabled: boolean;
  /**
   * Model powering warm sessions, when known. Every warm session shares the
   * CLI's configured model, so it is reported once at the top level.
   */
  model?: string;
  /**
   * Live capacity of the agent pool (the size users configure). Absent when
   * warm pools are disabled.
   */
  pool?: MetaSessionPoolStats & {
    /** Warm size suggested by observed peak concurrency. */
    suggestedSize: number;
  };
  /** Sessions reserved for IDE background jobs; absent when there is no reserve. */
  reserved?: MetaSessionPoolStats;
  /** CLI processes outside the warm pools that share the same machine. */
  otherCli?: { interactive: number; headless: number };
}

/** Builds a live status snapshot from the agent pool and the IDE reserve. */
export function metaPoolsStatus(
  enabled: boolean,
  pool?: Pick<WarmPool, 'stats'>,
  demand?: Pick<PoolDemand, 'suggestion'>,
  model?: string,
  reserved?: Pick<WarmPool, 'stats'>,
): MetaPoolsStatus {
  if (!pool) {
    return { enabled, ...(model === undefined ? {} : { model }) };
  }
  const stats = pool.stats();
  return {
    enabled,
    ...(model === undefined ? {} : { model }),
    pool: { ...stats, suggestedSize: demand?.suggestion() ?? stats.size },
    ...(reserved ? { reserved: reserved.stats() } : {}),
  };
}
