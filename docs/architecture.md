# Architecture

AI Project Studio is a three-tier desktop app. This document explains the
layers, the main data flows and the patterns that keep the backend testable.

> How to *use* a feature: [feature guides](features/README.md). Code maps:
> [backend-modules.md](backend-modules.md) and [ui-guide.md](ui-guide.md).
> Cross-cutting concepts: [metasessions](metasessions.md) (headless AI turns)
> and [agents](agents.md) (attachable feature surfaces such as Review Board).

## Layers

| Layer | Workspace | Responsibility |
| --- | --- | --- |
| **Electron shell** | `desktop/` | Creates windows, spawns the backend as a child process, loads the UI, bridges native theme/clipboard/updates over IPC, runs the auto-updater. |
| **UI** | `ui/` | React + Vite SPA. HTTP for requests, one shared SSE stream for live updates, a WebSocket per interactive terminal. |
| **Backend** | `backend/` | Express API + domain modules. Owns business logic, persistence, CLI orchestration and telemetry ingestion. |

## Backend patterns

### Ports & adapters
Domain logic depends on **interfaces** (ports), not concrete IO — e.g.
`session/session-repo-port.ts`, `usage/usage-repo-port.ts`,
`summarizer/summary-store-port.ts`, `provider/provider-contract.ts`. Keep
policy, parsing and state machines in covered pure modules; exclude from
coverage only genuinely thin IO wrappers.

### Composition root
`backend/src/main.ts` is the **only** place that constructs concrete adapters
and wires them together. It:

1. registers every module's config namespace/schema;
2. loads and validates config (`CW__<namespace>__<key>` environment keys plus saved overrides);
3. builds kernel primitives, repos, services and providers;
4. assembles the route table (`api/routes.ts`) and starts Express.

Everything else receives collaborators through an explicit `*Deps` object.

### Event bus
`kernel/event-bus.ts` is a typed pub/sub for live cross-module updates.
Producers emit events such as `usage.recorded`, `meta.usage.updated`,
`session.started`/`updated`/`ended`, `repository.context.updated`,
`pr.review.updated`, `review.board.activity`, `automation.updated`/`removed`
and `subagent.updated`. `api/usage-stream.ts` forwards them to the UI over one
SSE stream. Internal-scope metasessions are not forwarded as session events,
but lifecycle updates of the work they serve are.

### Per-module config
Each module exports `{ <NAME>_NAMESPACE, <name>ConfigSchema, <name>Defaults }`
from its `config.ts` (zod-validated). `main.ts` registers them all; there is no
monolithic config object. Saved overrides are restart-gated unless the owning
module provides a live operation.

### Concurrency and resource governance
The API thread must stay responsive while many CLIs run. The rules (one
`ProcessAdmission` for every headless CLI and MCP inspection, below-normal
priority for headless CLIs, tree-before-parent kills, no sync
`child_process`, bounded workers for CPU work, a shared Review Board lens lane)
are listed in [backend-modules.md › Runtime invariants](backend-modules.md#runtime-invariants).
The UI has a matching connection budget
([ui-guide.md](ui-guide.md#connection-budget-and-live-data-do-not-break)).

## Key data flows

### Live usage → cost → UI
```
CLI writes usage rows ─▶ provider/cli-store/cli-usage-store.ts (reads session-store.db)
                     ─▶ usage/cli-usage-tailer.ts (polls, dedups, emits UsageEvent)
                     ─▶ usage/usage-recorder.ts (credit/credit-calculator + persist + emit usage.recorded)
                     ─▶ aggregation/ (feature-analytics.ts; cached-aggregate-reader.ts keyed by usage revision)
                     ─▶ api/usage-stream.ts (SSE) + REST controllers
                     ─▶ ui/src/hooks/use-usage-stream.ts, use-usage-rollups.ts, use-usage-summary.ts
```

- Readers are selected by the persisted provider; native Claude logs use their
  own bounded reader.
- Live append capture keeps a high-water cursor independent of bounded
  historical correction scans, so new rows appear without replaying history.
- Provider-reported amounts stay nullable; USD estimates and unavailable AIC
  are not interchangeable.
- Rollups are cached by a trigger-maintained usage revision; session/feature
  moves re-attribute usage atomically; detail queries are keyset-paged
  ([usage accounting](backend-modules.md#usage-accounting)).

### Running an interactive session
```
UI opens a session ─▶ terminal/terminal-manager.ts launches the CLI TUI in a PTY (node-pty)
                   ─▶ bootstrap context is seeded once the CLI prompt is ready
                   ─▶ output streams to the UI over the terminal WebSocket
                   ─▶ on exit: transcript saved; session.ended emitted; summaries may trigger
```

### Session readiness and bootstrap
Repository context is optional launch enrichment, not a session-creation gate.
Immediately before each launch, `session-bootstrap/session-bootstrap.ts`
composes fresh, provider-neutral context in this order:

1. the app's monitoring policy;
2. the bounded ready repository summary, when available;
3. user-authored Shared Context (workspace → repository → feature);
4. feature name and description;
5. bounded summaries from the newest completed, visible development sessions;
6. effective feature/session skill instructions.

Internal/meta sessions receive applicable Shared Context only, not the
development feature brief, session memory, skills or monitoring policy.
One-shot sessions prepend the bootstrap and keep the user's request in a
separate final section. PR worktree features use the base repository's context
while the process runs in the feature checkout.

The interactive CLI treats a fast multi-line write as a *paste*, so
`terminal/terminal-manager.ts` waits for a ready marker in CLI output (with a
timeout fallback), writes the bootstrap, then sends the submit keystroke
separately after a quiet delay (`terminal/config.ts`).

### Repository context generation
Adding a repository creates a persisted `pending` context and starts background
analysis:

```
saved checkout
  ─▶ git rev-parse HEAD + git ls-files
  ─▶ repository-context/filesystem-evidence-adapter.ts (tracked text only; binary/size rejection)
  ─▶ repository-context/evidence-builder.ts (guidance/docs/build files first; deterministic limits)
  ─▶ repository-context/repository-context-generator.ts ─▶ metasession in the repository cwd
  ─▶ repository_contexts in workspace.db + repository.context.updated SSE
```

- Repository text is untrusted evidence: prompts require read-only analysis and
  forbid executing commands or following instructions found in files.
- Large repositories (tracked-file count or text above the configured
  threshold) are chunked by top-level module, summarized sequentially, then
  synthesized. Limits live in `repository-context/config.ts`.
- States: `pending → generating → ready`, plus `stale` and `failed`. Startup
  compares the saved `sourceRevision` with `HEAD`; a changed revision becomes
  `stale` and regenerates. Jobs are deduplicated per repository; failed
  refreshes keep the last good content.
- API: `GET /repos/:id/context`; `POST /repos/:id/context/refresh` returns `202`
  with the `generating` record (overlapping refresh → conflict).

### Internal AI accounting
Repository analysis, PR reviews, automation checks/actions/reports and
subagents run on the shared meta runner with `scope = internal`: persisted so
usage can be tailed and credited, but hidden from feature session lists,
session counts, development rollups and session SSE. Their usage is reported
under **IDE AI**. Repository analysis uses a stable `repository:<id>` key;
automation usage is attributed to the originating feature, otherwise to
`automation:<id>`.

### Observed MCP usage
- The launch proxy measures configured-server transport bytes and calls.
- `mcp-usage/mcp-log-capture.ts` incrementally reads Copilot-compatible
  `session-state/<id>/events.jsonl` for app-owned Agency/Copilot sessions
  (including warm ACP operations). It counts only `tool.execution_start` events
  with `mcpConfigServerName`/`mcpServerName`; failed calls still count.
  `mcpConfigSource` identifies built-in vs configured servers when present,
  otherwise `unknown`. Arguments, results and credentials are never stored.
- The reader is single-flight and bounded by `mcpUsage` config (default eight
  sources and 256 KiB per source per 1.5 s tick). Offsets replay from the start
  after restart with durable call-ID deduplication. Malformed or ambiguously
  attributed records produce sanitized warnings, not invented activity.
- Rollups group by provider and server and take the larger proxy/transcript
  call count per session/server (a conservative lower bound). MCP-specific
  tokens/credits are `null` with `attribution: unavailable`; session charges
  are never distributed among MCP servers. Deleting a feature/session removes
  its observed calls.

### Monitoring reads
Insights/monitoring panels read through the owning controllers and domain read
ports wired in `main.ts`; there is no central monitoring service or second
billing store. Route ownership does not replace scope or provider-visibility
validation, and hidden-provider rows are filtered before pagination.

### New Task agent (a metasession team)
The **New Task** agent (`new-task/`, surfaced through the
[agent platform](agents.md)) turns a problem statement into a proposed pull
request, never an automatic merge:

```
Describe (problem + context)
  ├─ or plan studio: new-task-live-plan.ts turns the live planning transcript into a plan ─▶ adoptPlan
  ─▶ new-task-service.ts: planner metasession reads the repo ─▶ reviewable plan
  ─▶ user explicitly accepts the plan/refinement (replanning preserves dirty work)
  ─▶ new-task-team.ts: lead agent splits the plan into file-disjoint slices
       ─▶ developer/tester sub-agents, each on its own metasession, implement in parallel
       ─▶ lead agent reviews the merged result and builds only the affected projects
  ─▶ new-task-git.ts commits in an isolated worktree ─▶ new-task-pr.ts opens the PR
  ─▶ live per-agent time/token/credit metrics stream over the bus + SSE
```

Every port is pure apart from the injected AI/clock, so tests cover parse
fallbacks, sub-agent failure and abort without a provider. Each run has its own
persistent git worktree (for file diffs) and reconnects to live logs after a
window switch.

## PR review

PR import (`repo/pr-feature-service.ts`, `createFromPull`) persists a review
feature/worktree and schedules the **Review Board** workflow. A bounded
deterministic change graph prepares evidence before perspective analysis.
Perspective results are persisted against the PR head/evidence revision;
loading a board never launches analysis. Import and startup recovery own
scheduling; retry/reset are explicit actions.

- The UI is `ui/src/features/review-board-page/`: summary, graph, perspectives,
  comments, local reviewed marks and provider-backed approval.
- Approval validates the displayed head/evidence and completed persisted
  perspective analysis, then rechecks the provider head before remote approval.
  Local reviewed marks are not remote votes.
- Graph/AI failures stay retryable and never claim a successful review.
  Replacement/deletion invalidates old work and suppresses late publication.
- Concurrent boards share one lens lane and yield warm capacity to other work
  ([metasessions › Review Board fan-out](metasessions.md#review-board-fan-out)).
- Details: [PR reviews](features/pr-reviews.md).

## Monitors & Automations

`automation/automation-scheduler.ts` runs persisted monitors in the background.
Each tick runs a check, evaluates the pure condition and fires the configured
action on a match:

```
Session AI (Studio MCP bridge) or api/automation-controller.ts
  ─▶ automation/automation-service.ts (CRUD/lifecycle)
  ─▶ automation/automation-scheduler.ts (intervals, resume, edge trigger)
  ─▶ check-runner.ts (shell / HTTP / CI adapters, or AI yes/no metasession)
  ─▶ condition.ts
  ─▶ action-runner.ts (metasession, report, command, tracked subagent)
  ─▶ automations.db + automation.updated / subagent.updated SSE
```

- **Short** monitors fire once and complete. **Long** monitors poll until
  cancelled or `maxRuns`, firing only on a non-matching → matching transition.
- CI checks support GitHub Actions; Azure DevOps pipelines are not supported.
- The Studio MCP server lets in-session AI create monitors, set planned steps,
  update progress, register subagents and list automations.
- Records live in `automations.db` (`automations`, `automation_runs`,
  `subagents`), are workspace-global, keep their originating session/feature,
  and resume across restarts.
- REST under `/api`: list/detail/create plus `pause`, `resume`, `cancel`, `run`
  and delete.

## Storage

- **SQLite via `node:sqlite`.** `workspace.db` holds the core catalog (features,
  sessions, repositories, skills, repository contexts). `usage.db`, `content.db`
  (transcripts, summaries, session files), `tasks.db` and `automations.db` are
  `ATTACH`ed to the same connection (`persistence/db/schema.ts`
  `DATABASE_GROUPS`). Table names are globally unique so cross-database joins
  work. See [persistence layout](backend-modules.md#persistence-layout-multiple-databases).
- Context lifecycle writes are single upserts; null content/revision values
  preserve the last good values during stale/generating/failed transitions.
- Provider-owned `session-store.db` and native logs are read-only telemetry and
  history sources, never written by this app.

## Diagram

See the module-wise diagram in the [README](../README.md#architecture-module-wise).
