# Backend module reference

One row per directory under `backend/src`. Modules follow ports & adapters:
pure services behind `*-contract.ts`/`*-port.ts` interfaces, thin IO adapters,
and a `config.ts` trio (`<X>_NAMESPACE`, zod schema, defaults) registered in
`backend/src/main.ts` — the only place dependencies are wired. The **Config**
column is the module's config namespace (— means none).

## Work organization
| Module | Config | Responsibility | Key files |
| --- | --- | --- | --- |
| `feature/` | — | Feature aggregate/service, feature environment, work summary. Moving a feature to another repository re-homes its whole subtree in one unit of work. | `feature-service.ts`, `feature-contract.ts`, `feature-work-summary.ts` |
| `feature-tree/` | `featureTree` | Folders (feature groups) and session/folder/feature placement. Moves re-attribute usage atomically (see [Usage accounting](#usage-accounting)). | `feature-tree-service.ts`, `feature-groups-repo-port.ts` |
| `session/` | `session` | Session lifecycle: state machine, factory, launcher, reconciler, transcript capture, retried saves (`resilient-session-save.ts`). | `session-launcher.ts`, `session-factory.ts`, `session-state-machine.ts` |
| `session-bootstrap/` | — | Composes launch-time context (see [Session bootstrap](#session-bootstrap)). | `session-bootstrap.ts` |
| `session-worktree/` | `sessionWorktree` | Resolves each session's checkout/worktree and launch cwd; recovers broken checkouts. | `shared-session-checkout.ts`, `session-launch-cwd.ts`, `checkout-recovery.ts` |
| `worktrees/` | — | Lists managed worktrees and guards their removal against live terminals, sessions and metasessions. | `worktree-service.ts` |
| `session-files/` | — | Contract for files a session created or edited (reported by provider output scanners). | `session-files-contract.ts` |
| `working-changes/` | `workingChanges` | Per-session review of uncommitted changes: unstaged/staged hunks, accept (stage), revert (with undo backup), unstage, commit, PR preview. Byte-exact patches, writes queued per checkout with `index.lock` retries, stale-token rejection; `.docx` text extracted in a worker. | `working-changes-service.ts`, `diff-parse.ts`, `status-parse.ts` |
| `session-graphs/` | `sessionGraphs` | Session **Change graph** (PR change-graph builder in a worker) and .NET **Code graph** (`.csproj`/`.fsproj`/`.vbproj` `ProjectReference` impact walk bounded by `maxImpactDepth` 8 / `maxImpactNodes` 60); tool-less AI explanations cached per diff. | `session-graphs-service.ts`, `project-graph.ts`, `project-scan-worker-adapter.ts` |
| `text-attachments/` | `textAttachments` | Stores pasted text as per-session attachment files. | `text-attachments-service.ts` |
| `feature-tasks/` | `featureTasks` | Generate, parse and run AI task plans for a feature. | `feature-tasks-service.ts`, `task-plan-runner.ts`, `task-plan-parser.ts` |
| `planner/` | `planner` | Standalone dated checklist behind the **Task Tracker** view. | `planner-service.ts` |
| `planner-summary/` | `plannerSummary` | AI summary of work over a date range. | `planner-summary-runner.ts` |
| `planner-tracking/` | `planner-tracking` | Bounded background passes that track work per feature (no terminal parsing on the API loop). | `work-tracker.ts`, `tracking-source.ts` |
| `meetings/` | `meetings` | Opt-in Teams meeting involvement for the Task Tracker: reads calendar, attendance reports, transcripts, AI insights and M365 Copilot (WorkIQ) estimates through Agency MCP servers in bounded background passes, records measured vs estimated evidence, and creates one task per attended meeting. Routes: `GET/PUT /meetings/status`, `POST /meetings/sync`, `GET /meetings?from&to`, `GET /meetings/stats?from&to&granularity`. | `meetings-tracker.ts`, `meeting-graph.ts`, `vtt-talk-stats.ts`, `meeting-evidence.ts`, `meeting-stats.ts`, `meetings-query.ts` (Agency IO: `mcp/mcp-tool-session-adapter.ts`) |
| `skills/` | `skills` | Skill tagging and instruction composition for sessions. | `skills-service.ts`, `skill-prompt-composer.ts` |
| `context-store/` | `context` | User-authored Shared Context (workspace/repository/feature layers), AI merges with conflict detection, live push. | `context-service.ts`, `context-compose.ts`, `context-merge-runner.ts` |
| `automation/` | `automation` | Monitors and tracked subagents: scheduling, condition evaluation, shell/HTTP/AI/CI checks, actions, MCP bridge (see [Automation runs](#automation-run-identity-and-uncertain-retries)). | `automation-service.ts`, `automation-scheduler.ts`, `check-runner.ts`, `action-runner.ts`, `subagent-service.ts` |

## Agents and reviews
| Module | Config | Responsibility | Key files |
| --- | --- | --- | --- |
| `agents/` | — | Agent platform: registry, attach/detach with prerequisite and multiplicity gating, usage roll-up. See [agents.md](agents.md). | `agent-contract.ts`, `agent-registry.ts`, `agent-service.ts`, `*-agent.ts` |
| `review-board/` | `reviewBoard` | Review Board engine: context discovery, perspective prompts/parsing, runs, queue, quality evaluation. See [PR reviews](features/pr-reviews.md). | `review-board-service.ts`, `review-run.ts`, `review-board-queue.ts`, `review-context-discovery.ts` |
| `pr-review/` | `prReview` | PR evidence: diff collection, language analyzers, change graph (worker), persisted reviews, PR comments/approval/description. | `pr-review-service.ts`, `pr-diff-collector.ts`, `change-graph-builder.ts` |
| `new-task/` | `newTask` | New Task engine: plan, then a lead + developer/tester team on leased metasessions in an isolated worktree, commit, open a PR. See [New Task](features/new-task.md). | `new-task-service.ts`, `new-task-team.ts`, `new-task-git.ts`, `new-task-pr.ts` |
| `bug-bash/` | `bugBash` | Bug Bash engine: generate scenarios, split round-robin across tester metasessions, compile findings. Read-only. See [Bug Bash](features/bug-bash.md). | `bug-bash-service.ts`, `bug-bash-team.ts`, `bug-bash-scenarios.ts` |
| `refine-chat/` | — | Shared conversational refinement of a generated artifact (Bug Bash scenarios, New Task plan). | `refine-chat.ts` |
| `evals/` | — | AI eval harness. See [evals.md](evals.md). | `eval-runner.ts`, `feature-adapters.ts` |

## Execution
| Module | Config | Responsibility | Key files |
| --- | --- | --- | --- |
| `provider/` | `copilot`, `agency`, `claude`, `providerSelection` | `IAIProvider` contract, registry/resolver, active-provider execution admission, Copilot/Agency/Claude adapters, CLI stores, process kernel. See [adding-a-provider.md](adding-a-provider.md). | `provider-contract.ts`, `active-provider.ts`, `process-kernel/`, `*-adapter/`, `cli-store/` |
| `provider-features/` | `providerFeatures` | Feature catalogue resolved per provider (`available`, `setup-required`, `integration-required`, …). | `provider-features.ts` |
| `copilot-bootstrap/`, `agency-bootstrap/` | `copilotBootstrap`, `agencyBootstrap` | Detect/install the CLI; Agency visibility is gated by the Microsoft network probe. | `copilot-bootstrapper.ts`, `agency-bootstrapper.ts` |
| `copilot-settings/` | — | Pure merge helpers for `~/.copilot/settings.json` (keeps the CLI tab bar hidden). | `copilot-settings.ts` |
| `terminal/` | `terminal` | PTY + WebSocket transport for interactive sessions, readiness, bootstrap delivery, auto-retry, launch self-heal, permissions. | `terminal-manager.ts`, `terminal-session.ts`, `node-pty-spawner.ts`, `executable-resolver.ts` |
| `meta/` | `meta`, `metaOperations` | Headless AI **metasessions**: owned → recording → pooled → warm ACP pool / cold runner, recovery, model catalog. See [metasessions.md](metasessions.md). | `meta-runner.ts`, `recording-meta-runner.ts`, `pooled-meta-runner.ts`, `meta-recovery.ts`, `acp/` |
| `mcp/` | `mcp` | MCP category/source management, configuration writes, tool inspection (through `mcp-inspection-gate.ts`), Studio MCP proxy, connection healing. | `mcp-service.ts`, `mcp-category-service.ts`, `mcp-inspection-gate.ts`, `mcp-tool-inspector-adapter.ts` |
| `self-recovery/` | `selfRecovery` | Escalation after in-session retries fail. See [self-healing.md](self-healing.md). | `self-recovery-coordinator.ts`, `recoverable-error.ts` |
| `self-heal/` | `selfHeal` | Verify → heal → re-verify catalog (GitHub CLI, AI model). See [self-healing.md](self-healing.md). | `self-heal-service.ts`, `gh-install.ts` |
| `prompt-improver/` | `promptImprover` | Tool-free rewrite of a draft console prompt. | `prompt-improver.ts` |
| `tools/` | — | Command catalog metadata and bounded command execution. | `command-catalog.ts`, `bounded-execution.ts` |

## Telemetry and cost
| Module | Config | Responsibility | Key files |
| --- | --- | --- | --- |
| `usage/` | `usage` | Durable provider usage capture: per-provider routers/readers, tailer, recorder; emits `usage.recorded`. | `cli-usage-tailer.ts`, `provider-usage-router.ts`, `provider-usage-reader.ts`, `usage-recorder.ts` |
| `credit/` | `credit` | Converts usage to credits (AIC) via strategies and rate tables. | `credit-calculator.ts`, `credit-strategies.ts` |
| `aggregation/` | `aggregation` | Feature/workspace rollups with a revision-keyed cache. | `feature-analytics.ts`, `cached-aggregate-reader.ts` |
| `usage-detail/` | `usageDetail` | Paged per-turn drill-down. | `usage-detail-service.ts` |
| `usage-rollup/` | — | Day/week/month/year rollups for workspace, IDE or feature scope. | `usage-rollup-service.ts` |
| `usage-summary/` | — | Feature/folder tree totals with explicit `complete`/`partial`/`unavailable` state, computed in a worker from usage pre-aggregated per tree node in SQL. | `usage-summary-service.ts`, `usage-summary-worker-adapter.ts` |
| `usage-retention/` | — | Contracts for the retained-usage ledger that outlives deleted sessions/features. | `usage-retention-contract.ts` |
| `ide-usage/` | `ideUsage` | "IDE AI" usage (internal metasessions) kept separate from development work. | `ide-usage-service.ts` |
| `plan-usage/` | `planUsage` | Account AIC budget captured from the CLI `/usage` panel in a throwaway PTY; reads never wait for a capture. | `plan-usage-service.ts`, `pty-plan-usage-probe.ts` |
| `mcp-usage/`, `skill-usage/` | `mcpUsage`, `skillUsage` | Observed MCP calls and skill invocations (metadata only). Log capture resumes from durable per-source checkpoints (`usage.mcp_log_checkpoints`), polls only live sessions each tick and `stat`-sweeps completed logs every `completedSweepIntervalMs` (see [development.md](development.md#runtime-rules-for-backend-changes)). | `mcp-log-capture.ts`, `skill-usage.ts` |

## Knowledge
| Module | Config | Responsibility | Key files |
| --- | --- | --- | --- |
| `summarizer/` | `summarizer` | Feature transcript collection and summaries. | `summary-runner.ts`, `transcript-collector.ts` |
| `session-summary/` | — | Per-session summaries, auto-triggered on session end. | `session-summary-runner.ts`, `session-summary-auto.ts` |
| `repository-context/` | `repositoryContext` | Repository understanding lifecycle (see [Repository context](#repository-context-lifecycle)). | `repository-context-coordinator.ts`, `evidence-builder.ts`, `repository-context-generator.ts` |
| `repo-insights/` | `repoInsights` | Repository insight sections with a durable last-snapshot store. | `repo-insights-service.ts` |
| `repo/` | — | Repositories, GitHub/Azure DevOps listers (repos, PRs, issues, work items), PR import, PR comments/approval/description adapters, background clones. | `repo-service.ts`, `clone-jobs.ts`, `pr-feature-service.ts` |
| `session-import/`, `copilot-history/` | `sessionImport`, `copilotHistory` | Import provider-native past sessions; provider-keyed history readers. | `session-import-service.ts`, `provider-history-reader.ts` |

## Platform
| Module | Config | Responsibility | Key files |
| --- | --- | --- | --- |
| `kernel/` | `processAdmission`, `backgroundWork`, `loopWatchdog` | Event bus, clock, ids, logger, typed errors, process/worker admission, background workers, shared lane, TTL memo, stall detector, off-thread event-loop watchdog (`loop-watchdog.ts`; see [development.md](development.md)). | `event-bus.ts`, `process-admission.ts`, `background-work-runner.ts`, `worker-admission.ts`, `shared-lane.ts`, `cached-exists.ts` |
| `config/` | — | Schema registry, loader, validator, persisted overrides, redaction, secrets, settings assistant/search. | `config-schema-registry.ts`, `config-loader.ts`, `config-override-service.ts` |
| `persistence/` | `persistence` | SQLite connection/schema/migrations and every repo (see [Persistence layout](#persistence-layout-multiple-databases)). | `db/connection.ts`, `db/schema.ts`, `*-repo.ts`, `usage-revision.ts` |
| `api/` | `api`, `sse` | Express adapter, route table, controllers, request validation, bounded SSE. | `routes.ts`, `express-adapter.ts`, `bounded-sse.ts`, `usage-stream.ts` |
| `workspace/` | — | Workspace admin/paths. Feature deletion quiesces the subtree in one bounded wait, deletes rows in one transaction and tears worktrees down in the background. | `workspace-admin-service.ts` |
| `lifecycle/` | `lifecycle` | Application work ownership, quiescence, shutdown coordination, stopped-session usage recovery. | `shutdown-coordinator.ts`, `stopped-capture-recovery.ts` |
| `client-operations/` | `clientOperations` | Durable idempotency keys for feature/session/agent creates. | `client-operations-service.ts` |
| `background-jobs/` | `backgroundJobs` | Owns periodic jobs without overlap; exponential backoff for repeated identical failures (capped by `maxBackoffMs`, 6 h; reset on success or config/provider change) exposed as `failures`/`retryAt`; resource optimizer (idle release, low-memory shedding). | `background-jobs-service.ts`, `resource-optimizer.ts` |
| `active-sessions/` | `activeSessions` | Snapshot of running sessions and metasessions. | `active-sessions-service.ts` |
| `resources/`, `resource-pressure/` | `resources`, `resourcePressure` | App process/storage measurements, safe cleanup; host CPU/memory pressure sampling. | `resources-service.ts`, `resource-pressure.ts` |
| `health/` | `health` | Bounded system health report. | `health-report-service.ts` |
| `logging/` | `logging` | File logging with a worker writer (see [Bounded file logging](#bounded-file-logging)). | `log-file-sink.ts`, `queued-file-logging.ts` |
| `ide-control/` | `ideControl` | `ide_*` MCP capabilities and the IDE command bus. See [console control](features/console-control.md). | `ide-control-service.ts`, `ide-capabilities.ts` |
| `github-auth/`, `azure-auth/`, `auth-warmer/` | `githubCli`, —, `authWarmer` | `gh` sign-in/device auth and credential env; Azure DevOps sign-in via GCM; periodic silent credential refresh. | `github-auth-service.ts`, `azure-devops-auth.ts`, `credential-warmer.ts` |
| `git/`, `desktop-runtime/` | `git`, `desktopRuntime` | Config only: Git executable (`CW_GIT_BIN` wins); desktop Node override (`CW_NODE_BIN` wins). | `config.ts` |
| `integration/` | — | Cross-module integration tests only. | `*.integration.test.ts` |

## Runtime invariants

Rules every change must preserve. Each one exists because breaking it froze or
starved the app.

### Process governance

- **One admission for all headless CLIs.** `main.ts` creates a single
  `ProcessAdmission` (`kernel/process-admission.ts`) and injects it into every
  warm pool, the headless session launcher and both MCP inspection gates
  (`mcp/mcp-inspection-gate.ts`). Never spawn a headless CLI or MCP inspection
  outside it. See [Shared headless process admission](#shared-headless-process-admission).
- **Headless CLIs run below normal priority.** Warm ACP hosts and cold runs call
  `lowerProcessPriority` (`provider/process-kernel/process-priority.ts`); their
  Windows descendants inherit it. Interactive terminals keep normal priority.
- **Kill process trees before parents.** Use `killProcessTree`
  (`provider/process-kernel/process-tree-kill.ts`). Cold runs pass
  `treeBeforeParent = true`: killing the parent first orphans its descendants
  because `taskkill /T` can no longer find them.
- **No synchronous `child_process` on the API thread.** No `execSync`,
  `execFileSync` or `spawnSync` in production code; use async spawns.
- **CLI discovery is stale-while-revalidate and prewarmed.** Resolve executables
  through `resolveCliExecutable`/`cliExists` in `main.ts`, backed by
  `kernel/cached-exists.ts` (15 s TTL; expired entries are served while an async
  re-check runs; cleared after installs). `prewarmCliDiscovery` probes every
  PATH × PATHEXT candidate (`executableCandidates`) with `fs/promises` at
  startup (bounded to 3 s), after every PATH change, after installs, and before
  `GET /providers`, `GET /providers/bootstrap` and `GET /agency/status` respond
  (`discoveryReady`), so those synchronous reads and the ConPTY spawn
  (`createNodePtySpawner({ fileExists: cliExists })`) hit the cache. Never add
  a synchronous PATH scan to a request path.
- **CPU-heavy work runs in bounded workers.** Use
  `kernel/background-work-runner.ts` (namespace `backgroundWork`: 1 active
  worker, 16 queued, 60 s deadline, 256 MB heap per worker). Every isolate also
  passes `kernel/worker-admission.ts` (`maxConcurrentWorkers` 3, refused below
  the shared free-memory reserve). See [development.md](development.md#non-blocking-background-work).

### Review Board lens lane

All Review Board runs share one FIFO lane (`kernel/shared-lane.ts`, created
once in `review-board-service.ts`). Concurrent boards queue their perspective
lenses behind earlier boards instead of each claiming the whole warm pool; the
lane width is re-read from the head task before each start.

### Usage accounting

- **Paged detail.** `/features/:featureId/usage/events` and
  `/repos/:repoId/usage/events` run one joined SQL query
  (`persistence/usage-detail-repo.ts`) ordered by (start ms, session id, turn
  index) with keyset paging: `?limit=` (default 1000, clamped to
  `usageDetail.maxPageSize` 5000) and `?cursor=` from the last row. A short page
  is the last.
- **Revision-keyed aggregate cache.** `aggregation/cached-aggregate-reader.ts`
  caches rollups in an LRU (`aggregation.cacheMaxEntries`, default 200) keyed by
  a usage revision. `persistence/usage-revision.ts` installs TEMP triggers that
  bump it on any write to `usage_events`, `meta_usage_records`,
  `retained_usage`, and on session insert/delete/scope change. Reads inside an
  open transaction bypass the cache; MCP rollups are never cached. New usage
  tables that feed rollups must be added to its tracked tables.
- **Atomic re-attribution.** Usage tables denormalize `feature_id`. Session
  and folder moves (`feature-tree/`) call `UsageAttributionRepo.reassignSessionFeature`
  (`persistence/usage-attribution-repo.ts`) in the same unit of work as the
  placement change, covering usage events, meta usage/operations, retained
  usage, MCP and skill usage. Usage writes resolve the session's *current*
  feature, so a still-running tailer never credits the old one.
- **Unavailable is not zero.** Missing native charges stay `null`/partial; never
  substitute tokens or USD for AIC.

## Shared headless process admission

`processAdmission` defaults: `maxProcesses` 16, `maxWarmProcesses` 12 (must be
below `maxProcesses`, so at least one slot stays free for cold work),
`maxQueued` 32. Queued cold launches take priority when capacity frees.
`ideQueueReserve` (default **8**) wait slots can only be taken by IDE-lane warm
waiters and cold launches, so an agent burst can never make IDE work fail with
`queue-full`; agent waiters always keep at least one slot. Interactive PTYs and
provider-created descendants are not counted.

`minFreeMemoryMb` (default **768**) is one app-wide reserve of free system
memory, measured at every start, for warm hosts, cold launches, MCP inspections
and worker isolates. While free memory is below it:

- warm pools do not grow or replace sessions;
- cold launches (including Review Board lenses) wait, then fail with a
  `low-memory` `ProcessAdmissionError` after `memoryWaitMs` (default **60 s**);
- every 2 s `resourceOptimizer.shed()` retires one warm metasession (idle first,
  busy only after its turn, never below one) and logs
  `Low memory: releasing a warm metasession…`;
- fan-outs sized from live warm sessions (Review Board, repository insights)
  narrow automatically.

`processAdmission.recheckMemory()` runs on the same 2 s tick and admits waiting
launches once memory recovers; the pre-shedding pool size is restored in
proportion to demand on later AI requests unless the user resized it (see
[metasessions](metasessions.md#warm-pools)).

Reservations last until native exit is confirmed or the spawn provably failed;
quarantined or unconfirmed-kill clients keep their reservation. Shutdown closes
admission before cancelling producers. Saved limits are restart-gated.
`GET /meta/pools` reports current counts and limits.

MCP inspections (`mcp.inspectionCacheTtlMs`, default 30 s) share one process
for identical concurrent specs and cache successful results per spec hash;
configuration changes clear the cache.

## Persistence layout (multiple databases)

`db/schema.ts` `DATABASE_GROUPS` is authoritative. `db/connection.ts` opens the
primary file and `ATTACH`es the rest (in-memory when the primary is `:memory:`).

| File | Schema | Tables |
| --- | --- | --- |
| `workspace.db` | `main` | `features`, `sessions`, `session_prompts`, `feature_groups`, `repositories`, `repository_contexts`, `repo_insights`, `skills`, `skill_attachments`, `context_documents`, `config_overrides`, `agent_attachments`, `client_operations`, `agent_backfill_state`, `new_task_runs`, `bug_bash_runs` |
| `usage.db` | `usage` | `usage_events`, `meta_usage_records`, `meta_operations`, `meta_operation_sessions`, `retained_usage`, `usage_capture_state`, `usage_capture_rows`, `prompt_context_events`, `mcp_observed_calls`, `mcp_server_usage`, `mcp_auth_observations`, `skill_usage`, `meta_capacity_history`, `resource_history` |
| `content.db` | `content` | `transcripts`, `summaries`, `session_summaries`, `session_files`, `pr_reviews` |
| `tasks.db` | `tasks` | `feature_tasks`, `planner_tasks`, `planner_tracked_work`, `planner_tracking_settings`, `planner_tracking_cursors`, `meeting_records`, `meeting_settings`, `meeting_workiq_days` |
| `automations.db` | `automations` | `automations`, `automation_runs`, `subagents` |

- Table names are globally unique; repos issue unqualified SQL and cross-file
  joins work through the one connection.
- Keep FK-linked tables (`repositories` → `repository_contexts`) in one file;
  SQLite cannot enforce foreign keys across attached databases.
- An older single-file `workspace.db` is split into the sibling files on first
  open.
- Every file uses WAL with `synchronous = NORMAL`; every connection (including
  read-only workers) sets `busy_timeout` 3 s (`BUSY_TIMEOUT_MS`). Without WAL and
  a timeout, overlapping reads and writes fail with "database is locked".
- Cross-file transactions are atomic per file only.
- Saving a just-started console retries with backoff
  (`session/resilient-session-save.ts`) and never overwrites newer state.

### Migration recovery

Managed migrations use explicit column mappings and record stages in
`schema_migrations`/`schema_migration_stages`. File-backed migrations take a
quiesced `VACUUM INTO` backup, copy, verify row counts and contents, and only
then retire legacy tables; conflicting rows fail visibly. After an interrupted
migration the replacement is verified against the recorded backup; missing or
damaged recovery data leaves a failed journal and an actionable error.
`restoreMigrationBackup()` requires all live connections closed and removes
stale `-wal`/`-shm` files.

## Metasession recovery

The warm pool (`meta/acp/acp-pool.ts`) is healed by `meta/meta-recovery.ts`:

- **Classification** (`meta/meta-failure.ts`): `auth`, `access`, `quota`,
  `model`, `network`, `timeout`, `process`, `unknown`, with a one-line summary
  stripped of CLI noise.
- **No churn:** replacements after failed turns back off 5 s → 5 min until a
  turn succeeds. Sessions carry a pool generation; late failures from replaced
  generations are ignored. A session is replaced only when its process broke or
  after two consecutive failed turns. Boots run up to three at a time
  (`maxConcurrentBoots`) with exponential retry capped at 1 min.
- **Credential recovery** (single-flight on `auth`/`access`): hold new work,
  refresh the `gh` token, then probe each source on a fresh generation:
  `ide-token` (IDE's `gh` token) or `provider-default` (removes IDE-injected
  `GH_TOKEN`/`GITHUB_TOKEN` from the metasession env only; see
  `github-auth/github-credential-env.ts`). The working source is remembered per
  provider in `meta.recovery.rememberedSources`; a user-pinned source is never
  overridden. Providers apply it through the `metaEnv` hook.
- **States:** `healthy`, `recovering`, `needs-action` (actions
  `sign-in-github`, `open-cli-login`, `retry`), `degraded`. `needs-action`
  retries every `meta.recovery.retryNeedsActionMs` (10 min) and on `gh` token
  change.
- **Strict-warm work** (Review Board) waits up to `waitForRecoveryMs` (180 s),
  then fails with non-retryable `MetaSessionsUnavailableError`. Other work runs
  cold while the pool recovers.
- **Model fallback:** if the CLI rejects `auto` because of externally applied
  reasoning effort, sessions restart with `--reasoning-effort none`, then
  without a model (`meta/acp/auto-effort-fallback.ts`). A turn requesting a
  model the session lacks runs on the session's model and records it.
- **API** (`api/meta-pools-controller.ts`): `GET /meta/pools` (with `health`),
  `POST /meta/pools/recover`, `/restart`, `/resize`,
  `/sessions/:id/recycle`, `/sessions/:id/stop`, `/sessions/:id/prompt` (console turn on that idle session; 409 when busy), `PUT /meta/pools/credential-source`,
  `GET /meta/pools/usage?hours=`.

**Warm execution failure policy:** cold fallback after a warm attempt requires
proof the prompt was not dispatched. Unknown failures and post-dispatch
timeouts never re-execute; uncertain clients are quarantined and disposed.

### Saved AI operations

`meta/recording-meta-runner.ts` assigns an operation ID before dispatch and
persists lifecycle and results in `usage.meta_operations`. Restart marks
unfinished operations interrupted without re-running them. A cold attempt that
never dispatched records a settled `not-started` attempt; it does not release an
earlier quarantined warm attempt. `GET /meta/operations` (filters `featureId`,
`sessionId`, `automationId`, `after`, `limit`) and
`GET /meta/operations/:operationId`. `metaOperations` defaults: page 25, max
100, recovery page 100. Session filters use the `meta_operation_sessions` index
with keyset paging, written in the same transaction as the operation.
Each operation records at most 16 app-owned attempts with admission,
preparation, dispatch and settlement boundaries — app-observed intervals, not
provider-internal latency. Recovery marks unfinished operations `interrupted`
with outcome `unknown` (`meta/meta-operation-recovery.ts`).

## Monitoring reads and history

- Usage-window APIs (usage-rollup, meta-operations, skill-usage and
  prompt-usage controllers) take UTC `from`/`to` with an exclusive `to` and a
  window of at most 366 days.
- Observed MCP calls (`api/mcp-usage-controller.ts`) require an exact
  provider/server/scope and a window of at most 31 days, and return at most
  500 calls plus a `limited` flag.
- Histories reuse the existing samplers, so opening a chart adds no timer or OS
  probe: `resources.historyMaxPoints` 600, `historyMaxAgeMs` 1 h,
  `storageHistoryMaxScans` 90 (completed explicit scans only);
  `meta.monitoringHistoryPoints` 600, `monitoringHistoryMs` 1 h.
- Bug Bash history keeps `bugBash.historyLimit` (10) runs and
  `historyScenarioLimit` (200) scenario metadata snapshots.

## Repository context lifecycle

- States `pending`, `generating`, `ready`, `stale`, `failed` persist in
  `repository_contexts` with source revision, timestamps and retryable failure
  details. Failures keep the last good content.
- `repository-context-coordinator.ts` deduplicates jobs; on startup it creates
  missing records, resumes interrupted ones and marks changed `HEAD`s stale.
- Steps (`repository-context-steps.ts`): `collect-evidence` → `analyze` →
  `persist`, each persisted in `repository_contexts.steps` and streamed;
  `failure_step` records where it stopped.
- Evidence is tracked files only, bounded by bytes, characters, tree length and
  file count; large repositories are chunked by top-level path (`maxChunks`,
  `maxChunkChars`) then synthesized. Prompts treat repository content as
  untrusted.
- Analysis runs as an internal metasession in the checkout: hidden from session
  lists, credited under IDE AI.
- Session creation never waits for repository context.

**Background clones** (`repo/clone-jobs.ts`): `POST /repos/clone-jobs` returns
`202` with a job; `GET /repos/clone-jobs[/:id]`. Up-front problems (empty or
existing target, concurrent clone into it) are rejected synchronously. Jobs are
in memory (last 20 finished retained). `POST /repos` with `mode: 'clone'` clones
synchronously.

## Session bootstrap

`session-bootstrap/session-bootstrap.ts` runs immediately before launch:
monitoring guidance, ready repository summary, layered Shared Context, feature
details, bounded prior-session summaries and effective skills. One-shot
launchers prepend it to the user request; interactive delivery uses the
provider's `interactiveBootstrap` capability. PR worktrees reuse the base
repository's summary. Shared Context merges compare the source snapshot and
report a conflict instead of overwriting a concurrent edit.

## Terminal transport and recovery

- WebSocket protocol v2: PTY generation, ordered input sequence, readiness and
  acknowledgements. An acknowledgement means the PTY accepted the write, not
  that a command completed. Browser and backend must be upgraded together.
- Startup input is bounded and queued until ready; bootstrap precedes queued
  input. Reconnects never replay uncertain input.
- Automatic replay requires an exact provider-confirmed replay-safe request;
  current providers supply none, so errors show manual retry guidance.
  `selfRecovery.enabled` does not bypass this.
- Transcripts use a per-session streaming ANSI filter; live output stays raw.
  Scrollback limits count UTF-8 bytes; truncated replay starts at a
  parser-confirmed text boundary.
- The UI opens `/stream?output=0`: terminal output comes only over the
  WebSocket; lifecycle, file, notice and usage events come over SSE.

## Automation run identity and uncertain retries

Scheduled checks and **Run now** share scheduler admission. Run phases are
`queued`, `checking`, `acting`, `finished`, `cancelled`, `interrupted`,
`uncertain`, separate from the `ok`/`failed`/`skipped` outcome. A process exit
or cancellation does not prove a dispatched action had no effect. An
automation's `uncertainty` exposes `summary` and `unresolvedRunIds`; an
unresolved run without a known identity blocks automatic replay.

`POST /automations/:id/run` accepts an optional
`{ "uncertaintyAcknowledgement": { "snapshotRunIds": [...], "targetRunIds": [...] } }`:
the full unresolved snapshot shown to the user and the runs they deliberately
authorize retrying. Never fabricate it from an ordinary click; stale
acknowledgements do not cover newly discovered uncertainty. An acknowledged
retry that conflicts with an owned run returns `409`.

## Bounded live streams

The `sse` namespace bounds the workspace, installation and self-heal SSE
endpoints together: 32 connections, 1 MiB per frame, 2 MiB buffered per
connection, 16 MiB total, 30 s blocked-write timeout. Overflow or a stalled
client is logged and disconnected (never silently dropping events); the
connection limit returns `503`. The UI bounds each live cache and shows
**Usage pending** rather than a lower total for incomplete live usage.

## Ongoing usage recovery

`lifecycle/stopped-capture-recovery.ts` revisits unfinished captures of ended
sessions in keyset pages on one timer (`lifecycle.stoppedCaptureRecoveryPageSize`
8, every `stoppedCaptureRecoveryIntervalMs` 1,500 ms). Tailers finalize
boundedly and stop after each visit; failures do not block later entries.
Source EOF alone does not prove usage is final.

## Bounded file logging

`logging` defaults: 10 MiB per file, 14 retained files, 64 KiB per record,
daily + size rollover, async worker writer (queue and writer limits in
[development.md](development.md#non-blocking-file-logging)). Changes apply on
restart. Retention touches only regular files with the configured prefix and
naming. `Error` values are logged with name, message, stack, `kind`/`code` and
`cause` chain; other values are bounded by bytes, depth and node count.

Logged (JSON lines in `app-YYYY-MM-DD.log`):

- **API requests** (`api/express-adapter.ts`): request id (`x-request-id`),
  route, status, duration; failures at error, rejections at warn with kind and
  cause, changes and slow reads (≥ 3 s, `SLOW_REQUEST_MS`) at info, routine
  reads at debug.
- **AI operations** (`meta/logging-meta-runner.ts`): started/finished/failed/
  cancelled with id, label, purpose, provider, model, duration, usage and error
  details. Prompt text is never logged.
- **Sessions**, warm-pool boot failures/replacements, metasession recovery
  incidents, IDE commands, and UI errors from `POST /client-logs` (repeats
  skipped for 30 s, at most 120 per minute).

## Desktop clipboard attachments

`desktop/owned-attachments.cjs` stores pasted images under the app profile:
8 MiB per file, 64 MiB and 64 files total, at most 16,777,216 pixels and 8192 px
per side. Automatic cleanup is not available (provider history may still
reference files); Settings ▸ Diagnostics ▸ Retained clipboard images offers
confirmed manual removal.
