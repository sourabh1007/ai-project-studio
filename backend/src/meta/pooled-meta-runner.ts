import { MetaAbortError, type MetaRequest, type MetaRunResult, type MetaRunner } from './meta-runner.js';
import { AcpRequestError } from './acp/acp-client.js';
import type { MetaPoolLane, MetaSessionPoolCounts, MetaSessionPoolStats } from './acp/acp-pool.js';
import { ProcessAdmissionError } from '../kernel/process-admission.js';
import type { PoolDemand, PoolDemandPort } from './pool-demand.js';
import type { MetaOperationPhysicalRegistration } from './meta-operation-contract.js';
import { registerUnstartedMetaAttempt } from './meta-operation-physical-ownership.js';

/**
 * The single warm pool. Every meta AI turn leases from it, so warm capacity is
 * one shared resource rather than something to partition per workflow.
 */
export interface WarmPool {
  /** Live warm-capacity snapshot for status surfaces. */
  stats(): MetaSessionPoolStats;
  /** Cheap capacity counts used to route every request. */
  counts(): Pick<MetaSessionPoolCounts, 'size' | 'live' | 'idle' | 'retiring' | 'waitingForCapacity'
    | 'capacityLimit' | 'bootFailure' | 'lane'>;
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
  /**
   * Longest an ordinary (not warm-only) request waits for a warm session when
   * none is idle before running cold instead. 0 or unset: no separate bound.
   */
  maxWarmWaitMs?: number;
  /**
   * Longest any request waits in the warm queue; execution time is budgeted
   * separately from dispatch. Defaults to the request's timeout.
   */
  maxQueueWaitMs?: number;
  /** Rate-limited note of each reason a request ran cold instead of warm. */
  onColdRoute?: (reason: ColdRouteReason, details: Record<string, unknown>) => void;
  now?: () => number;
}

/** Why an ordinary request ran on the cold path. */
export type ColdRouteReason = 'capacity-limit' | 'waiting-for-capacity' | 'boot-failure' | 'no-target'
  | 'warm-wait-expired' | 'queue-full';

/** Each cold-route reason is reported at most this often. */
const COLD_ROUTE_LOG_INTERVAL_MS = 60_000;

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
 * A {@link MetaRunner} that prefers warm `copilot --acp` sessions from its
 * lane's pool and falls back to the cold runner when no warm session can serve
 * the request in time.
 *
 * Ordinary requests route warm while the pool has a usable session or can
 * bring one up (a positive target with no capacity limit, no process-slot
 * shortage and no failing boot). When no session is idle their warm wait is
 * bounded by `maxWarmWaitMs`; if no session was leased by then (nothing was
 * dispatched) they run cold. A full wait queue also sends them cold. Warm-only
 * reviews never go cold: they wait up to `maxQueueWaitMs`.
 *
 * Queue time never eats execution time: the turn's `timeoutMs` budget starts
 * when a session is leased, while `deadlineAt` stays an absolute ceiling over
 * both. Once a warm turn was dispatched its failure is surfaced rather than
 * retried cold, preventing duplicate provider work.
 */
export function createPooledMetaRunner(deps: PooledMetaRunnerDeps): MetaRunner {
  const now = deps.now ?? Date.now;
  const lastColdRoute = new Map<ColdRouteReason, number>();
  function noteCold(reason: ColdRouteReason, details: Record<string, unknown> = {}): void {
    const at = now();
    const last = lastColdRoute.get(reason);
    if (last !== undefined && at - last < COLD_ROUTE_LOG_INTERVAL_MS) return;
    lastColdRoute.set(reason, at);
    deps.onColdRoute?.(reason, details);
  }
  function canFallback(error: unknown): boolean {
    return error instanceof AcpRequestError && error.allowFallbackToCold;
  }
  /** Why the pool cannot bring a session up for an ordinary request, or null. */
  function blockedReason(counts: ReturnType<WarmPool['counts']>): ColdRouteReason | null {
    if (counts.size <= 0) return 'no-target';
    if (counts.capacityLimit) return 'capacity-limit';
    if (counts.waitingForCapacity) return 'waiting-for-capacity';
    if (counts.bootFailure) return 'boot-failure';
    return null;
  }

  async function runDetailed(request: MetaRequest): Promise<MetaRunResult> {
    if (request.signal?.aborted) {
      registerUnstartedMetaAttempt(deps.physicalOwnership, request.operationId);
      throw new MetaAbortError({
        kind: 'aborted',
        termination: 'not-started',
      });
    }
    const arrivedAt = now();
    const timeoutMs = request.timeoutMs ?? deps.defaultTimeoutMs;
    // Cold work keeps one deadline measured from when it starts.
    const cold = (): Promise<MetaRunResult> => deps.fallback.runDetailed({
      ...request,
      timeoutMs,
      deadlineAt: Math.min(request.deadlineAt ?? Infinity, now() + timeoutMs),
    });
    const bypass = deps.bypass?.(request) ?? false;
    if (request.requireWarm && (bypass || request.forceCold)) {
      throw new Error('A warm-only review cannot be routed to a cold launch.');
    }
    if (bypass || request.forceCold) {
      return cold();
    }
    deps.demand?.begin();
    try {
      const supported = deps.supportsWarm?.(request) ?? true;
      if (request.requireWarm && !supported) {
        throw new Error('The warm pool cannot honor this review provider, model or tool policy. Restart the pool with the selected review settings.');
      }
      if (!supported) return await cold();
      const counts = deps.pool.counts();
      const blocked = blockedReason(counts);
      const usable = counts.live - counts.retiring > 0;
      if (!request.requireWarm && !usable && blocked !== null) {
        noteCold(blocked, { size: counts.size, live: counts.live });
        return await cold();
      }
      const maxQueueWaitMs = deps.maxQueueWaitMs ?? timeoutMs;
      const warmWaitMs = !request.requireWarm && counts.idle === 0 && (deps.maxWarmWaitMs ?? 0) > 0
        ? Math.min(deps.maxWarmWaitMs!, maxQueueWaitMs) : maxQueueWaitMs;
      const deadlineAt = request.deadlineAt ?? arrivedAt + warmWaitMs + timeoutMs;
      const bounded: MetaRequest = {
        ...request,
        timeoutMs,
        deadlineAt,
        queueDeadlineAt: Math.min(deadlineAt, arrivedAt + warmWaitMs),
      };
      try {
        return await deps.pool.runDetailed(bounded);
      } catch (error) {
        if (request.requireWarm) throw error;
        // Nothing was dispatched: the wait budget ran out (not the caller or
        // the absolute deadline), or the wait queue was full.
        const waitExpired = error instanceof MetaAbortError && error.kind === 'timed_out'
          && error.termination === 'not-started' && !request.signal?.aborted && now() < deadlineAt;
        const queueFull = error instanceof ProcessAdmissionError && error.reason === 'queue-full';
        if (waitExpired || queueFull) {
          noteCold(waitExpired ? 'warm-wait-expired' : 'queue-full', {
            waitedMs: now() - arrivedAt, idle: counts.idle, live: counts.live,
          });
        } else if (canFallback(error)) {
          deps.onFallback?.(error);
        } else {
          throw error;
        }
      }
      return await cold();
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
    /** No CLI is active (e.g. it was not remembered); the user must choose one. */
    selectionRequired?: true;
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
