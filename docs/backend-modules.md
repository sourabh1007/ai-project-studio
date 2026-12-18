# Backend module reference

Every directory under `backend/src`. Each module owns its own `config.ts` (namespace + zod schema + defaults) where applicable, and exposes ports/contracts for testability.

## Work organization
| Module | Responsibility | Key files |
| --- | --- | --- |
| `feature/` | Core feature aggregate/service and feature-scoped work-summary contract. Moving a feature to another repository re-homes its whole subtree (nested features and features inside its folders) in the same transaction, so their usage appears under the new repository. Session/folder moves (`feature-tree/`) re-attribute the moved sessions' usage (usage events, meta usage/operations, retained ledger, MCP and skill usage) in the same transaction as the placement change, and usage writes resolve the session's *current* feature, so a still-running tailer never credits the old feature. | `feature-service.ts`, `feature-contract.ts`, `feature-work-summary.ts` |
| `session/` | Session lifecycle: contracts, state machine, factory, launcher, reconciliation, transcript capture. | `session-launcher.ts`, `session-factory.ts`, `session-state-machine.ts`, `session-repo-port.ts` |
| `session-bootstrap/` | Composes launch-only available repository context, feature, prior-session-summary, and skill instructions without blocking session creation on background context. | `session-bootstrap.ts` |
| `feature-tasks/` | Generate, parse, and run AI task plans attached to a feature; track progress. | `feature-tasks-service.ts`, `task-plan-runner.ts`, `task-plan-parser.ts` |
| `pr-review/` | PR evidence/diff/change-graph and persisted review support. Legacy summary/core-analysis helpers are not the mounted Review Board's scored-review UX; current perspective analysis and sign-off are described in [PR reviews](features/pr-reviews.md). | `pr-review-service.ts`, `pr-diff-collector.ts`, `pr-review-prompt.ts`, `pr-review-parser.ts`, `config.ts` |
| `new-task/` | The New Task agent's engine: plans a change from a problem statement, then implements it as a parallel **team** (a lead agent decomposes the plan into file-disjoint slices; developer/tester sub-agents each lease a metasession and run concurrently), commits in an isolated git worktree, opens a PR, and makes the task Review-Board-eligible. Streams per-agent time/token/credit metrics and per-file diffs. | `new-task-service.ts`, `new-task-team.ts`, `new-task-prompt.ts`, `new-task-git.ts`, `new-task-pr.ts`, `new-task-run-hub.ts`, `new-task-contract.ts` |
| `bug-bash/` | The Bug Bash agent's engine: a scenario analyst reads the feature + repository and generates reviewable edge-case scenarios; on approval a lead agent splits them round-robin across **tester** sub-agents that each lease a metasession and run concurrently, then merges verdicts into a compiled findings report. Read-only — no worktree, edits, or PR. Streams per-agent time/token/credit metrics. | `bug-bash-service.ts`, `bug-bash-team.ts`, `bug-bash-prompt.ts`, `bug-bash-scenarios.ts`, `bug-bash-run-hub.ts`, `bug-bash-contract.ts` |
| `agents/` | The **agent platform**: a registry + service that make attachable feature agents (Review Board, New Task, Bug Bash) first-class — attachment persistence, prerequisite gating, namespaced routes/config, and per-agent usage roll-up — with no core hand-wiring. See [agents.md](agents.md). | `agent-contract.ts`, `agent-registry.ts`, `agent-service.ts`, `review-board-agent.ts`, `new-task-agent.ts`, `bug-bash-agent.ts` |
| `automation/` | Owns workspace-global monitors and tracked subagents: CRUD/lifecycle, interval scheduling and resume, pure condition evaluation, shell/HTTP/AI/CI checks, metasession/subagent/report/command actions, REST + MCP bridge progress, and live automation events. | `automation-contract.ts`, `automation-service.ts`, `automation-scheduler.ts`, `check-runner.ts`, `action-runner.ts`, `subagent-service.ts`, `condition.ts`, `config.ts`, `persistence/automation-repo.ts`, `persistence/subagent-repo.ts` |
| `skills/` | Skill tagging + prompt composition (instruction blocks seeded into sessions). | `skills-service.ts`, `skill-prompt-composer.ts`, `skills-repo-port.ts` |
| `working-changes/` | Per-session review of uncommitted changes in the session's checkout (any git remote, including Azure DevOps). Lists changes (session-reported files first, untracked scan opt-in) and shows unstaged and staged hunks separately. Accept stages a hunk or file, Revert discards it with an undo backup, Unstage reverses an Accept, and accepted changes can be committed. A pull request preview diffs the merge base with the target branch against the working tree (commits, files, per-file diff). Patches are byte-exact, flags are pinned, reads take no optional locks, writes are queued per checkout with `index.lock` retries, and a file token rejects stale actions. `.docx` text is extracted in a background worker. | `working-changes-service.ts`, `diff-parse.ts`, `status-parse.ts`, `compare-link.ts`, `working-changes-fs-adapter.ts`, `document-text-worker-adapter.ts`, `config.ts` |
| `session-graphs/` | A session's **Change graph** and **Code graph**. The Change graph runs the PR review's static change-graph builder (in its own worker) on the session's pull request preview diff. The Code graph lists the repository's `.csproj`/`.fsproj`/`.vbproj` files (`git ls-files -s`, so a scan is reused until a project file changes), parses `ProjectReference`s in a worker, maps changed files to their deepest project and walks dependents breadth-first (bounded by `maxImpactDepth`/`maxImpactNodes`). References through MSBuild properties (`$(Root)\X\X.csproj`) resolve by unique path suffix. Clicking a block or project asks the meta AI (tool-less, single shot) for concise bullet explanations, cached until the diff changes. | `session-graphs-service.ts`, `project-graph.ts`, `explain-prompts.ts`, `project-lister.ts`, `project-scan-worker-adapter.ts`, `config.ts` |

## Execution
| Module | Responsibility | Key files |
| --- | --- | --- |
| `provider/` | Provider abstraction + registry/resolver + Copilot, optional Agency and native Claude v2 adapters + provider-owned history/usage/process boundaries. | `provider-contract.ts`, `provider-registry.ts`, `provider-resolver.ts`, `copilot-adapter/`, `agency-adapter/`, `claude-adapter/`, `cli-store/` |
| `terminal/` | PTY + WebSocket adapter for live interactive sessions; enforces transport/prompt readiness and delivers available repository/feature/memory/skill instructions using provider capabilities. | `terminal-manager.ts`, `terminal-session.ts`, `node-pty-spawner.ts`, `executable-resolver.ts` |
| `meta/` | Runs/parses provider-neutral headless AI sessions (**metasessions**) used for summaries, plans, repository analysis, PR reviews, and agents. A decorator chain composes them: owned → recording (Saved AI operations) → pooled → warm **ACP** pool, falling back to a cold launch. Accepts a working directory and hidden internal scope. See [metasessions.md](metasessions.md). | `meta-runner.ts`, `owned-meta-runner.ts`, `recording-meta-runner.ts`, `pooled-meta-runner.ts`, `acp/`, `meta-response-extractor.ts` |
| `mcp/` | Mounted category/source manager: provenance, capability-aware read/write configuration and independent bounded tool probes. Probes go through `mcp-inspection-gate.ts`: each spawned server is admitted by the shared process cap/free-memory reserve, concurrent probes of the same spec share one process, and successful results are cached for `mcp.inspectionCacheTtlMs` (keyed by a hash of the spec; cleared on any configuration change). Windows probe trees are killed tree-first. Ordinary changes apply to later CLI launches; not generic live restarts/tool toggles. | `mcp-category-service.ts`, `mcp-categories.ts`, `mcp-contract.ts`, `mcp-inspection-gate.ts`, `mcp-tool-inspector-adapter.ts` |

## Telemetry & cost
| Module | Responsibility | Key files |
| --- | --- | --- |
| `usage/` | Ingests CLI/OTel usage: tail, dedup, normalize, and record to persistence; emits `usage.recorded`. | `usage-recorder.ts`, `cli-usage-tailer.ts`, `usage-normalizer.ts`, `usage-repo-port.ts` |
| `credit/` | Converts usage events to credits (AIC) via pluggable strategies. | `credit-calculator.ts`, `credit-strategies.ts` |
| `aggregation/` | Read-side rollup joining usage with session membership/timing into feature/workspace analytics. `cached-aggregate-reader.ts` serves rollups from a bounded LRU (`aggregation.cacheMaxEntries`, default 200) keyed by a **usage revision** that `persistence/usage-revision.ts` bumps through connection-scoped TEMP triggers on every write to `usage_events`, `meta_usage_records`, `retained_usage`, and on session insert/delete/scope change — so recording, retention, deletion, feature moves and migrations invalidate without each writer publishing an event. Reads inside an open transaction bypass the cache; MCP rollups always read through. | `feature-analytics.ts`, `aggregation-contract.ts`, `cached-aggregate-reader.ts` |
| `usage-detail/` | Per-turn usage drill-down. Feature/repo scopes are one joined SQL query (`persistence/usage-detail-repo.ts`) ordered by (start ms, session id, turn index) with keyset paging: `?limit=` (default 1000, clamped to `usageDetail.maxPageSize` 5000) and `?cursor=` = JSON `[startedAt, sessionId, turnIndex]` of the last row; a short page is the last. | `usage-detail-service.ts`, `config.ts` |
| `ide-usage/` | Computes "IDE AI" overhead usage (including hidden repository-analysis meta sessions) separately from visible development work. | `ide-usage-service.ts` |

## Knowledge
| Module | Responsibility | Key files |
| --- | --- | --- |
| `summarizer/` | Feature/session transcript collection and summary prompt/response pipeline. | `summary-runner.ts`, `transcript-collector.ts`, `summary-store-port.ts` |
| `session-summary/` | Per-session summary generation and automatic triggering on session end. | `session-summary-runner.ts`, `session-summary-auto.ts` |
| `repository-context/` | Generates and coordinates repository understanding. Reads `HEAD` and tracked files through Git, collects bounded text evidence, prioritizes guidance/docs/build files, uses single-pass or top-level chunk+synthesis analysis for large repositories, persists lifecycle state, refreshes changed checkouts, and publishes updates. | `repository-context-coordinator.ts`, `repository-evidence-service.ts`, `evidence-builder.ts`, `repository-context-generator.ts`, `repository-analysis-executor.ts`, `config.ts` |
| `session-import/` | Imports provider-native past sessions into workspace sessions. | `session-import-service.ts` |
| `copilot-history/` | Reads the provider's historical session database for import/analysis. | `copilot-history-reader.ts`, `copilot-history-db.ts` |

## Platform
| Module | Responsibility | Key files |
| --- | --- | --- |
| `kernel/` | Shared primitives: event bus, clock, ids, logger, typed error classes. | `event-bus.ts`, `clock.ts`, `logger.ts`, `error-types.ts` |
| `config/` | Config infrastructure: schema registry, env loader, validation, secret resolution. | `config-schema-registry.ts`, `config-loader.ts`, `config-validator.ts` |
| `persistence/` | SQLite connection, schema, and repos for every persisted aggregate. Storage is split across several sibling database files (see below) attached through one connection. `repository-context-repo.ts` atomically upserts lifecycle state, retains last-good content during later attempts, and deletes context with its repository. Internal-session scope is persisted for visibility filtering while meta usage remains available to IDE AI reports. | `db/connection.ts`, `db/schema.ts`, `repository-context-repo.ts`, `*-repo.ts` |
| `workspace/` | Workspace admin/path utilities and migration helpers. Feature deletion quiesces every feature/session of the subtree concurrently (one bounded wait), deletes all rows in one transaction so the feature disappears at once, and tears worktrees down in the background. | `workspace-admin-service.ts`, `workspace-paths.ts` |
| `api/` | HTTP/SSE boundary: Express adapter, route table, controllers, validation, stream forwarding. Repository routes initialize/read/refresh background context and publish `repository.context.updated`. PR evidence/review and automation routes own their persisted lifecycle updates. Session creation does not wait for optional repository context; execution still requires the active-provider and transport readiness gates. Every request is logged with a request id (`x-request-id`), status and duration: failures at error, rejections at warn with the error kind and cause chain, changes and slow (≥3 s) reads at info, routine reads at debug. | `routes.ts`, `express-adapter.ts`, `repo-controller.ts`, `pr-review-controller.ts`, `automation-controller.ts`, `terminal-controller.ts`, `usage-stream.ts` |
| `ide-control/` | Console control of the IDE: a catalog of switchable capabilities (each an `ide_*` MCP tool), live on/off and approval settings (`ideControl` namespace, read live), and a command bus that publishes `ide.command` to IDE windows and resolves with their acknowledged outcome or a timeout. See [features/console-control.md](features/console-control.md). | `ide-capabilities.ts`, `ide-control-service.ts`, `config.ts`, `../api/ide-control-controller.ts` |

## Persistence layout (multiple databases)

Rather than one monolithic file, the workspace is partitioned into several SQLite database files so append-heavy data stays out of the small core catalog and each file remains light and independently manageable. `db/connection.ts` opens the primary file and `ATTACH`es the siblings (in-memory databases when the primary is `:memory:`); `db/schema.ts` declares the grouping in `DATABASE_GROUPS` and owns the layout.

| File | Schema alias | Tables |
| --- | --- | --- |
| `workspace.db` (primary) | `main` | `features`, `sessions`, `repositories`, `repository_contexts`, `skills`, `skill_attachments` |
| `usage.db` | `usage` | `usage_events` |
| `content.db` | `content` | `transcripts`, `summaries`, `session_summaries`, `session_files`, `pr_reviews` |
| `tasks.db` | `tasks` | `feature_tasks` |
| `automations.db` | `automations` | `automations`, `automation_runs`, `subagents` |

- Table names are globally unique, so repos keep issuing unqualified SQL and cross-group reads (e.g. `aggregate-repo`'s `usage_events ⋈ sessions` visibility filter) work through the single attached connection.
- The FK-linked pair `repositories` → `repository_contexts` (ON DELETE CASCADE) stays in the same file because SQLite cannot enforce foreign keys across attached databases.
- Opening an older single-file `workspace.db` transparently relocates the partitioned tables into their sibling files on first run (`applySchema` moves each table out of `main`, then drops the primary copy).
- Every file runs in **WAL** journal mode with `synchronous = NORMAL`, and every connection (including the read-only usage-summary worker) sets a `busy_timeout` of 3 s (`BUSY_TIMEOUT_MS`). Readers and the single writer never block each other. Previously the default rollback journal with no timeout made any write that overlapped a read fail at once with "database is locked", which once left starting consoles unsaved (they could not connect or close). Under WAL a transaction spanning attached files is atomic per file; migrations keep their own journal and backups (`VACUUM INTO`; restore removes stale `-wal`/`-shm`).
- Saving a console that just started is retried with backoff if storage refuses (`session/resilient-session-save.ts`); a retry never overwrites newer state, and an end that arrives first is recorded rather than ignored.

## Metasession recovery

Warm metasessions (`meta/acp/acp-pool.ts`) power every AI feature, so the pool heals itself (`meta/meta-recovery.ts`, a pure coordinator wired in `startWarmPool`):

- **Classification** (`meta/meta-failure.ts`): failures are sorted into `auth`, `access`, `quota`, `model`, `timeout`, `process` or `unknown`, with a one-line summary stripped of CLI banners and noise such as "Failed to reclaim scratch directory". Text-level `Error: Execution failed` replies are reported through `onCliFailure`.
- **No churn:** the first session retired for failed turns is replaced at once; after that, replacements back off (5 s doubling to 5 min) until any turn succeeds. Every session carries a pool **generation** (bumped by recycle/restart), so late failures from replaced sessions are ignored.
- **Credential recovery:** an `auth`/`access` failure starts one single-flight recovery:
  1. Hold new work (queued requests wait within their deadlines).
  2. Refresh the `gh` token.
  3. Try each credential source on a fresh generation with one tiny probe turn (`health-probe` purpose, bypassing the hold).
  - `ide-token` injects the IDE's `gh` token.
  - `provider-default` (`github-auth/github-credential-env.ts` `metaCredentialEnv`) removes the IDE-injected `GH_TOKEN`/`GITHUB_TOKEN` from the **metasession child env only**, restoring any value the user set, so the CLI uses its own sign-in.
  - The working source is remembered per provider (`meta.recovery.rememberedSources`) and new metasessions start with it; a source the user pins is never overridden.
  - Providers apply the policy through the generic `metaEnv` hook for warm and cold metasessions. Interactive Agency consoles separately restore native authentication by removing IDE-injected credentials; they do not follow the metasession credential-source selection.
- **Needs the user:** if no source works, the state becomes `needs-action` with actions (`sign-in-github`, `open-cli-login`, `retry`). Recovery retries every 10 min and whenever the `gh` token changes. A changed token while healthy recycles sessions so none keep a stale one.
- **Strict-warm work** (the Review Board) waits up to `waitForRecoveryMs` for recovery in progress and fails fast with `MetaSessionsUnavailableError` (non-retryable, carries the health) while action is needed. Ordinary work goes cold while the pool recovers.
- **API** (`api/meta-pools-controller.ts`): `GET /meta/pools` includes `health`. Also:
  - `POST /meta/pools/recover` and `POST /meta/pools/restart` (restart clears all backoff; both start the pool if it never started).
  - `POST /meta/pools/sessions/:id/recycle` (after its turn when busy).
  - `POST /meta/pools/sessions/:id/stop` (cancels the turn through its own signal, so the turn ends as a cancellation rather than a CLI failure).
  - `PUT /meta/pools/credential-source`.
  - `GET /meta/pools/usage?hours=` (operations grouped by service from label/purpose/agent; `meta/meta-usage-by-service.ts`).
- **Logging:** incidents are logged when opened and resolved, along with every recovery attempt, credential-source changes and manual actions. Turn failures are logged with their kind, summary, session and generation.

## Background repository clones

- `repo/clone-jobs.ts` runs `git clone` outside the HTTP request (`POST /repos/clone-jobs` → `202` with the job; `GET /repos/clone-jobs[/:id]`). Problems knowable up front — an empty or existing target folder, or a clone already running into it — are rejected synchronously; clone failures are recorded on the job. A successful job creates the repository and starts its context; a failing context step never fails the job. Jobs live in memory (the most recent 20 finished are retained), so a restart forgets them; git removes a failed clone's folder itself. `POST /repos` with `mode: 'clone'` still clones synchronously for API compatibility.
- `repo/azure-repo-lister.ts` uses Azure DevOps' `webUrl` only when it names the requested organization; otherwise (renamed or legacy organizations) the clone URL is rebuilt under the organization that was listed.

## Repository context lifecycle

- `pending`, `generating`, `ready`, `stale`, and `failed` are persisted in `repository_contexts` with source revision, transition timestamps, and retryable failure details.
- `repository-context-coordinator.ts` deduplicates background jobs. On startup it creates missing records, resumes interrupted states, and compares saved revisions with current Git `HEAD`; changed checkouts become stale and regenerate.
- Generation and revision failures retain the last successful content for the
  viewer. Bootstrap uses non-empty ready content when available and continues
  without optional repository context after its bounded lookup budget.
- Generation runs as an ordered, tracked pipeline (`repository-context-steps.ts`): `collect-evidence` → `analyze` → `persist`. Each step's status (`pending`/`running`/`ok`/`failed`/`skipped`) and detail are persisted in `repository_contexts.steps` and streamed live; on failure the failing step key is stored in `failure_step` and remaining steps are skipped, so the UI shows exactly where collection stopped.
- Evidence collection is tracked-file-only and bounded by file bytes, per-file characters, total characters, tree length, and file count. Binary, oversized, ignored-directory, absolute, and traversal paths are rejected.
- Large repositories are grouped by top-level path, bounded by `maxChunks`/`maxChunkChars`, summarized per module, then synthesized. All prompts explicitly treat repository contents as untrusted, read-only evidence.
- Repository analysis runs as an internal meta session in the checkout directory. It is hidden from visible session lists/events and development rollups, while its usage is credited under IDE AI.

## Session bootstrap

`session-bootstrap/session-bootstrap.ts` is evaluated immediately before launch
so memory and skills are current. Development context includes monitoring
guidance, an available ready repository summary, layered Shared Context, feature
details, bounded completed-development-session summaries and effective skills.
One-shot launchers prepend it while preserving the user request; interactive
delivery uses each provider's bootstrap capability. PR worktrees reuse their base
repository's optional summary.

User-authored Shared Context is owned separately by `context-store/`, composed
from workspace/repository/feature layers even for internal runs. AI context
merges compare the source document snapshot before saving; a concurrent manual
change or deletion produces a conflict instead of overwriting newer guidance.

## Migration recovery

Managed historical migrations use explicit column mappings/defaults and record
their stages in `schema_migrations` and `schema_migration_stages`. File-backed
migrations create quiesced SQLite backups before copying data, verify row counts
and contents, and only then retire legacy tables. Existing conflicting rows fail
visibly rather than being silently ignored.

After an interrupted migration, a missing legacy table alone does not establish
success: the replacement is verified against the recorded backup. Missing,
damaged or unreadable recovery data leaves a failed journal and an actionable
error. `restoreMigrationBackup()` requires all live database connections to be
closed. Cross-file WAL crash atomicity is not assumed; recovery relies on staged
verification and the retained backup.

## Terminal transport and recovery

Terminal WebSockets use protocol v2 with a PTY generation, ordered input
sequence, readiness state and explicit acknowledgements. A written acknowledgement
means the PTY accepted the write, not that a command completed. Startup input is
bounded and queued until ready; reconnecting never blindly replays uncertain
input. The browser and backend must be upgraded together.

Interactive retry never reconstructs commands from browser keystrokes. Only an
exact provider-confirmed replay-safe request can authorize automatic replay.
Current providers do not supply that confirmation, so errors surface manual
retry guidance. New user input, cancellation, replacement and shutdown invalidate
older recovery, including delayed analysis and submit keystrokes. Normal initial
bootstrap still precedes queued user input.
`selfRecovery.enabled` defaults to true, but does not bypass this provider
confirmation gate or authorize replay of uncertain input.

Persisted terminal transcripts use a per-session streaming ANSI filter. CSI,
OSC and other control strings can span PTY chunks without leaking fragments
into summaries; unterminated control strings do not accumulate parser buffers.
Live output remains raw rather than being rewritten by the transcript filter.

Scrollback and transcript limits count UTF-8 bytes, not JavaScript string length.
Retention uses blocks of at most 4,096 UTF-16 code units and head offsets rather than
rescanning or copying a full window for each character. A split surrogate pair
is completed before retention; malformed standalone units become U+FFFD, with
at most one pending high surrogate held outside the retained-byte budget.

Truncated replay starts at a parser-confirmed text boundary; it is not a full
terminal-screen reconstruction. A client joining inside a discarded control
string waits until that control ends, without buffering its payload. Joining
between the two ST characters or the halves of a surrogate pair preserves the
required pending context. Clients already receiving live output retain the
original frames; late joiners may receive a boundary-trimmed first frame.

The browser requests `/stream?output=0` for workspace events and does not retain
a second, unused stdout/stderr history in React state. Terminal output continues
through the dedicated WebSocket; lifecycle, file, notice and usage events still
arrive over SSE. Omitting `output=0` preserves the existing SSE output behavior
for other API consumers. This removes redundant output retention, not the need
for separate slow-consumer and usage-history budgets.

## Warm execution failure policy

Cold fallback after a warm attempt requires explicit evidence that the prompt
was not dispatched. Unknown failures and post-dispatch timeouts do not authorize
another execution. Uncertain clients are quarantined and disposed rather than
leased again; process counts retain stopping clients until their exit.

## Composition root
`main.ts` — registers config schemas, builds deps, wires providers/services/repos/routes, and starts the server. Adding a module means wiring it here.

## Automation run identity and uncertain retries

Scheduled checks and Run now share scheduler admission. Run history distinguishes
`queued`, `checking`, `acting`, `finished`, `cancelled`, `interrupted` and
`uncertain` phases, separately from the final `ok`/`failed`/`skipped` outcome.
Records include their scheduled/manual source, durable deduplication identity,
scheduled time, dispatch time and check-provided occurrence key. A process exit
or cancellation is not proof that a dispatched external action had no effect.

An automation's `uncertainty` exposes a warning `summary` and
`unresolvedRunIds`. All unresolved occurrences matter, not just the newest one;
an unresolved occurrence without a known identity blocks automatic replay.
Ordinary polling or resume must not substitute for deliberate retry authorization.

`POST <api.basePath>/automations/:id/run` accepts an optional body:

```json
{
  "uncertaintyAcknowledgement": {
    "snapshotRunIds": ["unresolved-run-id"],
    "targetRunIds": ["unresolved-run-id"]
  }
}
```

`snapshotRunIds` describes the full unresolved snapshot presented to the user;
`targetRunIds` identifies the attempts they deliberately authorize retrying.
Clients must present the risk that effects may already have occurred, rather
than manufacture acknowledgment from an ordinary Run now click. Stale
acknowledgments are not permission to retry newly discovered uncertainty.
Retry records preserve the acknowledged targets and snapshot; authorization is
not evidence that an old uncertain outcome succeeded.

Ordinary busy Run now requests can coalesce with existing work. An acknowledged
retry that conflicts with an owned scheduled run or another owned retry returns
`409 Conflict`, rather than claiming acceptance and discarding the authorization.
An unowned queued manual retry can reuse its durable identity only with the same
persisted acknowledgment. The UI retains rejected confirmation errors and
refreshes visible run history on updates and reopening.

## Saved AI operations

`meta/recording-meta-runner.ts` assigns an application-owned operation ID before
dispatch and persists lifecycle state and full results in `usage.meta_operations`.
Restart recovery marks unfinished operations interrupted without re-executing
them. Unknown or unsupported usage is not treated as zero cost.

Physical ownership aggregates every warm/cold attempt independently. A cold
deadline expiry or routing cancellation before dispatch records a settled
`not-started` attempt rather than leaving a phantom native hold. That proof does
not release an earlier warm attempt: quarantined native work still requires its
own exit confirmation. Scoped quiescence includes result persistence and
ownership-bookkeeping completion.

`GET <api.basePath>/meta/operations` returns paginated metadata, with optional
`featureId`, `sessionId`, `automationId`, `after`, and `limit` parameters.
`GET <api.basePath>/meta/operations/:operationId` retrieves the full stored result.
The `metaOperations` namespace defaults to pages of 25, a maximum page size of
100, and recovery pages of 100. Settings > Metasession mounts the saved-operation
viewer under the normal API provider. Session-filtered pages use the normalized
`usage.meta_operation_sessions` index and keyset pagination rather than scanning
JSON histories. Initial creation atomically backfills application/origin session
IDs, never provider-session IDs. Operation writes update the index in the same
transaction; scoped deletion cascades to its index rows within usage storage.

## Shared headless process admission

The `processAdmission` namespace defaults to 16 total process reservations, at
most 12 warm ACP hosts, and 32 queued acquisitions shared between warm waiters
and cold launches. One admission instance is injected into every warm pool
(including pools added live) and the headless session launcher. At least one
slot is reserved from warm prefill for cold work; queued cold launches take
priority when native capacity becomes free. These are host/startup limits:
interactive PTYs and provider-created descendant processes are not included.

### Shared memory reserve and shedding under a memory crunch

Memory is shared, not reserved per metasession. `processAdmission.minFreeMemoryMb`
(default **768 MB**) is one app-wide reserve of free system memory, measured live
at every start, for warm ACP hosts, cold headless launches and worker isolates
(`kernel/worker-admission.ts`). While free memory is below it:

- Warm pools do not grow or replace sessions (`tryAcquireWarm` returns null).
- Cold launches, including Review Board lenses, wait instead of spawning. They
  start as soon as memory recovers, or fail with a `low-memory`
  `ProcessAdmissionError` naming the free and reserved MB after
  `processAdmission.memoryWaitMs` (default **60 s**).
- Every 2 seconds `resourceOptimizer.shed()` retires one warm metasession, down
  to one, and logs `Low memory: releasing a warm metasession…`. Idle sessions go
  first, warming ones next, and busy ones only after their current turn, so
  in-flight work is never killed.
- Fan-outs that size themselves from live warm sessions (Review Board,
  repository insights) narrow automatically.

When memory is back above the reserve, `recheckMemory()` admits waiting
launches and wakes the pools. The next AI request then restores the pool size
saved before shedding, unless the user resized the pool in the meantime.

Reservations survive startup, quarantine, and unconfirmed termination until
actual native exit or proven failure before spawn. Queue cancellation releases
its queue slot without releasing any still-live process. Global shutdown closes
admission before cancelling producers, preventing replenishment during drains.
Pool closure attempts every client even when an individual disposal fails.
Warm sessions boot up to three at a time (`maxConcurrentBoots`), so one slow or
failing boot cannot hold the rest of the pool back. A failed boot (initialize
error, timeout, or the CLI exiting while starting) is logged with its cause,
shown in Settings → Metasession pools, and retried with exponential backoff
(capped at one minute) that every refill path respects, instead of restarting
the same slot every second. A failed turn no longer discards a healthy session:
the agent refusing a session or model leaves the process reusable, and the pool
replaces a session only when its process broke or after two failed turns in a
row. Every replacement (including an unexpected exit, with the CLI's exit code
and last diagnostics) is logged and shown in Settings → Metasession pools.
If the CLI rejects the `auto` model because a reasoning effort was applied from
outside the IDE (for example a managed GitHub model policy), the pool restarts
its sessions with `--reasoning-effort none`, and, if `auto` is still refused,
without a model so the CLI's own policy model applies
(`meta/acp/auto-effort-fallback.ts`). A turn that asks for a model the session
does not offer (retired, or excluded by a managed policy) runs on the session's
own model instead of failing; the activity says so and the turn records the
model actually used.
Quarantined live clients remain eligible for later termination retries; a
successful kill request alone never releases their reservations.
Live resizing also continues its retirement sweep after a failed termination
and retries quarantined clients on a subsequent resize, without interrupting
busy turns that were deliberately allowed to drain.
Removing a pool sets its target to zero immediately to prevent replenishment,
retains its draining status until native exits, and reports/retries retirement
errors rather than abandoning cleanup or throwing from a timer. Settings keeps
saved targets after failed live changes and offers an explicit Save retry
instead of claiming that every live operation succeeded.
Saved limit changes are restart-gated like other general configuration; the
internal `reconfigure` port supports safe retirement without treating a lowered
limit as proof that a process exited.

`GET <api.basePath>/meta/pools` includes current headless counts and limits.
Settings shows capacity-limited warm targets explicitly, including the actual
ready/warming counts, rather than reverting a saved target or implying that
blocked warm-up has completed.

## Bounded live streams

The `sse` configuration namespace limits all three SSE endpoints (workspace,
installation and self-heal) together. Defaults are 32 connections, 1 MiB per
frame, 2 MiB buffered per connection, 16 MiB in total, and a 30-second blocked
write timeout. Queued frames retain order and resume on native `drain`; final
events flush before a normal end. Overflow or a stalled connection is logged
and disconnected rather than silently dropping individual events. Native
write buffers count toward the budgets, and closing a connection removes its
subscriptions and timers. Admission returns HTTP 503 when the connection limit
is reached. Saved overrides apply when the backend starts.

The renderer bounds each derived live cache to 256 entries and 256 Ki serialized
UTF-16 code units, including keys. Payloads over 1 Mi code units are rejected
before JSON parsing. It explains interruptions/evictions in the connection
banner; reconnecting is not presented as replaying missed events. Persisted
usage remains authoritative. Incomplete live-only usage shows **Usage pending**
instead of a lower or zero total, and correction/reconnect signals refresh saved
statistics even when cache entry counts do not change. High-frequency activity
lines do not trigger statistics requests.

## Clipboard attachment limits (desktop)

Native image paste uses `desktop/owned-attachments.cjs` and stores uniquely
named, session-labelled files under the application profile, not the shared
temporary directory. Limits are 8 MiB per file, 64 MiB total, and 64 files,
including files retained after restart. Images exceeding 16,777,216 pixels or
8192 pixels on either axis are rejected before PNG encoding; Electron's initial
native clipboard acquisition itself cannot be pre-bounded by this API.

Copied Explorer paths stay external and structured until terminal encoding;
they are never adopted or deleted. Quota, storage, and image errors are visible
and do not trigger fallback text paste or automatic replay.

Automatic attachment cleanup is **not available**: a paste acknowledgement or
an app-session deletion does not prove that resumable provider history no longer
references a file. Retained images continue counting toward quota. The internal
`releaseConfirmedUnused` port requires authoritative permanent-unreference proof
and a current issued lease; durable post-restart lease recovery is not wired.
Legacy global-temporary-directory images are not adopted or removed.

Settings > Diagnostics > Retained clipboard images provides manual quota recovery.
Manual removal is a separate, destructive user action, not a claim that images
are no longer referenced. The native bridge lists bounded image-file metadata
and issues opaque, per-listing selection IDs instead of accepting renderer
paths. Removal requires both a native confirmation and acknowledgement that
active, previous, or resumed prompts may break. Sender trust and selected-file
identity are rechecked after confirmation; changed, linked, or stale selections
are rejected. Partial failures report how many files were actually removed.
Manual removal works after restart and frees the corresponding storage quota.

## Ongoing usage recovery

Ended sessions remain eligible for usage capture when provider data is late or
temporarily unavailable. `lifecycle/stopped-capture-recovery.ts` visits unfinished
captures through bounded keyset pages, using one application-level timer rather
than a polling timer per historical session. The `lifecycle` namespace defaults
to eight captures per tick (`stoppedCaptureRecoveryPageSize`) every 1,500 ms
(`stoppedCaptureRecoveryIntervalMs`). Ephemeral tailers perform bounded,
resumable finalization and are stopped after each visit. Their per-capture
work remains subject to the usage capture page/final-drain budgets. Missing/live
sessions are skipped; failed entries do not prevent later entries from being
considered.

The coordinator preserves fair page progress when stopped mid-pass and rejects
callbacks from older start/stop generations. It rechecks session ownership after
tailer construction. Page reads, per-entry recovery and cleanup failures are
reported separately. During coordinated shutdown, `stop()` invalidates periodic
work; an explicit `finalize()` can perform one bounded pass before database
closure. Source EOF alone does not establish authoritative usage finality.

## Bounded file logging

The `logging` namespace controls the file sink. Defaults are 10 MiB per file
(`maxFileBytes`), 14 retained files including the active file
(`retainedFileCount`), and 64 KiB per record including its newline
(`maxRecordBytes`). File capacity must be at least record capacity. Settings
changes take effect on backend restart; saved overrides apply after opening the
workspace database, with environment values taking precedence. Bootstrap
diagnostics use the console until that effective retention policy is available,
so startup does not prune files using defaults that differ from saved settings.

Files roll over by day and size. Retention applies only to regular files with
the configured prefix and recognized daily/sequence naming, preserving unrelated
files and symlinks. Space is reclaimed before admitting another managed file;
with a one-file policy, a full owned file is replaced rather than allowing
archives to grow. Failed pruning prevents additional managed files instead of
silently disabling the budget. Normal appends recheck the target and its size
without rescanning the entire directory.

Formatting bounds bytes, depth, node count and collection traversal. Oversized,
circular or unsupported values are explicitly truncated or omitted; ordinary
accessors and custom serializers are not used to expose otherwise hidden
properties. `Error` values are the exception: they are written as their name,
message, stack, own fields (`kind`, `code`) and `cause` chain instead of `{}`.
File/retention/formatting failures produce bounded metadata
notifications, with repeated failures deduplicated and recovery tracked by
operation, rather than recursive logging or unbounded archive growth.

What is logged, end to end (one JSON line each, in `app-YYYY-MM-DD.log`):

- **API requests** — request id (`x-request-id`), route, URL, status and
  duration; failures at error, rejections at warn with the error kind and cause
  chain, changes and slow reads at info, routine reads at debug.
- **AI operations** (`meta/logging-meta-runner.ts`) — `AI operation started` /
  `finished` / `failed` / `cancelled` with operation id, label, purpose,
  feature, provider, model, duration, transport, resolved model, usage and, on
  failure, the error, its kind, cause chain and stack. Prompt text is never
  logged.
- **Sessions** — `Session started` / `Session ended` with kind, provider, model,
  status and exit code; warm metasessions log boot failures, replacements and
  every failed turn; the model list each CLI session reports is logged when it
  changes.
- **Console control** — every IDE command requested and its outcome; saved
  answers typed into a CLI setup question.
- **UI** — `UI error` / `UI warning` from IDE windows (`POST /api/client-logs`):
  uncaught errors, unhandled promise rejections, failed renders and every error
  shown to the user, with stack and view; repeats are skipped for 30 s and the
  endpoint accepts at most 120 entries a minute.
- Credential refreshes log at info only when a credential changes; the
  once-a-minute refresh itself is debug.

These limits assume one application writer owns the configured log directory
and prefix. Target checks reject symlinks and nonregular files, but are not an
adversarial filesystem race defense or a transaction across multiple writers.
