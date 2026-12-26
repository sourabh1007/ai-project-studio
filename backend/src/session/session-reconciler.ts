import type { Clock } from '../kernel/clock.js';
import type { SessionRepo } from './session-repo-port.js';
import { isTerminal } from './session-state-machine.js';

/**
 * Reconciles sessions left in a non-terminal state by a previous run. When the
 * app exits, any live CLI processes die but their session rows stay `created`
 * or `running`, which then falsely count as "active" and make time-spent grow
 * forever. On startup we transition every such orphan to `cancelled` and stamp
 * an end time so counts and durations reflect reality.
 */
interface SessionReconciler {
  /** Reconciles orphaned sessions, returning how many were updated. */
  reconcileOrphans(): number;
  /**
   * One-time cleanup for IDE background meta sessions (summaries, context
   * merge) that older builds persisted with the default `feature` scope, so
   * they surfaced as real user sessions in the Explorer and reappeared after
   * every restart. Re-scopes every `meta` session to `internal` so it is
   * hidden like all other background operations. Returns how many were updated.
   */
  hideBackgroundMetaSessions(): number;
}

interface SessionReconcilerDeps {
  sessions: SessionRepo;
  clock: Clock;
}

export function createSessionReconciler(
  deps: SessionReconcilerDeps,
): SessionReconciler {
  const { sessions, clock } = deps;
  return {
    reconcileOrphans() {
      const endedAt = clock.isoNow();
      let reconciled = 0;
      for (const listed of sessions.listByStatus(['created', 'running'])) {
        // Listed rows carry a prompt preview; save the full row so it is never truncated.
        const session = sessions.get(listed.id);
        if (!session || isTerminal(session.status)) {
          continue;
        }
        sessions.save({
          ...session,
          status: 'cancelled',
          endedAt: session.endedAt ?? endedAt,
        });
        reconciled += 1;
      }
      return reconciled;
    },
    hideBackgroundMetaSessions() {
      let hidden = 0;
      for (const listed of sessions.listAll()) {
        const session = listed.kind === 'meta' && listed.scope !== 'internal' ? sessions.get(listed.id) : null;
        if (!session) {
          continue;
        }
        sessions.save({ ...session, scope: 'internal' });
        hidden += 1;
      }
      return hidden;
    },
  };
}
