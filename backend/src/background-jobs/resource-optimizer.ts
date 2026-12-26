import type { ResourceSnapshot } from '../resource-pressure/resource-pressure.js';

interface IdlePool {
  /** `ide` pools are a guaranteed reserve: never retired for idling, shed last. */
  readonly lane?: 'ide' | 'agent';
  /** Cheap counts (no histories); see `MetaSessionPool.counts`. */
  counts(): {
    size: number; busy: number; waiting: number;
    sessions: Array<{ state: string; startedAt: number; lastActiveAt: number | null; retiring?: boolean }>;
  };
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
  // Per lane, so frequent IDE jobs never keep idle agent workers looking busy.
  const lastDemand = new Map<'ide' | 'agent', number>([['ide', deps.now()], ['agent', deps.now()]]);
  const targets = new Map<IdlePool, { target: number; applied: number }>();
  // Active runs (e.g. a review fan-out) needing at least `count` sessions in a lane until `until`.
  const pins = new Map<number, { lane: 'ide' | 'agent'; count: number; until: number }>();
  let nextPin = 0;
  const pinned = (lane: 'ide' | 'agent'): number => {
    let floor = 0;
    for (const [id, pin] of pins) {
      if (pin.until <= deps.now()) pins.delete(id);
      else if (pin.lane === lane) floor = Math.max(floor, pin.count);
    }
    return floor;
  };
  const optimizer = {
    forget(pool: IdlePool) { targets.delete(pool); },
    /** Size a pool would return to once demand needs it (its saved target while released). */
    restorableSize(pool: IdlePool): number {
      const size = pool.counts().size;
      const saved = targets.get(pool);
      return saved && saved.applied === size ? Math.max(size, saved.target) : size;
    },
    /**
     * Restores capacity released while idle, proportionally: a pool grows only
     * to what is in use (in-flight + waiting + one spare for this request),
     * capped at its saved target, and grows further as demand rises. With a
     * `lane`, only that lane's pools react: an IDE background job must not
     * re-warm idle agent workers (several GB) that no agent asked for.
     */
    demand(lane?: 'ide' | 'agent') {
      const at = deps.now();
      if (lane === undefined) { lastDemand.set('ide', at); lastDemand.set('agent', at); } else lastDemand.set(lane, at);
      const healthy = deps.resources().status === 'normal' && deps.memory?.()?.low !== true;
      const current = new Set(deps.pools());
      for (const [pool, saved] of targets) {
        const counts = current.has(pool) ? pool.counts() : null;
        if (!counts || counts.size !== saved.applied) { targets.delete(pool); continue; }
        if (lane !== undefined && (pool.lane ?? 'agent') !== lane) continue;
        const needed = Math.min(saved.target, Math.max(counts.busy + counts.waiting + 1, pinned(pool.lane ?? 'agent')));
        const next = Math.max(saved.applied, healthy ? needed : Math.min(1, saved.target));
        if (next !== saved.applied) {
          saved.applied = next;
          pool.resize(next);
        }
        if (healthy && saved.applied >= saved.target) targets.delete(pool);
      }
    },
    run() {
      deps.clearUnusedCaches();
      const pressure = deps.resources();
      const constrained = pressure.status === 'pressure'
        && (pressure.reasons.includes('low-memory') || pressure.reasons.includes('high-cpu'));
      for (const pool of deps.pools()) {
        if (pool.lane === 'ide') continue;
        const status = pool.counts();
        if (targets.has(pool) && targets.get(pool)!.applied !== status.size) targets.delete(pool);
        // Each session is judged by its own last use; pools lease the most
        // recently used session first, so surplus ones go stale and are released.
        let idle = status.sessions.filter((session) => session.state === 'idle' && !session.retiring
          && (constrained || deps.now() - (session.lastActiveAt ?? session.startedAt) >= deps.idleWorkerMs)).length;
        if (!constrained && deps.now() - lastDemand.get(pool.lane ?? 'agent')! < deps.idleWorkerMs) {
          // Recent demand in this lane keeps one spare beyond its in-flight work.
          const live = status.sessions.filter((session) => !session.retiring).length;
          idle = Math.min(idle, Math.max(0, live - (status.busy + status.waiting + 1)));
        }
        // A pinned run keeps its width; only memory/CPU pressure may go below it.
        const floor = constrained ? 0 : pinned(pool.lane ?? 'agent');
        if (floor > 0) idle = Math.min(idle, Math.max(0, status.sessions.filter((session) => !session.retiring).length - floor));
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
        const status = pool.counts();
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
    /**
     * Pin a lane at `count` sessions for an active run: restores released
     * capacity up to that width now and keeps idle retirement from shrinking
     * below it (memory/CPU pressure still can). Released by the returned
     * function or automatically once `untilMs` passes, so a stuck run cannot
     * hold capacity forever.
     */
    pin(lane: 'ide' | 'agent', count: number, untilMs: number): () => void {
      const id = ++nextPin;
      pins.set(id, { lane, count, until: untilMs });
      optimizer.demand(lane);
      return () => { pins.delete(id); };
    },
  };
  return optimizer;
}
