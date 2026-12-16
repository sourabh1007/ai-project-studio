import type { ResourceSnapshot } from '../resource-pressure/resource-pressure.js';

interface IdlePool {
  stats(): { size: number; sessions: Array<{ state: string; startedAt: number; lastActiveAt: number | null; retiring?: boolean }> };
  resize(size: number): void;
}
/** Only spare warm capacity is retired. Interactive terminals are never an input. */
export function createResourceOptimizer(deps: {
  now(): number;
  idleWorkerMs: number;
  resources(): ResourceSnapshot;
  pools(): Iterable<IdlePool>;
  clearUnusedCaches(): void;
}) {
  let lastDemand = deps.now();
  const targets = new Map<IdlePool, { target: number; applied: number }>();
  return {
    forget(pool: IdlePool) { targets.delete(pool); },
    demand() {
      lastDemand = deps.now();
      const healthy = deps.resources().status === 'normal';
      const current = new Set(deps.pools());
      for (const [pool, saved] of targets) {
        if (!current.has(pool) || pool.stats().size !== saved.applied) { targets.delete(pool); continue; }
        saved.applied = Math.max(saved.applied, healthy ? saved.target : Math.min(1, saved.target));
        pool.resize(saved.applied);
      }
      if (healthy) targets.clear();
    },
    run() {
      deps.clearUnusedCaches();
      const pressure = deps.resources();
      const constrained = pressure.status === 'pressure'
        && (pressure.reasons.includes('low-memory') || pressure.reasons.includes('high-cpu'));
      for (const pool of deps.pools()) {
        const status = pool.stats();
        if (targets.has(pool) && targets.get(pool)!.applied !== status.size) targets.delete(pool);
        const idle = status.sessions.filter((session) => session.state === 'idle' && !session.retiring
          && (constrained || deps.now() - Math.max(session.lastActiveAt ?? session.startedAt, lastDemand) >= deps.idleWorkerMs)).length;
        if (idle === 0) continue;
        if (!targets.has(pool)) targets.set(pool, { target: status.size, applied: status.size });
        const saved = targets.get(pool)!;
        saved.applied = Math.max(0, Math.min(status.size, status.sessions.filter((session) => !session.retiring).length) - idle);
        pool.resize(saved.applied);
      }
      for (const pool of targets.keys()) if (![...deps.pools()].includes(pool)) targets.delete(pool);
    },
  };
}
