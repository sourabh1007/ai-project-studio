import type { SessionKind } from '../provider/provider-contract.js';

export type { SessionKind };

/**
 * Controls whether a persisted session belongs to the user-facing feature
 * timeline. Internal sessions still use `kind` for usage accounting.
 */
export type SessionScope = 'feature' | 'internal';

/** Lifecycle status of a session. */
export type SessionStatus =
  | 'created'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** A persisted AI session belonging to a feature. */
export interface Session {
  id: string;
  featureId: string;
  /** User-editable display name; null falls back to the ordinal label. */
  name: string | null;
  provider: string;
  /** Saved github.com login for this session; credentials stay in the native keyring. */
  githubAccount?: string | null;
  /** Model requested by the user (may be 'auto'). */
  requestedModel: string;
  /** Model actually used, discovered from usage telemetry; null until known. */
  resolvedModel: string | null;
  status: SessionStatus;
  kind: SessionKind;
  /** Defaults to `feature` for records created before scoped sessions. */
  scope?: SessionScope;
  /** Container group within the feature; null = directly under the feature. */
  groupId?: string | null;
  /** Sort position within its container (the feature root or a group). */
  orderIndex?: number;
  /**
   * Immutable, workspace-global creation ordinal assigned once when the session
   * is first persisted. Drives the "Session #N" fallback label so it stays
   * stable when the session is moved between features or reordered — a move
   * only changes placement, never identity. Null for legacy rows created before
   * the column existed (the UI then falls back to positional numbering).
   */
  seq?: number | null;
  prompt: string;
  /** Read-side fallback title derived from CLI history when prompt is empty. */
  workTitle?: string | null;
  /** Absolute/relative path of this session's OTel usage file. */
  usageFilePath: string;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  /**
   * Previously recorded dedicated session copy, preserved for existing sessions
   * and feature-deletion cleanup. New sessions share the repository or PR
   * checkout and leave this null; a shared checkout is never owned by a session.
   */
  worktreePath?: string | null;
  /**
   * The branch/ref the session's checkout was created on: the PR branch for a
   * PR feature, otherwise master. Recorded so a
   * feature-deletion consent prompt can name the exact local copies removed.
   */
  branch?: string | null;
}

/** Request to start a new session under a feature. */
export interface StartSessionRequest {
  onExecutionPhase?: (phase: 'admission' | 'preparing' | 'dispatched') => void;
  promptRefs?: readonly string[];
  featureId: string;
  operationId?: string;
  providerId?: string;
  model?: string;
  prompt: string;
  /** Absolute paths attached to the provider's initial prompt. */
  attachments?: readonly string[];
  kind?: SessionKind;
  scope?: SessionScope;
  cwd?: string;
  /** Restrict the run to zero tools (pure prompt→text completion). */
  noTools?: boolean;
  /**
   * Optional operations-board metadata for background `meta` launches that do
   * not go through the recording MetaRunner (feature/session summaries, context
   * merge). The real launcher ignores these; a recording launcher decorator
   * reads them so every metasession is visible in the operations history.
   */
  purpose?: string;
  label?: string;
  /**
   * Aborts provider launch or kills the started run when the caller no longer
   * wants the session (for example a cancelled metasession action).
   */
  signal?: AbortSignal;
}
