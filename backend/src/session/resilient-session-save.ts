import type { Logger } from '../kernel/logger.js';

export interface ResilientSessionSaveDeps<T extends { id: string }> {
  save: (session: T) => void;
  exists: (id: string) => boolean;
  logger: Pick<Logger, 'warn' | 'error'>;
  schedule: (retry: () => void, ms: number) => void;
  maxAttempts?: number;
  baseDelayMs?: number;
}

export interface ResilientSessionSave<T extends { id: string }> {
  /** Saves a session that just started, retrying with backoff if storage refuses. */
  started(session: T): boolean;
  /** True while a started session's first save has not landed yet. */
  pending(id: string): boolean;
  /** Settles a pending session with its final state (an end that beat the retry). */
  settle(session: T): boolean;
}

/**
 * Keeps a starting console from being lost when the database is briefly
 * unavailable. A failed first save is retried with backoff; a retry is dropped
 * once any newer state of the session has been saved, so it never overwrites
 * fresher data; and an end that arrives before the first save lands is saved
 * instead of being ignored as a removed session.
 */
export function createResilientSessionSave<T extends { id: string }>(deps: ResilientSessionSaveDeps<T>): ResilientSessionSave<T> {
  const maxAttempts = deps.maxAttempts ?? 6;
  const baseDelayMs = deps.baseDelayMs ?? 250;
  const unsaved = new Map<string, T>();

  const attempt = (session: T, tries: number): boolean => {
    try {
      deps.save(session);
      unsaved.delete(session.id);
      return true;
    } catch (error) {
      if (tries + 1 >= maxAttempts) {
        unsaved.delete(session.id);
        deps.logger.error('Session could not be saved; it will not appear in the workspace', { sessionId: session.id, attempts: tries + 1, error });
        return false;
      }
      unsaved.set(session.id, session);
      const delay = baseDelayMs * 2 ** tries;
      deps.logger.warn('Saving a started session failed; retrying', { sessionId: session.id, attempt: tries + 1, retryInMs: delay, error });
      deps.schedule(() => {
        const latest = unsaved.get(session.id);
        if (!latest || deps.exists(session.id)) {
          unsaved.delete(session.id);
          return;
        }
        attempt(latest, tries + 1);
      }, delay);
      return false;
    }
  };

  return {
    started: (session) => attempt(session, 0),
    pending: (id) => unsaved.has(id),
    settle: (session) => {
      unsaved.set(session.id, session);
      return attempt(session, 0);
    },
  };
}
