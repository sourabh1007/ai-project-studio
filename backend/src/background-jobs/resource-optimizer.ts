import type { ResourceSnapshot } from '../resource-pressure/resource-pressure.js';

interface IdlePool {
  /** `ide` pools are a guaranteed reserve: never retired for idling, shed last. */
  readonly lane?: 'ide' | 'agent';
  stats(): { size: number; sessions: Array<{ state: string; startedAt: number; lastActiveAt: number | null; retiring?: boolean }> };
  resize(size: number): void;
}
interface MemoryReading { freeMemoryMb: number; minFreeMemoryMb: number; low: boolean }
/** One warm session is kept so AI features never fall back to costlier cold launches. */
const MIN_WARM_UNDER_MEMORY_PRESSURE = 1;
/** Only spare warm capacity is retired. Interactive terminals are never an input. */
export function createResourceOptimizer(deps: {
  now(): number;
  idleWorkerMs: number;
  resources(): ResourceSnapshot;
  pools(): Iterable<IdlePool>;
  clearUnusedCaches(): void;
  /** Measured free memory against the shared process reserve. */
  memory?(): MemoryReading | null;
  onShed?(details: { freeMemoryMb: number; minFreeMemoryMb: number; from: number; to: number }): void;
}) {
  let lastDemand = deps.now();
  const targets = new Map<IdlePool, { target: number; applied: number }>();
  return {
    forget(pool: IdlePool) { targets.delete(pool); },
    /**
     * Restores capacity released while idle. With a `lane`, only that lane's
     * pools come back: an IDE background job must not re-warm every idle agent
     * worker (several GB) that no agent asked for.
     */
    demand(lane?: 'ide' | 'agent') {
      lastDemand = deps.now();
      const healthy = deps.resources().status === 'normal' && deps.memory?.()?.low !== true;
      const current = new Set(deps.pools());
      for (const [pool, saved] of targets) {
        if (!current.has(pool) || pool.stats().size !== saved.applied) { targets.delete(pool); continue; }
        if (lane !== undefined && (pool.lane ?? 'agent') !== lane) continue;
        saved.applied = Math.max(saved.applied, healthy ? saved.target : Math.min(1, saved.target));
        pool.resize(saved.applied);
        if (healthy) targets.delete(pool);
      }
    },
    run() {
      deps.clearUnusedCaches();
      const pressure = deps.resources();
      const constrained = pressure.status === 'pressure'
        && (pressure.reasons.includes('low-memory') || pressure.reasons.includes('high-cpu'));
      for (const pool of deps.pools()) {
        if (pool.lane === 'ide') continue;
        const status = pool.stats();
        if (targets.has(pool) && targets.get(pool)!.applied !== status.size) targets.delete(pool);
        const idle = status.sessions.filter((session) => session.state === 'idle' && !session.retiring
          && (constrained || deps.now() - Math.max(session.lastActiveAt ?? session.startedAt, lastDemand) >= deps.idleWorkerMs)).length;
        if (idle === 0) continue;
        if (!targets.has(pool)) targets.set(pool, { target: status.size, applied: status.size });
        const saved = targets.get(pool)!;
        // Keep one warm agent session so the next review starts on a warm worker at once.
        saved.applied = Math.max(Math.min(MIN_WARM_UNDER_MEMORY_PRESSURE, status.size),
          Math.min(status.size, status.sessions.filter((session) => !session.retiring).length) - idle);
        pool.resize(saved.applied);
      }
      for (const pool of targets.keys()) if (![...deps.pools()].includes(pool)) targets.delete(pool);
    },
    /**
     * Memory crunch: retire one warm metasession per call (idle first, busy
     * ones after their current turn) instead of letting the OS or V8 kill the
     * backend. Agent pools shrink before the IDE reserve. Called on a short
     * interval, so shedding is gradual and stops as soon as measured memory is
     * back above the reserve. Returns true while low.
     */
    shed(): boolean {
      const reading = deps.memory?.();
      if (!reading?.low) return false;
      const pools = [...deps.pools()].sort((left, right) => Number(left.lane === 'ide') - Number(right.lane === 'ide'));
      for (const pool of pools) {
        const status = pool.stats();
        const live = status.sessions.filter((session) => !session.retiring).length;
        if (live <= MIN_WARM_UNDER_MEMORY_PRESSURE) continue;
        const saved = targets.get(pool);
        // A user resize since the last change replaces the target to restore.
        const target = saved && saved.applied === status.size ? saved.target : status.size;
        const next = live - 1;
        targets.set(pool, { target, applied: next });
        pool.resize(next);
        deps.onShed?.({ freeMemoryMb: reading.freeMemoryMb, minFreeMemoryMb: reading.minFreeMemoryMb, from: live, to: next });
        break;
      }
      return true;
    },
  };
}
