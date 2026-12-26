import type { Session, SessionStatus } from './session-contract.js';

/** Persistence port for sessions. Implemented by the persistence module. */
export interface SessionRepo {
  /** Insert or update a session by id. */
  save(session: Session): void;
  get(id: string): Session | null;
  /**
   * List reads return long prompts cut to their inline prefix (see
   * `SESSION_INLINE_PROMPT_CHARS`); {@link get} returns the full prompt.
   * Saving a listed copy keeps the stored full prompt, but prefer saving a
   * session read with {@link get}.
   */
  listByFeature(featureId: string): Session[];
  /**
   * Every session for a feature including internal-scope ones (e.g. PR review
   * metasessions). Used by analytics so headless AI work is counted, unlike
   * {@link listByFeature} which hides internal sessions from feature views.
   */
  listByFeatureAll(featureId: string): Session[];
  /**
   * Every session. Only for whole-workspace passes that genuinely need all
   * rows (startup migrations, import de-duplication, worktree safety checks);
   * request paths use the indexed {@link listByStatus} or {@link countVisible}.
   */
  listAll(): Session[];
  /** Sessions in any of the given statuses (indexed); e.g. live ones for reconciliation. */
  listByStatus(statuses: readonly SessionStatus[]): Session[];
  /** Counts of user-visible (non-internal) sessions without materializing them. */
  countVisible(): { total: number; running: number };
  /** Updates only the display name; null reverts to the ordinal label. */
  rename(id: string, name: string | null): void;
  /**
   * Records the dedicated worktree provisioned for a session (its path and the
   * branch it started on), set lazily the first time the session's terminal
   * launches.
   */
  setWorktree(id: string, worktree: { path: string; branch: string }): void;
  /** Re-homes a session to a container and sets its sort position. */
  updatePlacement(
    id: string,
    placement: { featureId: string; groupId: string | null; orderIndex: number },
  ): void;
  delete(id: string): void;
  deleteByFeature(featureId: string): void;
}
