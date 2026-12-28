import type { DatabaseSync } from 'node:sqlite';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** A single table's name and idempotent `CREATE TABLE IF NOT EXISTS` DDL. */
interface TableSchema {
  readonly name: string;
  readonly ddl: string;
  /** Runs only for a new table, atomically with creation so interrupted backfills retry. */
  readonly initialize?: string;
}

/**
 * A logically-grouped database file. The workspace is split across several
 * SQLite files instead of one monolithic database so high-volume, append-heavy
 * data (usage analytics, transcripts, task plans) lives apart from the small
 * core catalog. Files are stitched back together with `ATTACH DATABASE`, so
 * every group is reachable through one connection and cross-group queries keep
 * working as long as table names stay globally unique.
 */
interface DatabaseGroup {
  /** Attach alias / SQLite schema name. `main` is the primary file. */
  readonly schema: string;
  /** Sibling filename for non-primary groups; `null` for the primary file. */
  readonly file: string | null;
  readonly tables: readonly TableSchema[];
}

const LEGACY_USAGE_CAPTURE_ROWS_TURN_INDEX = 'idx_usage_capture_rows_session_turn';
const USAGE_CAPTURE_ROWS_TURN_INDEX = 'idx_usage_capture_rows_turn';

const USAGE_EVENTS_COLUMNS = [
  'session_id',
  'feature_id',
  'turn_index',
  'kind',
  'provider',
  'requested_model',
  'resolved_model',
  'operation',
  'input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'cost',
  'credits',
  'nano_aiu',
  'service_request_id',
  'started_at',
  'ended_at',
] as const;

const TRANSCRIPTS_COLUMNS = ['session_id', 'stdout', 'stderr', 'exit_code'] as const;
const SUMMARIES_COLUMNS = ['feature_id', 'content', 'created_at'] as const;
const SESSION_SUMMARIES_COLUMNS = ['session_id', 'content', 'created_at'] as const;
const SESSION_FILES_COLUMNS = ['session_id', 'path', 'tool', 'first_seen_at'] as const;

const PR_REVIEW_COLUMNS = [
  'feature_id',
  'repo_id',
  'pull_number',
  'pull_title',
  'pull_url',
  'worktree_path',
  'base_branch',
  'status',
  'summary',
  'core_analysis',
  'changed_files',
  'created_at',
  'updated_at',
  'generated_at',
  'failure_message',
  'failed_at',
  'document',
] as const;

const LEGACY_PR_REVIEW_COLUMNS = [
  'feature_id',
  'repo_id',
  'pull_number',
  'pull_title',
  'pull_url',
  'worktree_path',
  'base_branch',
  'status',
  'summary',
  'core_analysis',
  'changed_files',
  'created_at',
  'updated_at',
  'generated_at',
  'failure_message',
  'failed_at',
] as const;

const FEATURE_TASK_COLUMNS = [
  'id',
  'feature_id',
  'title',
  'detail',
  'status',
  'position',
  'created_at',
] as const;

const AUTOMATIONS_COLUMNS = [
  'id',
  'name',
  'mode',
  'status',
  'origin_session_id',
  'origin_feature_id',
  'check_spec',
  'condition_spec',
  'action_spec',
  'interval_ms',
  'max_runs',
  'run_count',
  'progress',
  'planned_steps',
  'last_occurrence_key',
  'created_at',
  'updated_at',
  'last_checked_at',
  'next_run_at',
  'failure',
] as const;

const AUTOMATION_RUN_COLUMNS = [
  'id',
  'automation_id',
  'source',
  'phase',
  'scheduled_for_at',
  'occurrence_key',
  'dedupe_key',
  'started_at',
  'dispatched_at',
  'ended_at',
  'triggered',
  'status',
  'detail',
  'session_id',
  'report',
  'acknowledged_run_ids',
  'acknowledged_snapshot_run_ids',
  'resolved_by_run_id',
  'output',
] as const;

const PRE_RUN_OUTPUT_AUTOMATION_RUN_COLUMNS = AUTOMATION_RUN_COLUMNS.filter(
  (column) => column !== 'output',
);

const SUBAGENT_COLUMNS = [
  'id',
  'automation_id',
  'origin_session_id',
  'origin_feature_id',
  'task',
  'status',
  'progress',
  'result',
  'session_id',
  'created_at',
  'updated_at',
] as const;

const CORE_TABLES: readonly TableSchema[] = [
  {
    name: 'features',
    ddl: `CREATE TABLE IF NOT EXISTS features (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL,
    summary TEXT
  )`,
  },
  {
    name: 'sessions',
    ddl: `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    feature_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    github_account TEXT,
    requested_model TEXT NOT NULL,
    resolved_model TEXT,
    status TEXT NOT NULL,
    kind TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'feature',
    prompt TEXT NOT NULL,
    usage_file_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT,
    exit_code INTEGER,
    name TEXT
  )`,
  },
  {
    name: 'session_prompts',
    ddl: `CREATE TABLE IF NOT EXISTS session_prompts (
    session_id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL
  )`,
  },
  {
    name: 'feature_groups',
    ddl: `CREATE TABLE IF NOT EXISTS feature_groups (
    id TEXT PRIMARY KEY,
    feature_id TEXT NOT NULL,
    parent_group_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('subcategory', 'pr')),
    name TEXT NOT NULL,
    pr_number INTEGER,
    pr_url TEXT,
    order_index INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  },
  {
    name: 'repositories',
    ddl: `CREATE TABLE IF NOT EXISTS repositories (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    remote_url TEXT NOT NULL,
    name TEXT NOT NULL,
    local_path TEXT NOT NULL,
    default_branch TEXT,
    created_at TEXT NOT NULL
  )`,
  },
  {
    // Kept in the same file as `repositories` so the ON DELETE CASCADE foreign
    // key is enforced (SQLite cannot enforce FKs across attached databases).
    name: 'repository_contexts',
    ddl: `CREATE TABLE IF NOT EXISTS repository_contexts (
    repo_id TEXT PRIMARY KEY REFERENCES repositories(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (
      status IN ('pending', 'generating', 'ready', 'stale', 'failed')
    ),
    content TEXT,
    source_revision TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    generation_started_at TEXT,
    generated_at TEXT,
    failure_code TEXT,
    failure_message TEXT,
    failed_at TEXT,
    failure_retryable INTEGER CHECK (
      failure_retryable IS NULL OR failure_retryable IN (0, 1)
    ),
    failure_step TEXT,
    steps TEXT NOT NULL DEFAULT '[]'
  )`,
  },
  {
    // Kept alongside `repositories` so the ON DELETE CASCADE foreign key drops a
    // repo's persisted insights snapshot when the repository itself is removed.
    name: 'repo_insights',
    ddl: `CREATE TABLE IF NOT EXISTS repo_insights (
    repo_id TEXT PRIMARY KEY REFERENCES repositories(id) ON DELETE CASCADE,
    snapshot TEXT NOT NULL,
    generated_at TEXT NOT NULL
  )`,
  },
  {
    name: 'skills',
    ddl: `CREATE TABLE IF NOT EXISTS skills (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    instructions TEXT NOT NULL,
    removal_instructions TEXT NOT NULL DEFAULT '',
    recommended_scope TEXT NOT NULL DEFAULT 'any',
    created_at TEXT NOT NULL
  )`,
  },
  {
    name: 'skill_attachments',
    ddl: `CREATE TABLE IF NOT EXISTS skill_attachments (
    id TEXT PRIMARY KEY,
    skill_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  },
  {
    // Central, layered shared-context documents (workspace/repo/feature). A
    // single curated markdown blob per scope, mirroring `repository_contexts`.
    // Kept in the core catalog since it is small and read on every launch.
    name: 'context_documents',
    ddl: `CREATE TABLE IF NOT EXISTS context_documents (
    scope TEXT NOT NULL CHECK (scope IN ('workspace', 'repo', 'feature')),
    scope_id TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL CHECK (updated_by IN ('merge', 'manual', 'import')),
    PRIMARY KEY (scope, scope_id)
  )`,
  },
  {
    // Persisted, user-editable configuration overrides keyed by namespace. Each
    // row stores a partial JSON patch that is deep-merged over the module's
    // compiled defaults at startup, so the Settings UI can reconfigure any
    // module without touching code or environment variables.
    name: 'config_overrides',
    ddl: `CREATE TABLE IF NOT EXISTS config_overrides (
    namespace TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  },
  {
    // Attaches an agent (e.g. the Review Board) to a feature. Attachments are
    // the source of truth for which agents render on a feature; mirrors the
    // skill_attachments shape.
    name: 'agent_attachments',
    ddl: `CREATE TABLE IF NOT EXISTS agent_attachments (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    feature_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  },
  {
    // Durable client operation keys: one row per (scope, key) so a retried or
    // reloaded create replays its original result instead of duplicating.
    name: 'client_operations',
    ddl: `CREATE TABLE IF NOT EXISTS client_operations (
    scope TEXT NOT NULL,
    op_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'succeeded')),
    status INTEGER,
    response_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (scope, op_key)
  )`,
  },
  {
    // One row per completed one-shot agent backfill (e.g. auto-attaching the
    // Review Board to pre-existing PR features exactly once), so a later detach
    // is never undone by a subsequent startup.
    name: 'agent_backfill_state',
    ddl: `CREATE TABLE IF NOT EXISTS agent_backfill_state (
    key TEXT PRIMARY KEY,
    completed_at TEXT NOT NULL
  )`,
  },
  {
    // One row per New Task agent run, keyed by the backing agent attachment id.
    // Holds the captured problem/context, the reviewed plan, and the lifecycle
    // through to the opened PR + its nested review feature ("PR task").
    name: 'new_task_runs',
    ddl: `CREATE TABLE IF NOT EXISTS new_task_runs (
    id TEXT PRIMARY KEY,
    feature_id TEXT NOT NULL,
    problem TEXT NOT NULL,
    context TEXT NOT NULL,
    plan TEXT,
    status TEXT NOT NULL,
    branch TEXT,
    pr_number INTEGER,
    pr_url TEXT,
    review_feature_id TEXT,
    error TEXT,
    agents TEXT,
    plan_log TEXT,
    title TEXT,
    summary TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  },
  {
    // One row per Bug Bash agent run, keyed by the backing agent attachment id.
    // Holds the captured feature/setup info, the generated scenarios (with their
    // results once run) and the compiled report, plus the per-run tester team.
    name: 'bug_bash_runs',
    ddl: `CREATE TABLE IF NOT EXISTS bug_bash_runs (
    id TEXT PRIMARY KEY,
    history_json TEXT,
    feature_id TEXT NOT NULL,
    feature_info TEXT NOT NULL,
    setup_info TEXT NOT NULL,
    other_info TEXT NOT NULL DEFAULT '',
    prerequisites TEXT,
    scenarios TEXT,
    report TEXT,
    status TEXT NOT NULL,
    error TEXT,
    agents TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  },
];

const USAGE_TABLES: readonly TableSchema[] = [
  {
    name: 'meta_capacity_history',
    ddl: 'CREATE TABLE IF NOT EXISTS meta_capacity_history (id INTEGER PRIMARY KEY CHECK(id = 1), snapshot TEXT NOT NULL)',
  },
  {
    name: 'resource_history',
    ddl: 'CREATE TABLE IF NOT EXISTS resource_history (id INTEGER PRIMARY KEY CHECK(id = 1), snapshot TEXT NOT NULL)',
  },
  {
    name: 'usage_events',
    ddl: `CREATE TABLE IF NOT EXISTS usage_events (
    session_id TEXT NOT NULL,
    feature_id TEXT NOT NULL,
    turn_index INTEGER NOT NULL,
    kind TEXT NOT NULL,
    provider TEXT NOT NULL,
    requested_model TEXT NOT NULL,
    resolved_model TEXT NOT NULL,
    operation TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    reasoning_output_tokens INTEGER NOT NULL,
    cost REAL,
    credits REAL,
    nano_aiu INTEGER,
    charge_provenance TEXT,
    charge_unit TEXT,
    usd_estimate REAL,
    native_session_id TEXT,
    native_message_id TEXT,
    service_request_id TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    PRIMARY KEY (session_id, turn_index)
  )`,
  },
  {
    name: 'mcp_observed_calls',
    ddl: `CREATE TABLE IF NOT EXISTS mcp_observed_calls (
    feature_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    server TEXT NOT NULL,
    tool TEXT NOT NULL DEFAULT '',
    call_id TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('built-in', 'configured', 'unknown')),
    scope TEXT NOT NULL CHECK (scope IN ('feature', 'internal')),
    recorded_at TEXT NOT NULL,
    duration_ms INTEGER,
    outcome TEXT NOT NULL DEFAULT 'unknown' CHECK (outcome IN ('succeeded', 'failed', 'unknown')),
    PRIMARY KEY (provider, session_id, call_id)
  )`,
  },
  {
    name: 'skill_usage',
    ddl: `CREATE TABLE IF NOT EXISTS skill_usage (
      event_id TEXT NOT NULL, feature_id TEXT NOT NULL, session_id TEXT NOT NULL,
      provider TEXT NOT NULL, repo_id TEXT, identity TEXT NOT NULL, name TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('repository', 'ide', 'cli', 'unknown')),
      kind TEXT NOT NULL CHECK (kind IN ('invocation', 'context-prepared', 'context-injected')),
      scope TEXT NOT NULL CHECK (scope IN ('feature', 'internal')),
      input_tokens INTEGER, output_tokens INTEGER, nano_aiu INTEGER, recorded_at TEXT NOT NULL,
      PRIMARY KEY (provider, session_id, event_id)
    )`,
  },
  {
    name: 'mcp_server_usage',
    ddl: `CREATE TABLE IF NOT EXISTS mcp_server_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feature_id TEXT NOT NULL,
    session_id TEXT,
    provider TEXT NOT NULL,
    server TEXT NOT NULL,
    calls INTEGER NOT NULL,
    input_bytes INTEGER NOT NULL,
    output_bytes INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    recorded_at TEXT NOT NULL
  )`,
  },
  {
    // Durable MCP/skill log capture progress per CLI session log. `complete`
    // sources are only stat-checked (size/mtime/file identity) on a slow sweep.
    name: 'mcp_log_checkpoints',
    ddl: `CREATE TABLE IF NOT EXISTS mcp_log_checkpoints (
    source_key TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    session_id TEXT NOT NULL,
    offset INTEGER NOT NULL,
    skipping INTEGER NOT NULL,
    cursor_file_id TEXT,
    file_size INTEGER,
    file_mtime_ms INTEGER,
    file_id TEXT,
    complete INTEGER NOT NULL DEFAULT 0,
    partial_reported INTEGER NOT NULL DEFAULT 0
  )`,
  },
  {
    name: 'mcp_auth_observations',
    ddl: `CREATE TABLE IF NOT EXISTS mcp_auth_observations (
    key TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('unknown', 'required', 'expired', 'ready')),
    interrupted INTEGER NOT NULL DEFAULT 0,
    rejected INTEGER NOT NULL DEFAULT 0,
    checked_at TEXT,
    message TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  )`,
  },
  {
    name: 'meta_usage_records',
    ddl: `CREATE TABLE IF NOT EXISTS meta_usage_records (
    session_id TEXT PRIMARY KEY,
    feature_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    requested_model TEXT NOT NULL,
    resolved_model TEXT,
    transport TEXT NOT NULL CHECK (transport IN ('warm-acp')),
    provider_session_id TEXT,
    purpose TEXT,
    label TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    nano_aiu INTEGER,
    credits REAL,
    captured_at TEXT NOT NULL
  )`,
  },
  {
    name: 'prompt_context_events',
    ddl: `CREATE TABLE IF NOT EXISTS prompt_context_events (
      event_id TEXT PRIMARY KEY, prompt_refs_json TEXT NOT NULL,
      session_id TEXT NOT NULL, provider_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('context-prepared', 'context-injected')),
      recorded_at TEXT NOT NULL
    )`,
  },
  {
    name: 'meta_operations',
    ddl: `CREATE TABLE IF NOT EXISTS meta_operations (
    operation_id TEXT PRIMARY KEY,
    correlation_json TEXT,
    prompt_refs_json TEXT,
    feature_id TEXT NOT NULL,
    automation_id TEXT,
    origin_session_id TEXT,
    provider_id TEXT,
    requested_model TEXT,
    resolved_model TEXT,
    session_id TEXT,
    provider_session_id TEXT,
    session_ids_json TEXT NOT NULL DEFAULT '[]',
    transport TEXT NOT NULL DEFAULT 'unknown' CHECK (
      transport IN ('unknown', 'session', 'warm-acp')
    ),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (
      state IN ('pending', 'running', 'interrupted', 'failed', 'completed')
    ),
    outcome TEXT NOT NULL DEFAULT 'unknown' CHECK (
      outcome IN ('not-dispatched', 'unknown', 'returned')
    ),
    purpose TEXT,
    label TEXT,
    result_text TEXT,
    error_message TEXT,
    usage_state TEXT NOT NULL DEFAULT 'unknown' CHECK (
      usage_state IN ('unknown', 'unsupported', 'partial', 'recorded')
    ),
    usage_json TEXT,
    request_usage_json TEXT,
    execution_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  )`,
  },
  {
    name: 'meta_operation_sessions',
    ddl: `CREATE TABLE IF NOT EXISTS meta_operation_sessions (
    session_id TEXT NOT NULL,
    operation_id TEXT NOT NULL REFERENCES meta_operations(operation_id) ON DELETE CASCADE,
    PRIMARY KEY (session_id, operation_id)
  )`,
    initialize: `INSERT INTO usage.meta_operation_sessions (session_id, operation_id)
      SELECT origin_session_id, operation_id FROM usage.meta_operations WHERE origin_session_id IS NOT NULL
      UNION SELECT session_id, operation_id FROM usage.meta_operations WHERE session_id IS NOT NULL
      UNION SELECT identity.value, operation.operation_id
        FROM usage.meta_operations AS operation, json_each(operation.session_ids_json) AS identity
        WHERE identity.type = 'text'`,
  },
  {
    name: 'usage_capture_state',
    ddl: `CREATE TABLE IF NOT EXISTS usage_capture_state (
    session_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    cursor TEXT,
    append_cursor TEXT,
    replay_cursor INTEGER,
    final_scan INTEGER NOT NULL DEFAULT 0,
    replay_clean INTEGER NOT NULL DEFAULT 0,
    source_done INTEGER NOT NULL DEFAULT 0,
    replay_done INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (
      status IN ('pending', 'retrying', 'unsupported', 'complete')
    ),
    reason TEXT
  )`,
  },
  {
    name: 'usage_capture_rows',
    ddl: `CREATE TABLE IF NOT EXISTS usage_capture_rows (
    session_id TEXT NOT NULL,
    source_key TEXT NOT NULL,
    turn_index INTEGER NOT NULL,
    fingerprint TEXT,
    event_payload TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (session_id, source_key)
  )`,
  },
  {
    // Summarized usage that outlives the session/feature it came from. When a
    // session is deleted (individually or as part of a feature deletion) its
    // live usage_events and meta_usage_records are rolled up into day/model/
    // provider buckets here BEFORE the detail rows are purged, so monthly and
    // yearly totals never drop when history is pruned. `feature_id` is retained
    // (and `feature_name` snapshotted) so a still-living feature keeps crediting
    // deleted sub-sessions, while global rollups survive whole-feature deletion.
    name: 'retained_usage',
    ddl: `CREATE TABLE IF NOT EXISTS retained_usage (
    id TEXT PRIMARY KEY,
    feature_id TEXT,
    feature_name TEXT,
    session_id TEXT,
    session_kind TEXT NOT NULL,
    scope TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('cli', 'meta')),
    reason TEXT NOT NULL,
    provider TEXT NOT NULL,
    resolved_model TEXT NOT NULL,
    day TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    reasoning_output_tokens INTEGER NOT NULL,
    cost REAL,
    credits REAL,
    nano_aiu INTEGER,
    usd_estimate REAL,
    purpose TEXT,
    label TEXT,
    retained_at TEXT NOT NULL
  )`,
  },
];

const CONTENT_TABLES: readonly TableSchema[] = [
  {
    name: 'transcripts',
    ddl: `CREATE TABLE IF NOT EXISTS transcripts (
    session_id TEXT PRIMARY KEY,
    stdout TEXT NOT NULL,
    stderr TEXT NOT NULL,
    exit_code INTEGER
  )`,
  },
  {
    name: 'summaries',
    ddl: `CREATE TABLE IF NOT EXISTS summaries (
    feature_id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  },
  {
    name: 'session_summaries',
    ddl: `CREATE TABLE IF NOT EXISTS session_summaries (
    session_id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  },
  {
    name: 'session_files',
    ddl: `CREATE TABLE IF NOT EXISTS session_files (
    session_id TEXT NOT NULL,
    path TEXT NOT NULL,
    tool TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY (session_id, path)
  )`,
  },
  {
    name: 'pr_reviews',
    ddl: `CREATE TABLE IF NOT EXISTS pr_reviews (
    feature_id TEXT PRIMARY KEY,
    repo_id TEXT NOT NULL,
    pull_number INTEGER NOT NULL,
    pull_title TEXT NOT NULL,
    pull_url TEXT NOT NULL,
    worktree_path TEXT NOT NULL,
    base_branch TEXT,
    status TEXT NOT NULL,
    summary TEXT,
    core_analysis TEXT,
    changed_files INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    generated_at TEXT,
    failure_message TEXT,
    failed_at TEXT,
    document TEXT
  )`,
  },
];

const TASK_TABLES: readonly TableSchema[] = [
  {
    name: 'planner_tracking_settings',
    ddl: 'CREATE TABLE IF NOT EXISTS planner_tracking_settings (id INTEGER PRIMARY KEY CHECK(id = 1), enabled INTEGER NOT NULL)',
  },
  {
    name: 'planner_tracking_cursors',
    ddl: 'CREATE TABLE IF NOT EXISTS planner_tracking_cursors (feature_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, retry_after INTEGER NOT NULL)',
  },
  {
    // Links deliberately outlive a removed task, preventing automatic resurrection.
    name: 'planner_tracked_work',
    ddl: `CREATE TABLE IF NOT EXISTS planner_tracked_work (
      work_key TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE, repo_id TEXT,
      feature_id TEXT NOT NULL, generated_json TEXT NOT NULL, locked_json TEXT NOT NULL,
      provenance_json TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  },
  {
    // Teams meeting involvement; documents hold per-source facts, columns drive the bounded work queues.
    name: 'meeting_records',
    ddl: `CREATE TABLE IF NOT EXISTS meeting_records (
      id TEXT PRIMARY KEY, start_at TEXT NOT NULL, end_at TEXT NOT NULL, is_excluded INTEGER NOT NULL,
      probe_next_at INTEGER, summary_pending INTEGER NOT NULL, task_dirty INTEGER NOT NULL,
      document TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  },
  {
    name: 'meeting_settings',
    ddl: 'CREATE TABLE IF NOT EXISTS meeting_settings (id INTEGER PRIMARY KEY CHECK(id = 1), enabled INTEGER NOT NULL, state TEXT NOT NULL)',
  },
  {
    name: 'meeting_workiq_days',
    ddl: `CREATE TABLE IF NOT EXISTS meeting_workiq_days (
      day TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
      asked_at INTEGER NOT NULL, retry_after INTEGER NOT NULL, failures INTEGER NOT NULL
    )`,
  },
  {
    name: 'feature_tasks',
    ddl: `CREATE TABLE IF NOT EXISTS feature_tasks (
    id TEXT PRIMARY KEY,
    feature_id TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    status TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  },
  {
    name: 'planner_tasks',
    ddl: `CREATE TABLE IF NOT EXISTS planner_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL,
    priority TEXT NOT NULL,
    status TEXT NOT NULL,
    kind TEXT NOT NULL,
    pr_url TEXT NOT NULL,
    date TEXT NOT NULL,
    repo_id TEXT,
    launch_kind TEXT,
    feature_id TEXT,
    session_id TEXT,
    launch_label TEXT,
    backlogged_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  },
];

const AUTOMATIONS_TABLE: TableSchema = {
  name: 'automations',
  ddl: `CREATE TABLE IF NOT EXISTS automations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('short', 'long')),
    status TEXT NOT NULL CHECK (
      status IN (
        'active', 'paused', 'needs-auth', 'completed', 'failed', 'cancelled'
      )
    ),
    origin_session_id TEXT,
    origin_feature_id TEXT,
    check_spec TEXT NOT NULL,
    condition_spec TEXT NOT NULL,
    action_spec TEXT NOT NULL,
    interval_ms INTEGER NOT NULL,
    max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0,
    progress TEXT,
    planned_steps TEXT NOT NULL DEFAULT '[]',
    last_occurrence_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_checked_at TEXT,
    next_run_at TEXT,
    failure TEXT
  )`,
};

const AUTOMATION_TABLES: readonly TableSchema[] = [
  AUTOMATIONS_TABLE,
  {
    name: 'automation_runs',
    ddl: `CREATE TABLE IF NOT EXISTS automation_runs (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'scheduled' CHECK (
      source IN ('scheduled', 'manual')
    ),
    phase TEXT NOT NULL DEFAULT 'finished' CHECK (
      phase IN (
        'queued', 'checking', 'acting', 'finished',
        'cancelled', 'interrupted', 'uncertain'
      )
    ),
    scheduled_for_at TEXT,
    occurrence_key TEXT,
    dedupe_key TEXT,
    started_at TEXT NOT NULL,
    dispatched_at TEXT,
    ended_at TEXT,
    triggered INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('ok', 'failed', 'skipped')),
    detail TEXT,
    session_id TEXT,
    report TEXT,
    acknowledged_run_ids TEXT,
    acknowledged_snapshot_run_ids TEXT,
    resolved_by_run_id TEXT,
    output TEXT
  )`,
  },
  {
    name: 'subagents',
    ddl: `CREATE TABLE IF NOT EXISTS subagents (
    id TEXT PRIMARY KEY,
    automation_id TEXT,
    origin_session_id TEXT,
    origin_feature_id TEXT,
    task TEXT NOT NULL,
    status TEXT NOT NULL CHECK (
      status IN ('queued', 'running', 'done', 'failed')
    ),
    progress TEXT,
    result TEXT,
    session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  },
];

/**
 * The logical database layout. The primary file (`main`) holds the small core
 * catalog and the FK-linked repository pair; append-heavy data is partitioned
 * into sibling files to keep each database light and independently manageable.
 */
export const DATABASE_GROUPS: readonly DatabaseGroup[] = [
  { schema: 'main', file: null, tables: CORE_TABLES },
  { schema: 'usage', file: 'usage.db', tables: USAGE_TABLES },
  { schema: 'content', file: 'content.db', tables: CONTENT_TABLES },
  { schema: 'tasks', file: 'tasks.db', tables: TASK_TABLES },
  { schema: 'automations', file: 'automations.db', tables: AUTOMATION_TABLES },
];

/** An index and the schema (attached database) that owns its table. */
interface IndexSchema {
  readonly schema: string;
  readonly ddl: string;
}

/**
 * Indexes backing the hot lookups. Filters on foreign-key-like columns
 * (sessions by feature, attachments by skill/target, tasks by feature) would
 * otherwise force full table scans as the workspace grows. Each index is
 * created in the same attached database as its table. Applied after
 * {@link ADDED_COLUMNS} so indexes on retrofitted columns (e.g. features.repo_id)
 * are created only once the column exists.
 */
const INDEXES: readonly IndexSchema[] = [
  { schema: 'usage', ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_prompt_context_time ON prompt_context_events (recorded_at DESC, event_id DESC)' },
  { schema: 'usage', ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_prompt_operations_time ON meta_operations (created_at DESC, operation_id DESC)' },
  { schema: 'tasks', ddl: 'CREATE INDEX IF NOT EXISTS tasks.idx_tracked_work_scope ON planner_tracked_work (repo_id, feature_id, updated_at DESC)' },
  { schema: 'tasks', ddl: 'CREATE INDEX IF NOT EXISTS tasks.idx_meeting_records_start ON meeting_records (start_at)' },
  { schema: 'main', ddl: 'CREATE INDEX IF NOT EXISTS main.idx_sessions_tracking ON sessions (feature_id, created_at DESC, id)' },
  // MCP log capture polls only live sessions every tick.
  { schema: 'main', ddl: 'CREATE INDEX IF NOT EXISTS main.idx_sessions_status_provider ON sessions (status, provider)' },
  { schema: 'usage', ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_log_checkpoints_complete ON mcp_log_checkpoints (complete, source_key)' },
  { schema: 'usage', ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_operations_tracking ON meta_operations (feature_id, updated_at DESC, operation_id)' },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_observed_history ON mcp_observed_calls (provider, server, scope, recorded_at DESC, session_id DESC, call_id DESC)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_observed_feature_history ON mcp_observed_calls (provider, server, scope, feature_id, recorded_at DESC, session_id DESC, call_id DESC)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_feature_time ON meta_operations (feature_id, created_at, operation_id)',
  },
  {
    schema: 'usage',
    ddl: "CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_run_time ON meta_operations (json_extract(correlation_json, '$.runId'), created_at, operation_id)",
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_skill_usage_scope_time ON skill_usage (scope, recorded_at DESC, event_id DESC)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_skill_usage_feature_time ON skill_usage (scope, feature_id, recorded_at DESC, event_id DESC)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_client_operations_state_updated ON client_operations (state, updated_at)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_sessions_feature_id ON sessions (feature_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_feature_groups_feature_id ON feature_groups (feature_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_features_repo_id ON features (repo_id)',
  },
  {
    // GET /features returns the whole tree (the explorer needs every node); the
    // index serves its ORDER BY without a temporary sort.
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_features_order ON features (order_index, created_at, id)',
  },
  {
    // Review Board import intent lives in the JSON document; the partial index
    // keeps the queue read O(pending) without parsing every review.
    schema: 'content',
    ddl: "CREATE INDEX IF NOT EXISTS content.idx_pr_reviews_board_pending ON pr_reviews (feature_id) WHERE json_extract(document, '$.reviewBoardPending') = 1",
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_usage_events_feature_id ON usage_events (feature_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_observed_calls_feature_id ON mcp_observed_calls (feature_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_observed_calls_session_id ON mcp_observed_calls (session_id)',
  },
  {
    // Session deletes and moves touch MCP slices by session; avoid full scans.
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_server_usage_session_id ON mcp_server_usage (session_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_mcp_server_usage_feature_id ON mcp_server_usage (feature_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_usage_events_session_started_at ON usage_events (session_id, started_at)',
  },
  { schema: 'usage', ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_usage_events_day_sessions ON usage_events (started_at, session_id)' },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_usage_records_feature_id ON meta_usage_records (feature_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_retained_usage_feature_id ON retained_usage (feature_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_retained_usage_day ON retained_usage (day)',
  },
  {
    // Usage-summary anti-join finds live sessions without usage per session id.
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_retained_usage_session_id ON retained_usage (session_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_feature ON meta_operations (feature_id, operation_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_automation ON meta_operations (automation_id, operation_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_session ON meta_operations (session_id, operation_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_origin_session ON meta_operations (origin_session_id, operation_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operations_state ON meta_operations (state, operation_id)',
  },
  {
    schema: 'usage',
    ddl: 'CREATE INDEX IF NOT EXISTS usage.idx_meta_operation_sessions_operation ON meta_operation_sessions (operation_id)',
  },
  {
    schema: 'usage',
    ddl: "CREATE INDEX IF NOT EXISTS usage.idx_usage_capture_state_status ON usage_capture_state (status, session_id)",
  },
  {
    schema: 'usage',
    ddl: `CREATE UNIQUE INDEX IF NOT EXISTS usage.${USAGE_CAPTURE_ROWS_TURN_INDEX} ON usage_capture_rows (session_id, turn_index)`,
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_skill_attachments_skill_id ON skill_attachments (skill_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_skill_attachments_target ON skill_attachments (scope, target_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_agent_attachments_feature ON agent_attachments (feature_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_agent_attachments_agent ON agent_attachments (agent_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_new_task_runs_feature ON new_task_runs (feature_id)',
  },
  {
    schema: 'main',
    ddl: 'CREATE INDEX IF NOT EXISTS main.idx_bug_bash_runs_feature ON bug_bash_runs (feature_id)',
  },
  {
    schema: 'tasks',
    ddl: 'CREATE INDEX IF NOT EXISTS tasks.idx_feature_tasks_feature_id ON feature_tasks (feature_id)',
  },
  {
    schema: 'tasks',
    ddl: 'CREATE INDEX IF NOT EXISTS tasks.idx_planner_tasks_date ON planner_tasks (date)',
  },
  {
    schema: 'automations',
    ddl: 'CREATE INDEX IF NOT EXISTS automations.idx_automation_runs_automation_id ON automation_runs (automation_id)',
  },
  {
    schema: 'automations',
    ddl:
      "CREATE UNIQUE INDEX IF NOT EXISTS automations.idx_automation_runs_open_automation_id ON automation_runs (automation_id) WHERE phase IN ('queued', 'checking', 'acting')",
  },
  {
    schema: 'automations',
    ddl:
      "CREATE INDEX IF NOT EXISTS automations.idx_automation_runs_open_phase ON automation_runs (phase, started_at, id)",
  },
  {
    schema: 'automations',
    ddl: 'CREATE INDEX IF NOT EXISTS automations.idx_subagents_automation_id ON subagents (automation_id)',
  },
];

/**
 * Columns added after a table's initial release. `CREATE TABLE IF NOT EXISTS`
 * never alters an existing table, so these are applied idempotently for
 * databases created before the column existed. Most retrofitted tables live in
 * the `main` file; attached-group tables carry an explicit `schema`.
 */
const ADDED_COLUMNS: readonly {
  table: string;
  column: string;
  ddl: string;
  schema?: string;
}[] = [
  { table: 'retained_usage', column: 'usd_estimate', schema: 'usage', ddl: 'ALTER TABLE usage.retained_usage ADD COLUMN usd_estimate REAL' },
  { table: 'sessions', column: 'name', ddl: 'ALTER TABLE sessions ADD COLUMN name TEXT' },
  { table: 'sessions', column: 'github_account', ddl: 'ALTER TABLE sessions ADD COLUMN github_account TEXT' },
  {
    table: 'sessions',
    column: 'group_id',
    ddl: 'ALTER TABLE sessions ADD COLUMN group_id TEXT',
  },
  {
    table: 'sessions',
    column: 'order_index',
    ddl: 'ALTER TABLE sessions ADD COLUMN order_index INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'sessions',
    column: 'scope',
    ddl: "ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'feature'",
  },
  {
    table: 'sessions',
    column: 'seq',
    ddl: 'ALTER TABLE sessions ADD COLUMN seq INTEGER',
  },
  {
    table: 'sessions',
    column: 'worktree_path',
    ddl: 'ALTER TABLE sessions ADD COLUMN worktree_path TEXT',
  },
  {
    table: 'sessions',
    column: 'branch',
    ddl: 'ALTER TABLE sessions ADD COLUMN branch TEXT',
  },
  {
    table: 'skills',
    column: 'removal_instructions',
    ddl: "ALTER TABLE skills ADD COLUMN removal_instructions TEXT NOT NULL DEFAULT ''",
  },
  {
    table: 'skills',
    column: 'recommended_scope',
    ddl: "ALTER TABLE skills ADD COLUMN recommended_scope TEXT NOT NULL DEFAULT 'any'",
  },
  {
    table: 'features',
    column: 'repo_id',
    ddl: 'ALTER TABLE features ADD COLUMN repo_id TEXT',
  },
  {
    table: 'features',
    column: 'checkout_path',
    ddl: 'ALTER TABLE features ADD COLUMN checkout_path TEXT',
  },
  {
    table: 'features',
    column: 'order_index',
    ddl: 'ALTER TABLE features ADD COLUMN order_index INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'features',
    column: 'parent_feature_id',
    ddl: 'ALTER TABLE features ADD COLUMN parent_feature_id TEXT',
  },
  {
    table: 'features',
    column: 'parent_group_id',
    ddl: 'ALTER TABLE features ADD COLUMN parent_group_id TEXT',
  },
  {
    table: 'repository_contexts',
    column: 'failure_step',
    ddl: 'ALTER TABLE repository_contexts ADD COLUMN failure_step TEXT',
  },
  {
    table: 'repository_contexts',
    column: 'steps',
    ddl: "ALTER TABLE repository_contexts ADD COLUMN steps TEXT NOT NULL DEFAULT '[]'",
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'source',
    ddl:
      "ALTER TABLE automations.automation_runs ADD COLUMN source TEXT NOT NULL DEFAULT 'scheduled'",
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'phase',
    ddl:
      "ALTER TABLE automations.automation_runs ADD COLUMN phase TEXT NOT NULL DEFAULT 'finished'",
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'scheduled_for_at',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN scheduled_for_at TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'occurrence_key',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN occurrence_key TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'dedupe_key',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN dedupe_key TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'dispatched_at',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN dispatched_at TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'acknowledged_run_ids',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN acknowledged_run_ids TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'acknowledged_snapshot_run_ids',
    ddl:
      'ALTER TABLE automations.automation_runs ADD COLUMN acknowledged_snapshot_run_ids TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'resolved_by_run_id',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN resolved_by_run_id TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'report',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN report TEXT',
  },
  {
    table: 'automation_runs',
    schema: 'automations',
    column: 'output',
    ddl: 'ALTER TABLE automations.automation_runs ADD COLUMN output TEXT',
  },
  {
    table: 'usage_capture_state',
    schema: 'usage',
    column: 'append_cursor',
    ddl: 'ALTER TABLE usage.usage_capture_state ADD COLUMN append_cursor TEXT',
  },
  {
    table: 'usage_capture_state',
    schema: 'usage',
    column: 'replay_cursor',
    ddl: 'ALTER TABLE usage.usage_capture_state ADD COLUMN replay_cursor INTEGER',
  },
  {
    table: 'usage_capture_state',
    schema: 'usage',
    column: 'final_scan',
    ddl: 'ALTER TABLE usage.usage_capture_state ADD COLUMN final_scan INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'usage_capture_state',
    schema: 'usage',
    column: 'replay_clean',
    ddl: 'ALTER TABLE usage.usage_capture_state ADD COLUMN replay_clean INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'usage_capture_state',
    schema: 'usage',
    column: 'source_done',
    ddl: 'ALTER TABLE usage.usage_capture_state ADD COLUMN source_done INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'usage_capture_state',
    schema: 'usage',
    column: 'replay_done',
    ddl: 'ALTER TABLE usage.usage_capture_state ADD COLUMN replay_done INTEGER NOT NULL DEFAULT 0',
  },
  {
    table: 'usage_capture_rows',
    schema: 'usage',
    column: 'event_payload',
    ddl: "ALTER TABLE usage.usage_capture_rows ADD COLUMN event_payload TEXT NOT NULL DEFAULT ''",
  },
  {
    // pr_reviews lives in the content database; qualify the migration so the
    // structured per-step review document is added to the right attached file.
    table: 'pr_reviews',
    column: 'document',
    schema: 'content',
    ddl: 'ALTER TABLE content.pr_reviews ADD COLUMN document TEXT',
  },
  {
    // The per-run implementation team (manager + workers) with each agent's
    // final metrics, stored as JSON. Nullable: pre-team runs have none.
    table: 'new_task_runs',
    column: 'agents',
    ddl: 'ALTER TABLE new_task_runs ADD COLUMN agents TEXT',
  },
  {
    // The planner's analysis trail (streamed reasoning / tool calls), stored as
    // a JSON string array so a revisited planned run can replay how it was
    // reached. Nullable: older runs have none.
    table: 'new_task_runs',
    column: 'plan_log',
    ddl: 'ALTER TABLE new_task_runs ADD COLUMN plan_log TEXT',
  },
  {
    // The concise, planner-produced task title. It renames the task's feature
    // and headlines the exported plan document. Nullable: older runs have none.
    table: 'new_task_runs',
    column: 'title',
    ddl: 'ALTER TABLE new_task_runs ADD COLUMN title TEXT',
  },
  {
    // The one-to-two sentence solution summary used as the pull request's
    // "Solution" so the description stays concise. Nullable: older runs have none.
    table: 'new_task_runs',
    column: 'summary',
    ddl: 'ALTER TABLE new_task_runs ADD COLUMN summary TEXT',
  },
  {
    // Extra free-form information the user supplies on the describe step, folded
    // into the analyst/tester context. Older runs default to empty.
    table: 'bug_bash_runs',
    column: 'other_info',
    ddl: "ALTER TABLE bug_bash_runs ADD COLUMN other_info TEXT NOT NULL DEFAULT ''",
  },
  {
    // Dynamically-generated prerequisite questions (with the user's answers),
    // stored as JSON. Nullable: runs created before the feature have none.
    table: 'bug_bash_runs',
    column: 'prerequisites',
    ddl: 'ALTER TABLE bug_bash_runs ADD COLUMN prerequisites TEXT',
  },
  {
    table: 'meta_operations',
    column: 'correlation_json',
    schema: 'usage',
    ddl: 'ALTER TABLE usage.meta_operations ADD COLUMN correlation_json TEXT',
  },
  {
    table: 'meta_operations', column: 'prompt_refs_json', schema: 'usage',
    ddl: 'ALTER TABLE usage.meta_operations ADD COLUMN prompt_refs_json TEXT',
  },
  {
    table: 'meta_operations', column: 'request_usage_json', schema: 'usage',
    ddl: 'ALTER TABLE usage.meta_operations ADD COLUMN request_usage_json TEXT',
  },
  {
    table: 'meta_operations', column: 'execution_json', schema: 'usage',
    ddl: 'ALTER TABLE usage.meta_operations ADD COLUMN execution_json TEXT',
  },
  { table: 'bug_bash_runs', column: 'history_json', ddl: 'ALTER TABLE bug_bash_runs ADD COLUMN history_json TEXT' },
  {
    table: 'mcp_observed_calls', column: 'outcome', schema: 'usage',
    ddl: "ALTER TABLE usage.mcp_observed_calls ADD COLUMN outcome TEXT NOT NULL DEFAULT 'unknown' CHECK (outcome IN ('succeeded', 'failed', 'unknown'))",
  },
  {
    table: 'mcp_auth_observations',
    column: 'interrupted',
    schema: 'usage',
    ddl: 'ALTER TABLE usage.mcp_auth_observations ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0',
  },
  {
    // Credentials were presented and refused (HTTP 401/403). Stored as state
    // 'required' plus this flag so the existing CHECK constraint stays valid.
    table: 'mcp_auth_observations',
    column: 'rejected',
    schema: 'usage',
    ddl: 'ALTER TABLE usage.mcp_auth_observations ADD COLUMN rejected INTEGER NOT NULL DEFAULT 0',
  },
  {
    // The public tool identifier each observed MCP call invoked, enabling the
    // per-tool usage breakdown. Lives in the usage database; pre-existing rows
    // default to '' (no per-tool attribution).
    table: 'mcp_observed_calls',
    column: 'tool',
    schema: 'usage',
    ddl: "ALTER TABLE usage.mcp_observed_calls ADD COLUMN tool TEXT NOT NULL DEFAULT ''",
  },
  {
    // Wall-clock time (ms) of a single observed MCP call, derived by correlating
    // the call's `tool.execution_complete` timestamp with its start. Nullable:
    // remains null until (and unless) the completion event is captured, so the
    // per-server "total time" is a best-effort lower bound for remote servers.
    table: 'mcp_observed_calls',
    column: 'duration_ms',
    schema: 'usage',
    ddl: 'ALTER TABLE usage.mcp_observed_calls ADD COLUMN duration_ms INTEGER',
  },
  {
    table: 'planner_tasks',
    column: 'repo_id',
    schema: 'tasks',
    ddl: 'ALTER TABLE tasks.planner_tasks ADD COLUMN repo_id TEXT',
  },
  {
    table: 'planner_tasks',
    column: 'launch_kind',
    schema: 'tasks',
    ddl: 'ALTER TABLE tasks.planner_tasks ADD COLUMN launch_kind TEXT',
  },
  {
    table: 'planner_tasks',
    column: 'feature_id',
    schema: 'tasks',
    ddl: 'ALTER TABLE tasks.planner_tasks ADD COLUMN feature_id TEXT',
  },
  {
    table: 'planner_tasks',
    column: 'session_id',
    schema: 'tasks',
    ddl: 'ALTER TABLE tasks.planner_tasks ADD COLUMN session_id TEXT',
  },
  {
    table: 'planner_tasks',
    column: 'launch_label',
    schema: 'tasks',
    ddl: 'ALTER TABLE tasks.planner_tasks ADD COLUMN launch_label TEXT',
  },
  {
    table: 'planner_tasks',
    column: 'backlogged_at',
    schema: 'tasks',
    ddl: 'ALTER TABLE tasks.planner_tasks ADD COLUMN backlogged_at TEXT',
  },
];

interface TableCopyVersion {
  readonly name: string;
  readonly sourceColumns: readonly string[];
  readonly selectExpressions: readonly string[];
}

interface TableCopyPlan {
  readonly sourceSchema: string;
  readonly sourceTable: string;
  readonly targetSchema: string;
  readonly targetTable: string;
  readonly targetColumns: readonly string[];
  readonly primaryKey: readonly string[];
  readonly versions: readonly TableCopyVersion[];
  readonly backupSourceSchema: string;
  readonly backupSourceTable: string;
}

interface ManagedMigration {
  readonly id: string;
  readonly description: string;
  readonly backupSchemas: readonly string[];
  requiresMigration(db: DatabaseSync): boolean;
  run(db: DatabaseSync, context: ManagedMigrationContext, options: ApplySchemaOptions): void;
  verifyRecoveredTarget(db: DatabaseSync, backupPath: string): void;
}

interface ManagedMigrationContext {
  backupPath: string | null;
}

interface MigrationBackupManifest {
  readonly migrationId: string;
  readonly entries: readonly {
    schema: string;
    livePath: string;
    backupFile: string;
  }[];
}

interface MigrationJournalRow {
  readonly migrationId: string;
  readonly status: 'running' | 'completed' | 'failed';
  readonly active_stage: string | null;
  readonly backup_path: string | null;
  readonly last_error: string | null;
}

interface SchemaStageInfo {
  readonly migrationId: string;
  readonly stage: string;
}

export interface SchemaStageHooks {
  beforeStage?(info: SchemaStageInfo): void;
  afterStage?(info: SchemaStageInfo): void;
}

export interface ApplySchemaOptions {
  readonly stageHooks?: SchemaStageHooks;
}

const SCHEMA_MIGRATIONS_TABLE = 'schema_migrations';
const SCHEMA_MIGRATION_STAGES_TABLE = 'schema_migration_stages';
const MIGRATION_BACKUP_DIRECTORY = 'migration-backups';
const LEGACY_AUTOMATIONS_TABLE = 'automations_legacy';

/** Names of the databases currently attached to the connection. */
function attachedSchemas(db: DatabaseSync): Set<string> {
  const rows = db.prepare('PRAGMA database_list').all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

/** Whether a table exists in a specific attached database. */
function tableExistsIn(db: DatabaseSync, schema: string, table: string): boolean {
  const row = db
    .prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table);
  return row !== undefined;
}

function indexExistsIn(db: DatabaseSync, schema: string, index: string): boolean {
  const row = db
    .prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'index' AND name = ?`)
    .get(index);
  return row !== undefined;
}

function tableColumns(db: DatabaseSync, schema: string, table: string): string[] {
  return (
    db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as Array<{
      name: string;
    }>
  ).map((column) => column.name);
}

function sameColumns(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((column) => right.includes(column)) &&
    right.every((column) => left.includes(column))
  );
}

/**
 * Ensures every non-primary group is reachable. `connection.ts` attaches the
 * sibling files before calling this; when {@link applySchema} is used directly
 * (e.g. legacy-migration tests) the groups are attached as scratch in-memory
 * databases so table creation still has a home.
 */
function ensureGroupsAttached(db: DatabaseSync): void {
  const attached = attachedSchemas(db);
  for (const group of DATABASE_GROUPS) {
    if (group.schema === 'main' || attached.has(group.schema)) {
      continue;
    }
    db.prepare(`ATTACH DATABASE ':memory:' AS ${group.schema}`).run();
  }
}

/** Rewrites `IF NOT EXISTS <name>` to target a specific attached database. */
function qualifyTable(schema: string, table: TableSchema): string {
  return table.ddl.replace(
    `IF NOT EXISTS ${table.name}`,
    `IF NOT EXISTS ${schema}.${table.name}`,
  );
}

/** Adds a column to an existing table when it is missing. */
function addColumnIfMissing(
  db: DatabaseSync,
  table: string,
  column: string,
  ddl: string,
  schema?: string,
): void {
  const targetSchema = schema ?? 'main';
  const columns = tableColumns(db, targetSchema, table);
  if (!columns.includes(column)) {
    db.exec(ddl);
  }
}

function defineVersion(
  name: string,
  sourceColumns: readonly string[],
  selectExpressions: readonly string[] = sourceColumns,
): TableCopyVersion {
  return { name, sourceColumns, selectExpressions };
}

function detectCopyVersion(db: DatabaseSync, plan: TableCopyPlan): TableCopyVersion {
  const sourceColumns = tableColumns(db, plan.sourceSchema, plan.sourceTable);
  const version = plan.versions.find((candidate) =>
    sameColumns(candidate.sourceColumns, sourceColumns),
  );
  if (version) {
    return version;
  }
  throw new Error(
    `Unsupported legacy schema for ${plan.sourceSchema}.${plan.sourceTable}: ` +
      `${sourceColumns.join(', ')}`,
  );
}

function buildProjectionSelect(plan: TableCopyPlan, version: TableCopyVersion): string {
  const selectList = plan.targetColumns
    .map((column, index) => `${version.selectExpressions[index]} AS ${column}`)
    .join(', ');
  return `SELECT ${selectList} FROM ${plan.sourceSchema}.${plan.sourceTable}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function insertMissingRows(
  db: DatabaseSync,
  plan: TableCopyPlan,
  version: TableCopyVersion,
): void {
  const columns = plan.targetColumns.join(', ');
  const projection = buildProjectionSelect(plan, version);
  const primaryKeyMatch = plan.primaryKey
    .map((column) => `target.${column} = projected.${column}`)
    .join(' AND ');
  db.exec(`INSERT INTO ${plan.targetSchema}.${plan.targetTable} (${columns})
    SELECT ${columns}
    FROM (${projection}) AS projected
    WHERE NOT EXISTS (
      SELECT 1 FROM ${plan.targetSchema}.${plan.targetTable} AS target
      WHERE ${primaryKeyMatch}
    )`);
}

function countRows(db: DatabaseSync, sql: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get() as { n: number }).n;
}

function hasProjectedDifference(
  db: DatabaseSync,
  leftSql: string,
  rightSql: string,
): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM (${leftSql} EXCEPT ${rightSql}) LIMIT 1`)
      .get() !== undefined
  );
}

function verifyCopiedRows(
  db: DatabaseSync,
  plan: TableCopyPlan,
  version: TableCopyVersion,
): void {
  const columns = plan.targetColumns.join(', ');
  const projection = buildProjectionSelect(plan, version);
  const sourceSql = `SELECT ${columns} FROM (${projection}) AS projected`;
  const targetSql = `SELECT ${columns} FROM ${plan.targetSchema}.${plan.targetTable}`;
  const sourceCount = countRows(db, sourceSql);
  const targetCount = countRows(db, targetSql);
  if (sourceCount !== targetCount) {
    throw new Error(
      `Projected ${plan.sourceSchema}.${plan.sourceTable} (${version.name}) has ` +
        `${sourceCount} rows but ${plan.targetSchema}.${plan.targetTable} has ` +
        `${targetCount} rows`,
    );
  }
  if (
    hasProjectedDifference(db, sourceSql, targetSql) ||
    hasProjectedDifference(db, targetSql, sourceSql)
  ) {
    throw new Error(
      `Projected ${plan.sourceSchema}.${plan.sourceTable} (${version.name}) ` +
        `conflicts with existing rows in ${plan.targetSchema}.${plan.targetTable}`,
    );
  }
}

function tableSql(db: DatabaseSync, schema: string, table: string): string {
  return (db
    .prepare(`SELECT sql FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) as { sql: string }).sql;
}

function automationsStatusNeedsAuthAllowed(db: DatabaseSync): boolean {
  return tableSql(db, 'automations', 'automations').includes("'needs-auth'");
}

function sqliteStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function backupDirectoryFor(db: DatabaseSync, migrationId: string): string | null {
  const mainPath = db.location('main');
  if (mainPath === null) {
    return null;
  }
  return join(dirname(mainPath), MIGRATION_BACKUP_DIRECTORY, migrationId);
}

function ensureMigrationBackup(
  db: DatabaseSync,
  migration: ManagedMigration,
): string | null {
  const backupDirectory = backupDirectoryFor(db, migration.id);
  if (backupDirectory === null) {
    return null;
  }
  const manifestPath = join(backupDirectory, 'manifest.json');
  if (existsSync(manifestPath)) {
    return backupDirectory;
  }

  rmSync(backupDirectory, { recursive: true, force: true });
  mkdirSync(backupDirectory, { recursive: true });

  const entries = migration.backupSchemas.map((schema) => {
    const livePath = db.location(schema);
    if (livePath === null) {
      throw new Error(`Cannot back up in-memory schema ${schema}`);
    }
    const backupFile = basename(livePath);
    db.exec(`VACUUM ${schema} INTO ${sqliteStringLiteral(join(backupDirectory, backupFile))}`);
    return { schema, livePath, backupFile };
  });

  const manifest: MigrationBackupManifest = {
    migrationId: migration.id,
    entries,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return backupDirectory;
}

function readMigrationBackupManifest(backupDirectory: string): MigrationBackupManifest {
  return JSON.parse(
    readFileSync(join(backupDirectory, 'manifest.json'), 'utf8'),
  ) as MigrationBackupManifest;
}

/**
 * Restores a migration backup created by {@link applySchema}. The caller must
 * ensure all connections to the live files are closed before invoking this.
 */
export function restoreMigrationBackup(backupDirectory: string): void {
  const manifest = readMigrationBackupManifest(backupDirectory);
  for (const entry of manifest.entries) {
    copyFileSync(join(backupDirectory, entry.backupFile), entry.livePath);
    rmSync(`${entry.livePath}-wal`, { force: true });
    rmSync(`${entry.livePath}-shm`, { force: true });
  }
}

function readMigrationJournal(
  db: DatabaseSync,
  migrationId: string,
): MigrationJournalRow | null {
  return (
    (db
      .prepare(
        `SELECT migration_id AS migrationId,
                status,
                active_stage,
                backup_path,
                last_error
         FROM main.${SCHEMA_MIGRATIONS_TABLE}
         WHERE migration_id = ?`,
      )
      .get(migrationId) as MigrationJournalRow | undefined) ?? null
  );
}

function ensureMigrationJournalTables(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS main.${SCHEMA_MIGRATIONS_TABLE} (
    migration_id TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    active_stage TEXT,
    backup_path TEXT,
    last_error TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS main.${SCHEMA_MIGRATION_STAGES_TABLE} (
    migration_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    detail TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (migration_id, stage)
  )`);
}

function beginMigration(db: DatabaseSync, migration: ManagedMigration): void {
  db.prepare(
    `INSERT INTO main.${SCHEMA_MIGRATIONS_TABLE}
      (migration_id, description, status, active_stage, backup_path, last_error, updated_at)
      VALUES (?, ?, 'running', NULL, NULL, NULL, CURRENT_TIMESTAMP)
      ON CONFLICT(migration_id) DO UPDATE SET
        description = excluded.description,
        status = 'running',
        active_stage = NULL,
        last_error = NULL,
        updated_at = CURRENT_TIMESTAMP`,
  ).run(migration.id, migration.description);
}

function setMigrationBackupPath(
  db: DatabaseSync,
  migrationId: string,
  backupPath: string | null,
): void {
  db.prepare(
    `UPDATE main.${SCHEMA_MIGRATIONS_TABLE}
      SET backup_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE migration_id = ?`,
  ).run(backupPath, migrationId);
}

function markStageRunning(
  db: DatabaseSync,
  migrationId: string,
  stage: string,
  detail: string,
): void {
  db.prepare(
    `INSERT INTO main.${SCHEMA_MIGRATION_STAGES_TABLE}
      (migration_id, stage, status, detail, updated_at)
      VALUES (?, ?, 'running', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(migration_id, stage) DO UPDATE SET
        status = 'running',
        detail = excluded.detail,
        updated_at = CURRENT_TIMESTAMP`,
  ).run(migrationId, stage, detail);
  db.prepare(
    `UPDATE main.${SCHEMA_MIGRATIONS_TABLE}
      SET active_stage = ?, status = 'running', last_error = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE migration_id = ?`,
  ).run(stage, migrationId);
}

function markStageCompleted(
  db: DatabaseSync,
  migrationId: string,
  stage: string,
  detail: string,
): void {
  db.prepare(
    `UPDATE main.${SCHEMA_MIGRATION_STAGES_TABLE}
      SET status = 'completed', detail = ?, updated_at = CURRENT_TIMESTAMP
      WHERE migration_id = ? AND stage = ?`,
  ).run(detail, migrationId, stage);
}

function markMigrationFailed(
  db: DatabaseSync,
  migrationId: string,
  stage: string,
  message: string,
): void {
  db.prepare(
    `UPDATE main.${SCHEMA_MIGRATION_STAGES_TABLE}
      SET status = 'failed', detail = ?, updated_at = CURRENT_TIMESTAMP
      WHERE migration_id = ? AND stage = ?`,
  ).run(message, migrationId, stage);
  db.prepare(
    `UPDATE main.${SCHEMA_MIGRATIONS_TABLE}
      SET status = 'failed',
          active_stage = ?,
          last_error = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE migration_id = ?`,
  ).run(stage, message, migrationId);
}

function markMigrationCompleted(db: DatabaseSync, migrationId: string): void {
  db.prepare(
    `UPDATE main.${SCHEMA_MIGRATIONS_TABLE}
      SET status = 'completed',
          active_stage = NULL,
          last_error = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE migration_id = ?`,
  ).run(migrationId);
}

function markInterruptedMigrationFailed(
  db: DatabaseSync,
  journal: MigrationJournalRow,
  message: string,
): void {
  if (journal.active_stage === null) {
    db.prepare(
      `UPDATE main.${SCHEMA_MIGRATIONS_TABLE}
        SET status = 'failed',
            last_error = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE migration_id = ?`,
    ).run(message, journal.migrationId);
    return;
  }
  markMigrationFailed(db, journal.migrationId, journal.active_stage, message);
}

function recoveryStageDetail(backupPath: string): string {
  return `Re-verified the replacement state from recorded backup ${backupPath} after the legacy source was already absent.`;
}

function backupAlias(migrationId: string, schema: string): string {
  return `backup_${migrationId.replaceAll(/[^A-Za-z0-9_]/g, '_')}_${schema}`;
}

function withAttachedBackupSchema<T>(
  db: DatabaseSync,
  migrationId: string,
  backupDirectory: string,
  schema: string,
  action: (backupSchema: string) => T,
): T {
  const manifest = readMigrationBackupManifest(backupDirectory);
  const entry = manifest.entries.find((candidate) => candidate.schema === schema);
  if (!entry) {
    throw new Error(`Backup ${backupDirectory} does not include schema ${schema}`);
  }
  const backupFile = join(backupDirectory, entry.backupFile);
  if (!existsSync(backupFile)) {
    throw new Error(`Backup file missing: ${backupFile}`);
  }
  const alias = backupAlias(migrationId, schema);
  db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(backupFile);
  try {
    return action(alias);
  } finally {
    db.exec(`DETACH DATABASE ${alias}`);
  }
}

function verifyRecoveredTargetFromBackup(
  db: DatabaseSync,
  migrationId: string,
  backupDirectory: string,
  plan: TableCopyPlan,
): void {
  withAttachedBackupSchema(
    db,
    migrationId,
    backupDirectory,
    plan.backupSourceSchema,
    (backupSchema) => {
      const verificationPlan: TableCopyPlan = {
        ...plan,
        sourceSchema: backupSchema,
        sourceTable: plan.backupSourceTable,
      };
      verifyCopiedRows(
        db,
        verificationPlan,
        detectCopyVersion(db, verificationPlan),
      );
    },
  );
}

function finalizeRecoveredMigration(
  db: DatabaseSync,
  migration: ManagedMigration,
  journal: MigrationJournalRow,
): void {
  const backupInstruction =
    journal.backup_path === null
      ? 'No recorded backup is available.'
      : `Restore the recorded backup with restoreMigrationBackup('${journal.backup_path.replaceAll("'", "''")}') and rerun.`;
  try {
    if (journal.backup_path === null) {
      throw new Error('Missing recorded backup path');
    }
    migration.verifyRecoveredTarget(db, journal.backup_path);
  } catch (error) {
    const message =
      `Schema migration ${migration.id} is still incomplete: its legacy source is already ` +
      `absent, so the replacement could not be re-verified. ${backupInstruction} ` +
      `Cause: ${errorMessage(error)}`;
    markInterruptedMigrationFailed(db, journal, message);
    throw new Error(message);
  }

  if (journal.active_stage !== null) {
    const detail = recoveryStageDetail(journal.backup_path);
    markStageCompleted(db, journal.migrationId, journal.active_stage, detail);
  }
  markMigrationCompleted(db, journal.migrationId);
}

function runMigrationStage(
  db: DatabaseSync,
  migration: ManagedMigration,
  stage: string,
  detail: string,
  context: ManagedMigrationContext,
  options: ApplySchemaOptions,
  action: () => void,
): void {
  markStageRunning(db, migration.id, stage, detail);
  const info: SchemaStageInfo = { migrationId: migration.id, stage };
  try {
    options.stageHooks?.beforeStage?.(info);
    action();
    options.stageHooks?.afterStage?.(info);
    markStageCompleted(db, migration.id, stage, detail);
  } catch (error) {
    const message =
      `Schema migration ${migration.id} failed at stage "${stage}" (${detail}). ` +
      `Backup: ${context.backupPath ?? 'not-created'}. ` +
      `Legacy rows are only discarded after the drop-source stage succeeds. ` +
      `Cause: ${errorMessage(error)}`;
    markMigrationFailed(db, migration.id, stage, message);
    throw new Error(message);
  }
}

function runCopyMigration(
  db: DatabaseSync,
  migration: ManagedMigration,
  plan: TableCopyPlan,
  context: ManagedMigrationContext,
  options: ApplySchemaOptions,
): void {
  let version!: TableCopyVersion;
  runMigrationStage(
    db,
    migration,
    'backup',
    `Backing up ${migration.backupSchemas.join(', ')}`,
    context,
    options,
    () => {
      context.backupPath = ensureMigrationBackup(db, migration);
      setMigrationBackupPath(db, migration.id, context.backupPath);
    },
  );
  runMigrationStage(
    db,
    migration,
    'copy',
    `Copying ${plan.sourceSchema}.${plan.sourceTable} into ${plan.targetSchema}.${plan.targetTable}`,
    context,
    options,
    () => {
      version = detectCopyVersion(db, plan);
      insertMissingRows(db, plan, version);
    },
  );
  runMigrationStage(
    db,
    migration,
    'verify',
    `Verifying ${plan.targetSchema}.${plan.targetTable} matches the legacy source`,
    context,
    options,
    () => {
      verifyCopiedRows(db, plan, version);
    },
  );
  runMigrationStage(
    db,
    migration,
    'drop-source',
    `Dropping ${plan.sourceSchema}.${plan.sourceTable}`,
    context,
    options,
    () => {
      db.exec(`DROP TABLE ${plan.sourceSchema}.${plan.sourceTable}`);
    },
  );
}

function relocationMigration(
  targetSchema: string,
  targetTable: string,
  targetColumns: readonly string[],
  primaryKey: readonly string[],
  versions: readonly TableCopyVersion[],
): ManagedMigration {
  const plan: TableCopyPlan = {
    sourceSchema: 'main',
    sourceTable: targetTable,
    targetSchema,
    targetTable,
    targetColumns,
    primaryKey,
    versions,
    backupSourceSchema: 'main',
    backupSourceTable: targetTable,
  };
  return {
    id: `relocate-${targetSchema}-${targetTable}`,
    description: `Relocate legacy main.${targetTable} into ${targetSchema}.${targetTable}`,
    backupSchemas: ['main', targetSchema],
    requiresMigration(db) {
      return tableExistsIn(db, 'main', targetTable);
    },
    run(db, context, options) {
      runCopyMigration(db, this, plan, context, options);
    },
    verifyRecoveredTarget(db, backupPath) {
      verifyRecoveredTargetFromBackup(db, this.id, backupPath, plan);
    },
  };
}

const RELOCATION_MIGRATIONS: readonly ManagedMigration[] = [
  relocationMigration(
    'usage',
    'usage_events',
    USAGE_EVENTS_COLUMNS,
    ['session_id', 'turn_index'],
    [defineVersion('current', USAGE_EVENTS_COLUMNS)],
  ),
  relocationMigration(
    'content',
    'transcripts',
    TRANSCRIPTS_COLUMNS,
    ['session_id'],
    [defineVersion('current', TRANSCRIPTS_COLUMNS)],
  ),
  relocationMigration(
    'content',
    'summaries',
    SUMMARIES_COLUMNS,
    ['feature_id'],
    [defineVersion('current', SUMMARIES_COLUMNS)],
  ),
  relocationMigration(
    'content',
    'session_summaries',
    SESSION_SUMMARIES_COLUMNS,
    ['session_id'],
    [defineVersion('current', SESSION_SUMMARIES_COLUMNS)],
  ),
  relocationMigration(
    'content',
    'session_files',
    SESSION_FILES_COLUMNS,
    ['session_id', 'path'],
    [defineVersion('current', SESSION_FILES_COLUMNS)],
  ),
  relocationMigration(
    'content',
    'pr_reviews',
    PR_REVIEW_COLUMNS,
    ['feature_id'],
    [
      defineVersion('current', PR_REVIEW_COLUMNS),
      defineVersion('pre-document', LEGACY_PR_REVIEW_COLUMNS, [
        'feature_id',
        'repo_id',
        'pull_number',
        'pull_title',
        'pull_url',
        'worktree_path',
        'base_branch',
        'status',
        'summary',
        'core_analysis',
        'changed_files',
        'created_at',
        'updated_at',
        'generated_at',
        'failure_message',
        'failed_at',
        'NULL',
      ]),
    ],
  ),
  relocationMigration(
    'tasks',
    'feature_tasks',
    FEATURE_TASK_COLUMNS,
    ['id'],
    [defineVersion('current', FEATURE_TASK_COLUMNS)],
  ),
  relocationMigration(
    'automations',
    'automation_runs',
    AUTOMATION_RUN_COLUMNS,
    ['id'],
    [
      defineVersion('current', AUTOMATION_RUN_COLUMNS),
      defineVersion('pre-run-output', PRE_RUN_OUTPUT_AUTOMATION_RUN_COLUMNS, [
        ...PRE_RUN_OUTPUT_AUTOMATION_RUN_COLUMNS,
        'NULL',
      ]),
      defineVersion(
        'pre-wp07-durable-occurrences',
        [
          'id',
          'automation_id',
          'started_at',
          'ended_at',
          'triggered',
          'status',
          'detail',
          'session_id',
        ],
        [
          'id',
          'automation_id',
          "'scheduled'",
          "'finished'",
          'NULL',
          'NULL',
          'NULL',
          'started_at',
          'started_at',
          'ended_at',
          'triggered',
          'status',
          'detail',
          'session_id',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
          'NULL',
        ],
      ),
    ],
  ),
  relocationMigration(
    'automations',
    'subagents',
    SUBAGENT_COLUMNS,
    ['id'],
    [defineVersion('current', SUBAGENT_COLUMNS)],
  ),
];

const AUTOMATIONS_STATUS_PLAN: TableCopyPlan = {
  sourceSchema: 'automations',
  sourceTable: LEGACY_AUTOMATIONS_TABLE,
  targetSchema: 'automations',
  targetTable: 'automations',
  targetColumns: AUTOMATIONS_COLUMNS,
  primaryKey: ['id'],
  versions: [defineVersion('pre-needs-auth-status', AUTOMATIONS_COLUMNS)],
  backupSourceSchema: 'automations',
  backupSourceTable: AUTOMATIONS_TABLE.name,
};

const AUTOMATIONS_STATUS_MIGRATION: ManagedMigration = {
  id: 'rebuild-automations-needs-auth-status',
  description: 'Rebuild legacy automations table so the needs-auth status is allowed',
  backupSchemas: ['automations'],
  requiresMigration(db) {
    return (
      tableExistsIn(db, 'automations', LEGACY_AUTOMATIONS_TABLE) ||
      !automationsStatusNeedsAuthAllowed(db)
    );
  },
  run(db, context, options) {
    runMigrationStage(
      db,
      this,
      'backup',
      'Backing up automations before rebuilding the status constraint',
      context,
      options,
      () => {
        context.backupPath = ensureMigrationBackup(db, this);
        setMigrationBackupPath(db, this.id, context.backupPath);
      },
    );
    runMigrationStage(
      db,
      this,
      'rename-legacy',
      'Renaming automations.automations to automations_legacy',
      context,
      options,
      () => {
        if (!tableExistsIn(db, 'automations', LEGACY_AUTOMATIONS_TABLE)) {
          db.exec(
            `ALTER TABLE automations.automations RENAME TO ${LEGACY_AUTOMATIONS_TABLE}`,
          );
        }
      },
    );
    runMigrationStage(
      db,
      this,
      'create-target',
      'Creating the replacement automations.automations table',
      context,
      options,
      () => {
        db.exec(qualifyTable('automations', AUTOMATIONS_TABLE));
      },
    );
    runMigrationStage(
      db,
      this,
      'copy',
      'Copying legacy automations rows into the replacement table',
      context,
      options,
      () => {
        insertMissingRows(db, AUTOMATIONS_STATUS_PLAN, AUTOMATIONS_STATUS_PLAN.versions[0]);
      },
    );
    runMigrationStage(
      db,
      this,
      'verify',
      'Verifying the rebuilt automations table matches the legacy rows',
      context,
      options,
      () => {
        verifyCopiedRows(
          db,
          AUTOMATIONS_STATUS_PLAN,
          AUTOMATIONS_STATUS_PLAN.versions[0],
        );
      },
    );
    runMigrationStage(
      db,
      this,
      'drop-source',
      'Dropping automations.automations_legacy',
      context,
      options,
      () => {
        db.exec(`DROP TABLE automations.${LEGACY_AUTOMATIONS_TABLE}`);
      },
    );
  },
  verifyRecoveredTarget(db, backupPath) {
    verifyRecoveredTargetFromBackup(
      db,
      this.id,
      backupPath,
      AUTOMATIONS_STATUS_PLAN,
    );
  },
};

const MANAGED_MIGRATIONS: readonly ManagedMigration[] = [
  ...RELOCATION_MIGRATIONS,
  AUTOMATIONS_STATUS_MIGRATION,
];

/**
 * Assigns the immutable creation ordinal (`seq`) to any *visible*
 * (feature-scoped) session rows that predate the column. Hidden
 * (internal/meta) sessions are intentionally left with a NULL `seq` so they
 * never consume a user-facing "Session #N" number; only feature-scoped
 * sessions carry the ordinal. Runs once per database: after every legacy
 * feature row has a value this becomes a no-op. New rows get their `seq` at
 * insert time in the session repo, so this only bootstraps the historical
 * feature rows in stable creation order (created_at, then id as a tiebreak).
 */
function backfillSessionSeq(db: DatabaseSync): void {
  const pending = db
    .prepare(
      "SELECT id FROM sessions WHERE seq IS NULL AND scope = 'feature' ORDER BY created_at, id",
    )
    .all() as unknown as { id: string }[];
  if (pending.length === 0) {
    return;
  }
  const maxRow = db
    .prepare(
      "SELECT COALESCE(MAX(seq), 0) AS max FROM sessions WHERE scope = 'feature'",
    )
    .get() as unknown as { max: number };
  const assign = db.prepare('UPDATE sessions SET seq = ? WHERE id = ?');
  let next = maxRow.max;
  for (const { id } of pending) {
    next += 1;
    assign.run(next, id);
  }
}

/**
 * Prompts longer than this are stored in `session_prompts`, with only this
 * prefix kept inline. Review Board metasessions store the whole PR diff
 * (megabytes each); inline, SQLite had to read through them to reach any later
 * column, so session lists took seconds and exceeded the maximum string length.
 */
export const SESSION_INLINE_PROMPT_CHARS = 4000;

/** Moves oversized prompts written by older builds into `session_prompts` (one-time). */
function externalizeLargeSessionPrompts(db: DatabaseSync): void {
  const limit = SESSION_INLINE_PROMPT_CHARS;
  const oversized = db.prepare('SELECT id FROM sessions WHERE length(CAST(prompt AS BLOB)) > ?')
    .all(limit) as unknown as { id: string }[];
  if (oversized.length === 0) return;
  const move = db.prepare('INSERT OR REPLACE INTO session_prompts (session_id, prompt) SELECT id, prompt FROM sessions WHERE id = ?');
  const shrink = db.prepare('UPDATE sessions SET prompt = substr(prompt, 1, ?) WHERE id = ?');
  db.exec('SAVEPOINT externalize_session_prompts');
  try {
    for (const { id } of oversized) {
      move.run(id);
      shrink.run(limit, id);
    }
    db.exec('RELEASE externalize_session_prompts');
  } catch (error) {
    db.exec('ROLLBACK TO externalize_session_prompts; RELEASE externalize_session_prompts');
    throw error;
  }
}

/** Applies the schema across the primary and attached databases. */
export function applySchema(
  db: DatabaseSync,
  options: ApplySchemaOptions = {},
): void {
  ensureGroupsAttached(db);
  for (const group of DATABASE_GROUPS) {
    for (const table of group.tables) {
      const ddl = group.schema === 'main' ? table.ddl : qualifyTable(group.schema, table);
      if (table.initialize !== undefined && !tableExistsIn(db, group.schema, table.name)) {
        db.exec('SAVEPOINT initialize_schema_table');
        try {
          db.exec(ddl);
          db.exec(table.initialize);
          db.exec('RELEASE initialize_schema_table');
        } catch (error) {
          db.exec('ROLLBACK TO initialize_schema_table; RELEASE initialize_schema_table');
          throw error;
        }
      } else {
        db.exec(ddl);
      }
    }
  }
  ensureMigrationJournalTables(db);
  for (const { table, column, ddl, schema } of ADDED_COLUMNS) {
    addColumnIfMissing(db, table, column, ddl, schema);
  }
  backfillSessionSeq(db);
  externalizeLargeSessionPrompts(db);
  if (indexExistsIn(db, 'usage', LEGACY_USAGE_CAPTURE_ROWS_TURN_INDEX)) {
    db.exec(`DROP INDEX usage.${LEGACY_USAGE_CAPTURE_ROWS_TURN_INDEX}`);
  }
  for (const migration of MANAGED_MIGRATIONS) {
    const journal = readMigrationJournal(db, migration.id);
    if (!migration.requiresMigration(db)) {
      if (journal !== null && journal.status !== 'completed') {
        finalizeRecoveredMigration(db, migration, journal);
      }
      continue;
    }
    beginMigration(db, migration);
    migration.run(db, { backupPath: null }, options);
    markMigrationCompleted(db, migration.id);
  }
  migrateUsageAccounting(db);
  migrateRetainedAccounting(db);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS usage.idx_usage_events_native_identity
    ON usage_events(provider, native_session_id, operation, native_message_id)
    WHERE native_session_id IS NOT NULL AND native_message_id IS NOT NULL`);
  for (const index of INDEXES) {
    db.exec(index.ddl);
  }
}

/** Rebuild atomically: old amounts and attribution survive, including reported zero. */
function migrateUsageAccounting(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA usage.table_info(usage_events)').all() as { name: string }[];
  if (columns.some((column) => column.name === 'charge_provenance')) return;
  const table = USAGE_TABLES.find((entry) => entry.name === 'usage_events')!;
  db.exec('SAVEPOINT usage_accounting');
  try {
    db.exec('ALTER TABLE usage.usage_events RENAME TO usage_events_accounting_legacy');
    db.exec(qualifyTable('usage', table));
    const legacyColumns = USAGE_EVENTS_COLUMNS.join(', ');
    db.exec(`INSERT INTO usage.usage_events (${legacyColumns}, charge_provenance, charge_unit)
      SELECT ${legacyColumns}, 'reported', 'aic' FROM usage.usage_events_accounting_legacy`);
    db.exec('DROP TABLE usage.usage_events_accounting_legacy');
    db.exec('RELEASE usage_accounting');
  } catch (error) {
    db.exec('ROLLBACK TO usage_accounting; RELEASE usage_accounting');
    throw error;
  }
}

function migrateRetainedAccounting(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA usage.table_info(retained_usage)').all() as { name: string; notnull: number }[];
  if (!columns.some((column) => column.name === 'cost' && column.notnull === 1)) return;
  const table = USAGE_TABLES.find((entry) => entry.name === 'retained_usage')!;
  db.exec('SAVEPOINT retained_accounting');
  try {
    db.exec('ALTER TABLE usage.retained_usage RENAME TO retained_usage_accounting_legacy');
    db.exec(qualifyTable('usage', table));
    const names = columns.map((column) => column.name).join(', ');
    db.exec(`INSERT INTO usage.retained_usage (${names}) SELECT ${names} FROM usage.retained_usage_accounting_legacy`);
    db.exec('DROP TABLE usage.retained_usage_accounting_legacy');
    db.exec('RELEASE retained_accounting');
  } catch (error) {
    db.exec('ROLLBACK TO retained_accounting; RELEASE retained_accounting');
    throw error;
  }
}
