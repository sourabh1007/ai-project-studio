import type { DatabaseSync } from 'node:sqlite';
import type {
  Session,
  SessionScope,
  SessionStatus,
} from '../session/session-contract.js';
import type { SessionKind } from '../provider/provider-contract.js';
import type { SessionRepo } from '../session/session-repo-port.js';
import { SESSION_INLINE_PROMPT_CHARS } from './db/schema.js';

interface SessionRow {
  id: string;
  feature_id: string;
  provider: string;
  github_account: string | null;
  requested_model: string;
  resolved_model: string | null;
  status: string;
  kind: string;
  scope: string;
  prompt: string;
  usage_file_path: string;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  exit_code: number | null;
  name: string | null;
  group_id: string | null;
  order_index: number;
  seq: number | null;
  worktree_path: string | null;
  branch: string | null;
}

function mapSession(row: SessionRow): Session {
  return {
    id: row.id,
    featureId: row.feature_id,
    name: row.name,
    provider: row.provider,
    ...(row.github_account ? { githubAccount: row.github_account } : {}),
    requestedModel: row.requested_model,
    resolvedModel: row.resolved_model,
    status: row.status as SessionStatus,
    kind: row.kind as SessionKind,
    scope: row.scope as SessionScope,
    groupId: row.group_id,
    orderIndex: row.order_index,
    seq: row.seq,
    prompt: row.prompt,
    usageFilePath: row.usage_file_path,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    exitCode: row.exit_code,
    worktreePath: row.worktree_path,
    branch: row.branch,
  };
}

/** Coerces a possibly-undefined value to a SQLite-bindable string or null. */
function textOrNull(value: string | null | undefined): string | null {
  return value ?? null;
}

/** Coerces a possibly-undefined/non-finite value to a bindable integer or null. */
function intOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.trunc(value)
    : null;
}

/** Session columns, with `prompt` resolved to the full text kept in `session_prompts` when it was too long to store inline. */
const FULL_COLUMNS = `s.id, s.feature_id, s.provider, s.github_account, s.requested_model, s.resolved_model, s.status, s.kind, s.scope,
  COALESCE(p.prompt, s.prompt) AS prompt, s.usage_file_path, s.created_at, s.started_at, s.ended_at, s.exit_code, s.name,
  s.group_id, s.order_index, s.seq, s.worktree_path, s.branch`;

/** SQLite-backed implementation of the SessionRepo port. */
export function createSessionRepo(db: DatabaseSync): SessionRepo {
  const upsert = db.prepare(
    `INSERT INTO sessions
      (id, feature_id, provider, requested_model, resolved_model, status, kind,
       scope, prompt, usage_file_path, created_at, started_at, ended_at, exit_code, name,
       group_id, order_index, worktree_path, branch, github_account, seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       CASE WHEN ? = 'feature'
         THEN (SELECT COALESCE(MAX(seq), 0) + 1 FROM sessions WHERE scope = 'feature')
         ELSE NULL END)
     ON CONFLICT(id) DO UPDATE SET
       feature_id = excluded.feature_id,
       provider = excluded.provider,
       github_account = excluded.github_account,
       requested_model = excluded.requested_model,
       resolved_model = excluded.resolved_model,
       status = excluded.status,
       kind = excluded.kind,
       scope = excluded.scope,
       prompt = excluded.prompt,
       usage_file_path = excluded.usage_file_path,
       created_at = excluded.created_at,
       started_at = excluded.started_at,
       ended_at = excluded.ended_at,
       exit_code = excluded.exit_code,
       name = excluded.name,
       group_id = excluded.group_id,
       order_index = excluded.order_index`,
  );
  const selectOne = db.prepare(`SELECT ${FULL_COLUMNS} FROM sessions s LEFT JOIN session_prompts p ON p.session_id = s.id WHERE s.id = ?`);
  const storeFullPrompt = db.prepare('INSERT OR REPLACE INTO session_prompts (session_id, prompt) VALUES (?, ?)');
  // A save carrying exactly the inline prefix (a listed copy) keeps the stored full prompt.
  const dropFullPrompt = db.prepare(`DELETE FROM session_prompts WHERE session_id = ?
    AND (SELECT prompt FROM sessions WHERE id = ?) IS NOT ?`);
  const deletePrompt = db.prepare('DELETE FROM session_prompts WHERE session_id = ?');
  const deletePromptsByFeature = db.prepare('DELETE FROM session_prompts WHERE session_id IN (SELECT id FROM sessions WHERE feature_id = ?)');
  const selectByFeature = db.prepare(
    `SELECT * FROM sessions
     WHERE feature_id = ? AND scope = 'feature'
     ORDER BY created_at, id`,
  );
  const selectByFeatureAll = db.prepare(
    `SELECT * FROM sessions
     WHERE feature_id = ?
     ORDER BY created_at, id`,
  );
  const selectAll = db.prepare('SELECT * FROM sessions ORDER BY created_at, id');
  // Indexed by sessions(status, provider): live-session lookups never scan history.
  const selectByStatus = db.prepare(
    'SELECT * FROM sessions WHERE status IN (SELECT value FROM json_each(?)) ORDER BY created_at, id',
  );
  const countVisible = db.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(status = 'running'), 0) AS running
       FROM sessions WHERE scope != 'internal'`,
  );
  const updateName = db.prepare('UPDATE sessions SET name = ? WHERE id = ?');
  const updateWorktree = db.prepare(
    'UPDATE sessions SET worktree_path = ?, branch = ? WHERE id = ?',
  );
  const updatePlacement = db.prepare(
    `UPDATE sessions SET feature_id = ?, group_id = ?, order_index = ?,
      worktree_path = CASE WHEN feature_id = ? THEN worktree_path ELSE NULL END,
      branch = CASE WHEN feature_id = ? THEN branch ELSE NULL END WHERE id = ?`,
  );
  const deleteOne = db.prepare('DELETE FROM sessions WHERE id = ?');
  const deleteByFeature = db.prepare('DELETE FROM sessions WHERE feature_id = ?');

  return {
    save(session) {
      const oversized = session.prompt.length > SESSION_INLINE_PROMPT_CHARS;
      const inline = oversized ? session.prompt.slice(0, SESSION_INLINE_PROMPT_CHARS) : session.prompt;
      if (oversized) storeFullPrompt.run(session.id, session.prompt);
      else dropFullPrompt.run(session.id, session.id, inline);
      upsert.run(
        session.id,
        session.featureId,
        session.provider,
        session.requestedModel,
        textOrNull(session.resolvedModel),
        session.status,
        session.kind,
        session.scope ?? 'feature',
        inline,
        session.usageFilePath,
        session.createdAt,
        textOrNull(session.startedAt),
        textOrNull(session.endedAt),
        intOrNull(session.exitCode),
        textOrNull(session.name),
        textOrNull(session.groupId),
        intOrNull(session.orderIndex) ?? 0,
        textOrNull(session.worktreePath),
        textOrNull(session.branch),
        textOrNull(session.githubAccount),
        // Scope again for the seq CASE: hidden (internal) sessions get a NULL
        // ordinal so they never consume a user-visible "Session #N"; only
        // feature-scoped sessions advance the displayed sequence.
        session.scope ?? 'feature',
      );
    },
    get(id) {
      const row = selectOne.get(id) as SessionRow | undefined;
      return row ? mapSession(row) : null;
    },
    listByFeature(featureId) {
      return (selectByFeature.all(featureId) as unknown as SessionRow[]).map(mapSession);
    },
    listByFeatureAll(featureId) {
      return (selectByFeatureAll.all(featureId) as unknown as SessionRow[]).map(mapSession);
    },
    listAll() {
      return (selectAll.all() as unknown as SessionRow[]).map(mapSession);
    },
    listByStatus(statuses) {
      return (selectByStatus.all(JSON.stringify(statuses)) as unknown as SessionRow[]).map(mapSession);
    },
    countVisible() {
      const row = countVisible.get() as { total: number; running: number };
      return { total: Number(row.total), running: Number(row.running) };
    },
    rename(id, name) {
      updateName.run(textOrNull(name), id);
    },
    setWorktree(id, worktree) {
      updateWorktree.run(worktree.path, worktree.branch, id);
    },
    updatePlacement(id, placement) {
      updatePlacement.run(
        placement.featureId,
        textOrNull(placement.groupId),
        intOrNull(placement.orderIndex) ?? 0,
        placement.featureId,
        placement.featureId,
        id,
      );
    },
    delete(id) {
      deletePrompt.run(id);
      deleteOne.run(id);
    },
    deleteByFeature(featureId) {
      deletePromptsByFeature.run(featureId);
      deleteByFeature.run(featureId);
    },
  };
}
