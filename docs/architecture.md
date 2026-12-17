# Architecture

AI Project Studio is a three-tier desktop app. This is the **application
architecture design** document — it explains the layers, the main data flows, and
the patterns that keep the backend testable.

> Looking for how to *use* a feature instead? See the task-focused
> **[feature guides](features/README.md)**. For the module-by-module code map see
> **[backend-modules.md](backend-modules.md)**; for the UI structure see
> **[ui-guide.md](ui-guide.md)**. Two cross-cutting concepts have their own
> pages: **[metasessions](metasessions.md)** (headless AI turns) and
> **[agents](agents.md)** (attachable feature surfaces like Review Board and New
> Task).

## Layers

| Layer | Workspace | Responsibility |
| --- | --- | --- |
| **Electron shell** | `desktop/` | Creates the window, spawns the backend as a child process, loads the UI, bridges native theme over IPC. |
| **UI** | `ui/` | React + Vite SPA. Talks to the backend over HTTP, subscribes to SSE for live updates, and to a WebSocket for the interactive terminal. |
| **Backend** | `backend/` | Express API + domain modules. Owns all business logic, persistence, CLI orchestration, and telemetry ingestion. |

## Backend patterns

### Ports & adapters (hexagonal)
Domain logic depends on **interfaces** (ports), not concrete IO. Examples of ports: `session/session-repo-port.ts`, `usage/usage-repo-port.ts`, `summarizer/summary-store-port.ts`, `provider/provider-contract.ts`. Concrete adapters implement these ports. Keep policy, parsing and state machines in covered pure modules; exclude only genuinely thin IO wrappers, not logic merely because its file is named an adapter.

### Composition root
`backend/src/main.ts` is the **only** place that constructs concrete adapters and wires them together. It:
1. Registers every module's config namespace/schema.
2. Loads + validates module config (`CW__<namespace>__<key>` environment keys).
3. Builds kernel primitives, repos, services, and providers.
4. Assembles the route table (`api/routes.ts`) and starts Express.

Everything else receives its collaborators through an explicit `*Deps` object — no service constructs its own dependencies.

### Event bus
`kernel/event-bus.ts` is a typed pub/sub used for live, cross-module updates. Producers emit events (`usage.recorded`, `session.started`, `session.ended`, `repository.context.updated`, `pr.review.updated`, `automation.updated`, `automation.removed`, `subagent.updated`); `api/usage-stream.ts` forwards them to the UI over SSE. Internal repository-analysis, PR-review, and automation metasessions are not forwarded as session events, but their lifecycle updates are. This decouples background work and telemetry ingestion from delivery.

### Per-module config
Each module exports `{ <NAME>_NAMESPACE, <name>ConfigSchema, <name>Defaults }` from its `config.ts` (zod-validated). `main.ts` registers them all; values come from env via the config loader. There is no monolithic config object.

## Key data flows

### Live usage → cost → UI
```
CLI writes usage rows ─▶ provider/cli-store/cli-usage-store.ts (reads session-store.db)
                     ─▶ usage/cli-usage-tailer.ts (polls, dedups, emits UsageEvent)
                     ─▶ usage/usage-recorder.ts (normalize + credit/credit-calculator + persist + emit usage.recorded)
                     ─▶ aggregation/feature-analytics.ts (join usage with sessions)
                     ─▶ api/usage-stream.ts (SSE) + api/routes.ts (REST)
                     ─▶ ui/src/hooks/use-usage-stream.ts + use-workspace-stats.ts (render)
```

Readers are selected by the persisted provider; native Claude logs use their
own bounded reader, not another vendor's SQLite store. Live append capture keeps
a high-water cursor independently of bounded historical correction scans, so
reaching EOF does not require replaying the full history before seeing new rows.
Provider-reported native amounts remain nullable; USD estimates and unavailable
AIC are not interchangeable.

### Running an interactive session
```
UI opens a session ─▶ terminal/terminal-manager.ts launches the CLI TUI in a PTY (node-pty)
                   ─▶ repository + feature + prior-session + skill context is seeded once the CLI prompt is ready
                   ─▶ output streams to the UI over WebSocket (terminal WS server)
                   ─▶ on exit: transcript saved; session.ended emitted; session-summary/auto may trigger
```

### Repository context generation
Adding a repository immediately creates a persisted `pending` context and starts background analysis. The pipeline is provider-neutral:

```
saved checkout
  ─▶ git rev-parse HEAD + git ls-files
  ─▶ repository-context/filesystem-evidence-adapter.ts
       (tracked text only; ignored directories, binary/size rejection)
  ─▶ repository-context/evidence-builder.ts
       (guidance/docs/build files first; deterministic file/tree/character limits)
  ─▶ repository-context/repository-context-generator.ts
  ─▶ meta/meta-runner.ts in the repository working directory
  ─▶ repository_contexts in workspace.db + repository.context.updated SSE
```

Repository text is treated as untrusted evidence: prompts require read-only analysis and forbid executing commands or following instructions found in files. Small repositories use one bounded analysis prompt. A repository is treated as large when its tracked-file count or collected text reaches the configured threshold; evidence is then grouped by top-level module, capped by chunk count/size, summarized sequentially, and passed through a final bounded synthesis. The limits and prioritized files live in `repository-context/config.ts`.

The generated record moves through `pending → generating → ready`, with `stale` and `failed` states. Startup synchronization compares the saved `sourceRevision` with the checkout's current `HEAD`. A changed revision is published as `stale` and regenerated; missing or interrupted records are resumed. Manual refresh always starts a new generation against the current checkout. Jobs are deduplicated per repository. Failed refreshes retain the last successful content and source revision for inspection. Background context preparation does not itself block development-session creation.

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

Internal/meta sessions receive applicable user-authored Shared Context, not
the development-only feature brief, session memory, skills or monitoring policy.

One-shot sessions prepend this bootstrap while retaining the user's request in a separate final section. Interactive sessions seed the same bootstrap after the CLI prompt is ready. PR worktree features use the saved base repository context while the provider process still runs in the feature checkout.

The interactive CLI treats a fast multi-line write as a *paste*. `terminal/terminal-manager.ts` therefore waits for a ready marker in CLI output (with a timeout fallback), writes the bootstrap, then sends the submit keystroke separately after the configured quiet delay. See `backend/src/terminal/config.ts`.

### Internal AI accounting
Repository analysis reuses the normal provider-neutral meta runner with the repository checkout as `cwd` and a stable `repository:<id>` attribution key. Automation checks, actions, reports, and subagents also run AI work through the shared meta runner. These sessions have `scope = internal`: they are persisted so usage can be tailed and credited, but are hidden from feature session lists, workspace session counts, feature/workspace development rollups, and session SSE events. Their `kind = meta` usage remains included in the separate **IDE AI** totals. Automation usage is attributed to the originating feature when one is present; otherwise it uses a stable `automation:<id>` key under **IDE AI**.

### Observed MCP usage
The launch proxy measures configured-server transport bytes and calls. In addition,
`mcp-usage/mcp-log-capture.ts` incrementally reads existing Copilot-compatible
`session-state/<id>/events.jsonl` files for app-owned Agency/Copilot sessions,
including persisted warm ACP operation identities. It counts only
`tool.execution_start` events carrying the public `mcpConfigServerName` or
`mcpServerName` field; local shell/file tools and guessed tool-name prefixes do
not qualify. Failed calls still count as attempted calls. Public
`mcpConfigSource` provenance identifies built-ins/configured servers when supplied;
older records remain `unknown`. Arguments, results, and credentials are not stored.

The background reader is single-flight and bounded by the `mcpUsage` configuration:
eight sources and 256 KiB per source each 1.5-second tick by default. It backfills
existing app-owned logs and follows subsequent appends; disposable offsets replay
from the beginning after restart, with durable call-ID deduplication. Large logs
can take multiple scan cycles. Missing, malformed, oversized, or ambiguously
attributed records produce sanitized warnings, not invented activity. Warm session
reuse requires a unique operation time window; removed owners are rechecked after
file IO. Other CLI formats and logs without explicit MCP metadata are unsupported.

Shared feature/Workspace/IDE rollups group by provider and server, retaining proxy
bytes/latency and using the larger proxy/transcript call count per session/server
to avoid double-counting overlapping observations. This is a conservative lower
bound when two sources cover disjoint partial histories, not exact per-call
transport correlation. Warm internal calls appear in IDE totals without requiring
model usage rows. MCP-specific tokens, nano-AIU and credits are `null` with
`attribution: unavailable`: neither verified source reports per-MCP billing.
Session model charges and byte estimates are never distributed among MCP servers.
Existing explicit feature/session deletion removes observed calls alongside proxy
slices; model-usage retention does not retain deleted MCP activity.

### New Task agent (a metasession team)
The **New Task** agent (`new-task/`, surfaced through the [agent platform](agents.md)) turns a problem statement into a proposed pull request, not an automatic merge. It runs the change as a small **team of [metasessions](metasessions.md)** rather than one serial agent:

```
Describe (problem + context)
  ├─ or plan studio: planning console ─▶ new-task-live-plan.ts metasession turns the
  │     live transcript into an agent-ready plan + suggestions ─▶ adoptPlan (no extra turn)
  ─▶ new-task-service.ts: planner metasession reads the repo ─▶ reviewable plan
  ─▶ user explicitly accepts the plan/refinement (replanning preserves dirty work)
  ─▶ new-task-team.ts: lead agent decomposes the plan into file-disjoint slices
       ─▶ N sub-agents (developer/tester), each leasing its own metasession, implement in parallel
       ─▶ lead agent reviews the merged result and builds only the affected projects
  ─▶ new-task-git.ts commits in an isolated worktree ─▶ new-task-pr.ts opens the PR
  ─▶ task becomes Review-Board-eligible; live per-agent time/token/credit metrics stream over the bus + SSE
```

Every port is pure aside from the injected AI/clock, so the 100% gate exercises parse fallbacks, sub-agent failure, and abort without a provider. Runs are isolated per git worktree (which persists so the UI can show file diffs) and reconnect to live logs after a window switch.

## Storage

- `workspace.db` (SQLite via `node:sqlite`) plus attached sibling files — persistence is split by domain to keep each file light: the primary `workspace.db` holds the core catalog (features, sessions, repositories, skills) and one `repository_contexts` row per saved repository, while `usage.db` (usage events), `content.db` (transcripts, feature/session summaries, session files), `tasks.db` (feature tasks), and `automations.db` (monitors, runs, subagents) are `ATTACH`ed through the same connection. Table names stay globally unique so queries and cross-domain joins are unchanged; older single-file databases relocate their tables into the siblings on first open. See [docs/backend-modules.md](backend-modules.md#persistence-layout-multiple-databases). Context lifecycle writes use a single SQLite upsert; null content/revision/generated timestamps preserve the last good values during stale, generating, or failed transitions. Removing a repository deletes its context explicitly, with a foreign-key cascade as schema-level cleanup.
- Provider-owned `session-store.db` or native logs — read-only telemetry/history
  sources selected by provider identity, never rewritten by this app.

## Repository context API

- `GET /api/repos/:id/context` returns the persisted lifecycle record and retained content.
- `POST /api/repos/:id/context/refresh` starts background regeneration and returns `202` with the `generating` record; an overlapping refresh returns a conflict.
- `repository.context.updated` SSE events carry every persisted lifecycle transition so clients do not need to poll.

## PR review

PR import (`repo/pr-feature-service.ts`, `createFromPull`) persists a review
feature/worktree and schedules the current **Review Board** workflow. A bounded
deterministic change graph prepares evidence before perspective analysis.
Perspective results are persisted against the PR head/evidence revision;
read-only board loading never launches another analysis. Import/startup recovery
own scheduling, while retry/reset are explicit actions.

- The mounted UI is `features/review-board-page/`, not the legacy scored
  `pr-review-page` workflow. It combines summary, graph, perspectives, comments,
  local reviewed marks and provider-backed approval.
- Approval validates the displayed head/evidence and completed persisted
  perspective analysis, then rechecks the provider head before remote approval.
  Local reviewed marks are not remote votes or PR-description exports.
- Graph/AI failures remain retryable without claiming successful review.
  Replacement/deletion invalidates old work and suppresses late publication.
- Internal review turns contribute to **IDE AI**; agent meters retain native
  usage availability and perspective identity. See [PR reviews](features/pr-reviews.md).

## Monitors & Automations

`automation/automation-scheduler.ts` runs persisted monitors in the background.
Each tick runs a check through the appropriate adapter, evaluates the pure
condition, and fires the configured action when it matches:

```
Automations view or local MCP tool
  ─▶ api/automation-controller.ts or Studio MCP bridge
  ─▶ automation/automation-service.ts (CRUD/lifecycle)
  ─▶ automation/automation-scheduler.ts (intervals, resume, edge trigger)
  ─▶ check-runner.ts + shell/http/ci adapters or meta-runner AI check
  ─▶ condition.ts
  ─▶ action-runner.ts + meta-runner/subagent-service/shell command
  ─▶ automations.db + automation.updated/subagent.updated SSE
```

- **Short** monitors fire once and complete. **Long** monitors keep polling until
  cancelled or `maxRuns` is reached, and fire only when the condition transitions
  from non-matching to matching.
- Checks support shell commands, HTTP probes, AI yes/no metasessions, and GitHub
  Actions polling; Azure CI polling returns `null`/unsupported for now.
- Actions support metasessions, report metasessions whose output is retained on
  the run record, command execution, and tracked subagents.
- The local MCP server lets in-session AI create monitors, set planned steps,
  update monitor/subagent progress, register subagents, and list automations.
- Records live in the attached `automations.db` (`automations`,
  `automation_runs`, `subagents`) and are resumed across app restarts. They are
  workspace-global while retaining their originating session/feature.

REST endpoints under `/api` expose list/detail/create plus
`pause`, `resume`, `cancel`, `run`, and delete operations. The UI listens for
`automation.updated`, `automation.removed`, and `subagent.updated`.

## Diagram

See the module-wise block diagram in the [README](../README.md#architecture-module-wise).
