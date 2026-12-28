# UI guide

The UI is a React 18 + Vite SPA in `ui/`. It talks to the backend over HTTP
(REST, some NDJSON streams), one shared Server-Sent Events stream (live
updates), and a per-terminal WebSocket (interactive CLI). In the desktop app it
runs inside the Electron shell (`desktop/`).

This is the **technical** reference: what is mounted where, and the rules that
keep the UI responsive. User-facing how-tos live in the
[feature guides](features/README.md); architecture is in
[architecture.md](architecture.md).

## Source layout (`ui/src`)

| Folder | Contents |
| --- | --- |
| `App.tsx` | App shell: activity dock, top-level views, notices, status bar. |
| `app/` | `api-context.ts` (shared `ApiClient`), `lazy-view.ts` (preloadable views), `page-cache.tsx` (`PageCacheProvider`, `PageVisibility`, `usePageSnapshot`), `desktop-lifecycle.tsx`, `automation-readiness.tsx`. |
| `agent-host/` | Agent UI contract (`agent-ui-contract.ts`), registry (`agent-registry.ts`), `agent-icon.tsx`. |
| `agents/<id>/` | One `<id>-module.tsx` per attachable agent (`review-board`, `new-task`, `bug-bash`). |
| `features/` | Feature areas (table below). |
| `components/` | Shared primitives: `ui.tsx`, `icons.tsx`, `terminal-view.tsx`, `toaster.tsx`, `tooltip.tsx`, `loading.tsx`, `view-skeleton.tsx`, `error-boundary.tsx`, `command-palette.tsx`, `rich-select.tsx`, `pane-resizer.tsx`, … |
| `hooks/` | Data and live hooks: `use-async.ts`, `use-usage-stream.ts`, `use-provider-bootstrap.ts`, `use-agent-usage.ts`, `use-ide-usage.ts`, `use-metasession-health.ts`, `use-persistent-state.ts`, … |
| `lib/` | API client (`api.ts`), request lanes, live stream/store, formatting, terminal helpers, planner/review/usage models. |
| `styles/` | `design-tokens.css`, `app.css`, `motion.css`, `fonts.css` (+ CSS guard/contrast tests). |
| `perf/` | Render-performance budgets, run separately (`npm run perf --workspace ui`). |
| `integration/` | Cross-module UI integration tests. |

## App shell (`ui/src/App.tsx`)

`type View = 'workspace' | 'planner' | 'skills' | 'mcp' | 'automations' | 'usage' | 'agents' | 'settings'`.
The activity dock selects the view; the choice persists (`cw-active-view`),
and Ctrl+Tab / Ctrl+Shift+Tab cycle `VIEW_ORDER`. In the desktop app
Ctrl/Cmd + = / - / 0 zoom the whole UI (see [Accessibility](#accessibility)).

| View | Component | Notes |
| --- | --- | --- |
| Workspace | `features/workspace/workspace-view.tsx` | IDE shell: Explorer, editor tabs, terminals, right pane. |
| Task Tracker | `features/planner/planner-view.tsx` | Dated tasks/backlog, imports, AI summaries, exports, auto tracking, workspace launches, and the opt-in Teams **Meetings** tab. |
| Skills | `features/skills/skills-manager.tsx` | Reusable instruction skills and tagging. |
| MCP Servers | `features/mcp/mcp-manager.tsx` | Per-provider MCP configuration, tools and sign-in checks. |
| Automations | `features/automations/automations-view.tsx` | Monitors and tracked subagents (status bar label: **Monitors**). |
| Usage | `features/usage/usage-view.tsx` | Workspace/IDE usage analytics and prompt usage. |
| Agents | `features/agents/agents-view.tsx` | Catalog, prompts, config and usage of the attachable agents. |
| Settings | `features/settings/settings-view.tsx` | All app configuration. |

Shell rules:

- **Lazy views.** Every view is a `preloadableView(load, pick)` from
  `app/lazy-view.ts`. `warmViewsWhenIdle` preloads views one at a time during
  idle periods ~1.2 s after startup; hovering/focusing a dock icon preloads
  that view (`prefetchView`). A preloaded view renders on the first pass with
  no Suspense flash; failed warm-ups are ignored and retried by real
  navigation. Add new top-level views to `VIEWS` the same way.
- **Keep-alive.** Workspace stays mounted after its first visit; the last
  `KEEP_ALIVE_VIEWS` (3) other views stay mounted but `hidden`. Each view is
  wrapped in `PageVisibility.Provider` (the view-activity context);
  `useAsync` pauses hidden readers and revalidates on return without clearing
  loaded rows, and `useVisibleInterval` pollers stop until the view is shown.
- **Page snapshots** (`PageCacheProvider`, scoped to the API client) are
  memory-only, max 64 entries, valid for 60 s. They render cached data while a
  fresh request revalidates; never treat them as a source of truth.
- **Error isolation.** Each mounted view (and each agent tab, in the workspace
  and in popouts) renders inside `ViewErrorBoundary`
  (`components/view-error-boundary.tsx`): a render crash shows **This view hit
  an error** with **Reload view** (remounts the view) and **Copy details**, and
  raises an error notification through `notify()`; the shell and other views
  keep working. A failed lazy chunk offers **Reload app** instead (development
  rebuilds keep previous hashed assets: `build.emptyOutDir: false`). The root
  `ErrorBoundary` in `main.tsx` remains the last resort.
- **Notices** float over the active view (`.ide-notices`): connection banner,
  update banner, operation notices, **Feature deletions** status, Agency update
  popup (Agency only), and **Return to monitoring** when a monitoring surface
  navigated into the workspace.
- **Global overlays:** `Toaster`, `IdeCommandHost`, `CommandPalette`,
  `ShortcutsSheet`, `NetworkCenter`, `CliSelector`.
- On mount `App` restores pending Review Board runs
  (`api.getPendingReviewBoards()` → `reviewBoardRunStore.enqueueBulk`).

### Status bar

`<footer className="statusbar">` in `App.tsx`:

| Item | Source |
| --- | --- |
| Dock toggle, current view label | `App.tsx` (dock visibility persists as `cw-dock-visible`) |
| **N active** sessions | `features/status-bar/active-sessions-status.tsx` + `features/active-sessions/use-active-sessions.ts` (polls `/active-sessions`, interval from backend `activeSessions.pollMs`, clamped 1–60 s) |
| Activity / **Delayed** requests | `features/status-bar/activity-status.tsx`, `lib/activity.ts` |
| App resource usage | `features/status-bar/resource-status.tsx`, `features/resources/` (snapshot every 10 s, 1 s with details open) |
| AI model + metasession health dot | `features/status-bar/meta-model-status.tsx`, `hooks/use-metasession-health.ts` (one app-wide 15 s poll) |
| Plan usage | `components/plan-usage-indicator.tsx`, `hooks/use-plan-usage.ts` |
| IDE AI credits | `IdeUsageStatus` in `App.tsx` → `hooks/use-ide-usage.ts` (persisted totals refreshed on live signals) |
| Notifications bell + unread badge | `features/notifications/notifications-host.tsx` → `notification-center.tsx` |
| Theme mode | `hooks/use-theme.ts` |

Global activity/error text lives only in the status bar; there is no mounted
top loading strip. The bar is 22px tall on a neutral background
(`--statusbar-bg`/`--statusbar-fg`, never the accent) with 12px items. The
busy indicator (`ActivityStatus`) is debounced: it appears only after work has
been pending for 300ms and, once shown, stays at least 600ms, so fast requests
never flicker it on and off.

### Monitoring host

`features/monitoring/monitoring-host.tsx` exports `MonitoringProvider`, which
wraps the whole app. It provides:

- `visibility` (`{ visible, revision }`, bumped on `visibilitychange`) so
  insight panels can pause and refresh;
- `openOwner({ featureId, sessionId | attachmentId+agentId })` — verifies the
  owning session/agent attachment still exists, then opens it as a workspace
  tab (stale navigations are dropped by token);
- `openCapacity()` — jumps to Settings capacity;
- a `LiveStoreProvider` so descendants read the shared live store (or an
  explicit `live` snapshot in popouts/tests).

Consumers use `useMonitoringHost()` (`features/monitoring/insights.tsx`,
`mcp-insights.tsx`, `features/usage/usage-insights.tsx`,
`features/meta-operations/operation-insights.tsx`, `hooks/use-agent-usage.ts`).
`features/monitoring/shared-read.ts` deduplicates concurrent insight reads per
owner/key (max 64 pending) and adds no second result cache.

Insights rules:

- Monitoring lives inside its owning views behind collapsed **Insights**
  disclosures; there is no separate monitoring view or modal stack. It reuses
  existing SSE signals and opens no chart-specific stream; hidden windows pause
  new insight reads and refresh the owner when visible again.
- Chart bounds (`insights.tsx`): tables page at up to 60 rows (600-cell
  target), trends draw at most 600 points with a data table, timelines draw the
  first 60 lanes; gaps and nulls are never interpolated.
- MCP p95 needs at least 20 measured samples (`mcp-insights.tsx`). Usage day
  drill-down pages up to 100 sessions per UTC day (`usage-insights.tsx`).
- Missing billing or timing shows as unavailable, never as zero or success.

### Agent host

Attachable feature agents are described in [agents.md](agents.md). UI side:

- `agent-host/agent-ui-contract.ts` — `AgentUiModule { id, title, icon,
  allowMultiplePerFeature, component }` and `AgentUiContext { feature,
  attachmentId, agentId, openSession?, openSessionBeside? }`.
- `agent-host/agent-registry.ts` — `AGENT_MODULES` (`reviewBoardModule`,
  `newTaskModule`, `bugBashModule`) and `getAgentModule(id)`.
- `agents/<id>/<id>-module.tsx` — a lazy `component` that renders the existing
  page (`features/review-board-page/`, `features/new-task-page/`,
  `features/bug-bash-page/`) from the injected `ctx` only.
- `workspace-view.tsx` and `tab-popout.tsx` render `kind: 'agent'` tabs inside
  `ViewErrorBoundary` + `Suspense`; an unregistered id shows **Unknown agent**.

Rules: an agent module never imports app globals; it receives everything via
`ctx`. Adding an agent = new `agents/<id>/` folder + one entry in
`AGENT_MODULES` (plus the backend registry).

## Connection budget and live data (do not break)

Chromium allows **6 HTTP/1.1 connections per origin**. The UI permanently uses
one for SSE; long AI turns can hold others for minutes. Breaking these rules
has frozen the UI (reads timing out behind held sockets).

1. **One SSE connection per window.** Never call `new EventSource(...)` in a
   feature. `lib/usage-stream-source.ts` (`acquireUsageStream`) ref-counts the
   single `EventSource`; `hooks/use-usage-stream.ts` (`connectLiveStream`,
   `useLiveStreamConnection`) feeds it into the live store. New live event
   types are added to the stream reducer in `lib/stream.ts` and the listener
   list in `use-usage-stream.ts`.
2. **Read live state through selectors.** `lib/live-store.tsx` holds one
   window-wide store; events reduce immediately but subscribers are notified
   once per `LIVE_NOTIFY_DELAY_MS` (50 ms) batch. Use
   `useLiveSelector(selector, { equal })` and select the smallest slice
   (`shallowEqual`, `pickEntries` for derived objects). `App` only keeps the
   stream connected and never re-renders for live events.
   `useLiveState`/`useUsageStream` re-render on every batch — popouts only.
   Components with an explicit `live` prop pass it to
   `useLiveSelector(..., { live })` or wrap a subtree in `LiveStoreProvider`.
3. **Long requests go through the long lane.** `lib/api.ts` wraps every method
   in `LONG_REQUEST_METHODS` (AI turns, NDJSON streams, review/new-task/bug-bash
   runs, settings search, prompt improvement) with `inLongRequestLane`, limited
   to `MAX_PARALLEL_META_TURNS` (= 6 − 3 reserved = 3, `lib/meta-concurrency.ts`).
   Any new long-lived client method must be added to that list. Passive
   reattach/watch streams stay in this lane too (each holds a socket of the
   6-per-origin budget); streams take `StreamHooks` so idle watchdogs start at
   `onSent`, never while queued. AI fan-out width
   uses `metaConcurrency(status)` (live warm sessions − 1, capped by the lane).
4. **Plain GETs go through the read lanes.** At most `MAX_PARALLEL_READS` (3)
   interactive GETs are sent at once; the rest wait in the client lane. Slow
   status/inspection reads (`isSlowRead` / `SLOW_READ_PATHS` in `lib/api.ts`:
   provider bootstrap and Agency status (await CLI discovery), system health,
   GitHub/Azure DevOps auth status, MCP server status/tools, a session's
   working changes and PR preview (git), metasession usage and repo insights)
   use a separate slow lane of `MAX_PARALLEL_SLOW_READS` (2), so a burst of them
   never queues ahead of interactive reads. Add a new slow endpoint to
   `SLOW_READ_PATHS`. The GET timeout
   (default 20 s, `getTimeoutMs`) **starts at dispatch**, not while queued, so
   it measures the backend. A timed-out plain GET is retried once. Writes are
   not queued in this lane and have no generic timeout.
5. **In-flight GET sharing.** Identical plain GETs (no `init`) share one
   in-flight promise. **Any non-GET request clears the shared map**, so reads
   issued after a write always fetch fresh data. Don't add client-side caches
   that bypass this rule.
6. **Poll with `useVisibleInterval`.** `hooks/use-visible-interval.ts` stops a
   poller while the window is hidden **or** its kept-alive view is hidden
   (`PageVisibility`, provided per mounted view by `App.tsx`) and, on re-show,
   ticks once immediately if the last tick is older than the interval. Outside
   a view (status bar, global hosts) it behaves like `startVisibleInterval`
   (`lib/visible-interval.ts`, window visibility only), which non-React code
   may still use. Use them for every backend poll instead of a raw `setInterval`
   (`setInterval` is fine for local clocks/animations). Every interval — and
   any server-provided or configured `pollMs` — is clamped to at least 1 s with
   `clampPollMs` (`lib/poll-interval.ts`); a missing `pollMs` falls back to the
   caller's default instead of a 0 ms loop.
7. **Share the provider bootstrap.** Call `loadProviderBootstrap(api)` or
   `useProviderBootstrap()` (`hooks/use-provider-bootstrap.ts`), never
   `api.getProviderBootstrap()` directly. Concurrent callers share one request;
   results younger than 10 s are reused; pass `{ force: true }` after an action
   (install, selection, retry, auth change). Provider selection/preference
   events update and invalidate the cache.
8. **Per-feature session refetch.** Explorer refetches a feature's sessions
   only when `featureSessionRevision(state, featureId)` (`lib/stream.ts`)
   changes — bumped by `session.started/ended/updated` for that feature (and
   the feature a session moved from) and by stream resyncs. Don't refetch every
   feature on every session event.
9. **Dedupe expensive reads.** Use `sharedRead` for monitoring insights; avoid
   per-row requests (Explorer usage badges use one workspace snapshot,
   throttled to one refresh per second).

## Workspace (`features/workspace/`)

| File | Role |
| --- | --- |
| `workspace-view.tsx` | Tab model, split panes, fullscreen, right pane, agent tabs. |
| `workspace-tabs.ts` | Tab kinds: `session`, `feature`, `review-board`, `pr-review-tracker`, `agent`, `repo`, `changes`, `file`; groups review tabs into **Reviews** / **Review batches**. |
| `explorer.tsx`, `feature-tree.tsx` | Repository → feature → subcategory → session/agent tree, usage badges, **Locate active tab in Explorer**, Accounts footer. |
| `new-session-form.tsx`, `import-session-panel.tsx` | Create/import sessions. |
| `repository-context.tsx` | Repository context badge + viewer. |
| `pr-review-picker.tsx`, `group-pr-picker.tsx`, `bulk-pr-checkout.ts`, `pr-import-status.tsx`, `bulk-review-tracker.tsx` | PR import (single/bulk), background checkout status, bulk review tracker. |
| `preview-panel.tsx`, `preview-view.tsx`, `session-file-view.tsx`, `session-files.tsx` | Right-pane **Preview**, PR preview tab, live file tabs. |
| `session-graphs-panel.tsx`, `session-graphs-view.tsx`, `tests-toggle.tsx` | **Change graph** / **Code graph**. |
| `changes-panel.tsx`, `changes-view.tsx`, `use-working-changes.ts` | Uncommitted-change review (hunk accept/revert/unstage, commit). |
| `session-history-pane.tsx` | **Prompt history** pane. |
| `feature-deletion-status.tsx` | App-wide feature deletion queue. |
| `tab-popout.tsx` | Pop-out windows for tabs. |

Tab order and the active tab persist across navigation and restart; deleted
entities are pruned. Explorer rows use stable feature-ID keys so inserting or
reordering siblings never transfers expansion state.

### Sessions and terminal

- **New session** (`new-session-form.tsx`): optional initial prompt
  (Ctrl/Cmd+Enter submits; IME-safe), **Run as administrator** on Windows, and
  an informational active-CLI label. It rechecks the active CLI before creating
  a record; **Choose active CLI** opens the selector without losing the draft.
  The initial prompt is sent only on first launch.
- **Administrator sessions** (Windows): a dedicated elevated PTY host over an
  authenticated named pipe; elevation needs explicit UAC each time (never on
  reconnect/restart). Elevated sessions show a shield icon. **Actions → Reopen
  as administrator** reuses the session record.
- **Checkout:** non-PR sessions use the repository's existing checkout; PR and
  New Task sessions reuse their feature's worktree. Sessions sharing a checkout
  see each other's edits. The app never resets/stashes local edits; deleted
  managed checkouts are recovered from recorded Git state. Startup shows real
  checkout progress and offers **Reconnect** on failure (never replays input).
- **Terminal** (`components/terminal-view.tsx`, xterm + WebGL): one WebSocket
  per console. Reflow is disabled (`lib/terminal-reflow.ts`) because CLI TUIs
  draw fixed-width rows. Each console re-sends its size on scroll/type/click/
  focus (≤ once per second) so the PTY matches the visible console. Cursor
  show is deferred until repaints pause to avoid ConPTY flicker
  (`lib/terminal-cursor.ts`).
- **Input** stays in the native CLI; there is no separate composer. The
  **Clear input line** icon sends Ctrl+A, Ctrl+K. Pastes > 4 KiB
  (`INLINE_PASTE_BYTES`) are saved as retained text files and a reference is
  inserted (max 4 MiB, 15 s deadline; managed under **Settings → Diagnostics →
  Retained pasted text**).
- **Health:** heartbeat probes run over the existing socket (at most every
  5 s, `lib/terminal-health.ts`) without launching AI work; **Session
  diagnostics** shows heartbeat age, output age and input acknowledgement.
  A healthy heartbeat is not proof of model progress.
- **Fullscreen tab** hides both side panels; Escape exits.

### Right pane

Tabs: **Preview**, **Change graph**, **Code graph** (PR consoles, or when the
console requests it via `ide_open_session_changes` — see
[console control](features/console-control.md)), **Prompt history**.

- **Preview** lists files the session created/edited, then the would-be PR
  (branch vs target from the merge base, including uncommitted edits) as a file
  tree. It refreshes on `session.file` events and every few seconds while
  visible. Opening a file opens the read-only PR preview beside the console;
  uncommitted files offer **PR diff | Review edits** with per-hunk
  Accept/Revert/Unstage, Undo and an accepted-only commit box. Markdown/HTML/
  SVG/images get a rendered **Preview** (`lib/file-preview.ts`; HTML in a
  script-less sandbox). Changes not made by this session are folded under
  **Branch changes not made by this session**.
- **Change graph** groups changed files by project with links between them,
  reusing `features/pr-review-page/change-graph.tsx`.
- **Code graph** shows projects reached by the changed code (backend
  `session-graphs/change-symbols.ts`, `usage-finder.ts`).
- The **Tests** toggle (`tests-toggle.tsx`) hides test files across these views.
- **Prompt history** lists newest first, supports search, keeps the last loaded
  turns on refresh failure, and polls only while visible.

### Explorer details

- **Repository context badge** (`repository-context.tsx`): `pending` →
  Pending, `generating` → Analyzing, `ready` → Ready, `stale` → Refreshing,
  `failed` → Failed (viewer offers **Retry**). Initial state comes from
  `GET /repos/:id/context`; updates arrive via `repository.context.updated` on
  the shared SSE. Session creation never waits for context; the backend waits
  at most `repositoryContext.launchContextWaitMs` at launch.
- **Usage badges** come from one workspace snapshot. Measured zero is `0`,
  partial is `>=`, unknown is `n/a` — never show unknown as zero.
- **Feature deletion** queues bounded background work; success closes the
  feature's descendant tabs and cancels its queued reviews. Each row selects
  only its own job (`useFeatureDeletionJob`), so another feature's deletion
  progress does not re-render it.
- **Tree derivation** is memoized: the Explorer keeps stable per-repository
  feature lists, and `useFeatureTreeIndex` (`feature-tree.tsx`) rebuilds the
  parent/folder/top-level index only when that list changes.
- **PR imports**: the picker hands checkout to a background queue and closes.
  Concurrent imports of the same PR join one backend operation; a lost progress
  connection is *unconfirmed* and **Check again** reconciles instead of
  duplicating. Bulk parent creation uses stable operation keys
  (`lib/operation-keys.ts`).

## PR reviews and agents

- **Review Board** (`features/review-board-page/review-board-page.tsx`) is the
  mounted PR review surface, opened as an agent/`review-board` tab. Shared
  change-graph, diff and comment components come from
  `features/pr-review-page/` (`change-graph.tsx`, `pr-comments.tsx`); the
  standalone `pr-review-page.tsx` page is not mounted.
- `review-board-run-store.ts` owns the shared run state and the bulk queue
  (`BULK_REVIEW_CONCURRENCY` = 3 PRs). Opening a board or tracker only reads
  state; import and startup recovery schedule analysis.
- Perspective fan-out uses `metaConcurrency` and the long request lane.
- **Leave a comment** posts only after explicit confirmation and never retries
  automatically. **Approve PR** submits a real provider approval for the
  reviewed commit; local review marks/sign-off are separate.
- **Open console beside review** starts a session that can read the board via
  the `get_review_board` Studio MCP tool.
- New Task (`features/new-task-page/`) and Bug Bash
  (`features/bug-bash-page/`) run through their agent modules.

See [PR reviews](features/pr-reviews.md), [New Task](features/new-task.md),
[Bug Bash](features/bug-bash.md) and [agents.md](agents.md) for behavior and
`useAgentUsage` / AIC semantics.

## Other views

### Task Tracker (`features/planner/`)

`planner-view.tsx`, `planner-import-dialog.tsx` (ADO work items/PRs, GitHub
issues/PRs; filters apply on submit; **Search loaded …** and **Team** refine the
loaded list only), `planner-tracking.tsx` (auto-tracking status, polled while
visible). AI summary prompts default from `GET /api/planner/summary/guidance`.
Drafts persist across view switches (`hooks/use-draft.ts`,
`lib/draft-store.ts`); create/launch operations use opaque operation keys so a
retry after reload recovers instead of duplicating (`lib/planner-launch.ts`,
`lib/operation-keys.ts`). The **Tasks | Meetings** switch lazily loads
`planner-meetings.tsx` (opt-in, sync status, Week/Month/Year stats and the
meeting list; status is polled only while a sync/import runs and the window is
visible). It reuses the Usage chart components (`Kpi`, `UsageStackedColumns`,
`TrendChart`, `UsageBarRow` in `features/usage/usage-charts.tsx`) and
`lib/meetings.ts` for periods and formatting. See [Task Tracker](features/task-tracker.md).

### Usage (`features/usage/`)

**Day/Week/Month/Year** select the current UTC calendar period (weeks start
Monday; exclusive end). All cards and breakdowns share the window. Unknown
billing is never shown as zero; partial totals are marked. Skill activity is
separate from MCP servers. `prompt-usage.tsx` shows per-template usage, opened
from **Settings → Prompts & Commands** via `OPEN_PROMPT_USAGE_EVENT` (the view
scrolls to it). Charts are dependency-free SVG/CSS in `usage-charts.tsx`
(`TrendChart` smooth gradient area with hover tooltip and **Data table**,
`Sparkline`, `UsageBarRow`, `UsageColumns`); pure formatting/geometry lives in
`lib/usage-chart.ts` and KPI count-ups in `hooks/use-count-up.ts`. KPIs show
compact numbers (exact value in the title and accessible name). Bars grow,
lines wipe in and KPIs count up only with full motion (`--motion-bar-grow`,
`--motion-chart-reveal` in `styles/motion.css`); reduced/off motion renders
final values immediately. See [Usage and cost](features/usage-and-cost.md).

### Automations (`features/automations/automations-view.tsx`)

Monitors (grouped by mode/status) and subagents. Lifecycle buttons call
`/api/automations` (pause, resume, cancel, run, delete, interval). Live updates
come from `automation.updated`, `automation.removed`, `subagent.updated` on the
shared SSE — no polling. **Watching** means scheduled, not succeeded. See
[Automations](features/automations.md).

### MCP Servers (`features/mcp/`)

`mcp-manager.tsx` with a **Category** selector (Agency — only when the internal
opt-in is enabled — Copilot CLI, Claude Code, This app). Files:
`mcp-server-form.tsx`, `mcp-builtin-setup.tsx` (Agency built-ins via
`agency config set --global --mcp`), `mcp-command-options.tsx`,
`mcp-tools-view.tsx`, `mcp-authentication-batch.tsx`,
`use-mcp-authentication.ts`. Rules: listing/opening never starts MCP processes
or sign-in; only explicit **Check connection**, **Tools**, **Auth** or
**Check all configured servers** do. Timeouts are unknown, not expired.
Mutations are never auto-retried. See [MCP servers](features/mcp-servers.md).

### Skills (`features/skills/`)

`skills-manager.tsx`, `skill-form.tsx`, `skill-tagger.tsx`, `skill-chips.tsx`,
`skill-kind.tsx`. See [Skills](features/skills.md).

### Agents (`features/agents/`)

`agents-view.tsx` and `agent-prompt-tree.tsx` (prompt fields grouped by
`group`/`subgroup`) edit each agent's prompts/config and show usage per run.

### Settings (`features/settings/settings-view.tsx`)

Categories: **Search**, **AI & tools** (Tools & CLIs, Prompts & Commands,
Metasession, Console control), **Workspace** (Workspace context, including Teams),
**Appearance**, **Notifications**, **Privacy & network** (Network), **System** (System health,
Background jobs), **Advanced** (Configuration — schema-driven module config).

- Schema editors keep dirty namespace drafts across navigation
  (`settings-drafts.ts`) with conflict/discard handling; Save sends only edited
  values.
- **Search** matches names as you type; Enter runs a tool-free AI search over
  catalog metadata (never current values) and never applies a suggestion.
- **Tools & CLIs** (`cli-section.tsx`, `tools-section.tsx`): active CLI,
  install commands, per-CLI config, CLI picker shortcut (`l` → Ctrl/Cmd+Shift+L
  default, `y`, or off; `lib/provider-selection.ts`), **Show unavailable IDE
  features (experimental)**.
- **Metasession** (`metasession-pools-section.tsx`, `metasession-health.tsx`):
  one animated live flow diagram (`metasession-flow.tsx`, pure model
  `lib/metasession-flow.ts`) is the whole page: Requests → CLI → process gate →
  IDE/Agent lanes, with traffic dots per wire, a tone per stage
  (off/idle/live/warn/fail), a broken wire (✕) into the first failing stage and
  a fault list (upstream first) with inline fixes (**Choose CLI**, **Retry**,
  health actions). The warm switch and lane size steppers live on the diagram;
  **Advanced** holds memory per session, credentials/health, capacity history,
  usage and the provider/model picker. The same health feeds the status-bar dot
  and a sticky **Fix** notification. Clicking a session slot opens its details
  with a mini **console** (`metasession-console.tsx`): the running command,
  collapsible prompt, streamed tool activity and reply (auto-follows unless
  scrolled up), and a prompt box (Ctrl+Enter) that runs a turn on that idle
  session via `api.promptMetaSession` (long-request lane). Status polls every
  1 s while any IDE or agent session is busy.
- **System**: `health-section.tsx` (one shared health check per API client:
  concurrent consumers share the in-flight check and reuse a result younger
  than 5 s; liveness/system-health timings come from the snapshot's own reads
  and the other endpoint pings run one at a time, so a refresh sends at most 2
  requests at once; polls every 15 s via `useVisibleInterval`),
  `worktrees-section.tsx` (polls every 3 s via `useVisibleInterval`; removals
  run independently),
  `background-jobs-section.tsx`, `diagnostics-section.tsx`,
  `retained-text-section.tsx`, `retained-images-section.tsx`,
  `features/updates/software-update-section.tsx`.
- **Workspace → Teams** (`teams-section.tsx`, `lib/saved-teams.ts`): local
  saved teams (≤ 30 teams, ≤ 200 members) used by Open Pull Request → Team.
- **Notifications** (`features/notifications/notification-settings.tsx`):
  desktop notifications on/off, only while the app is in the background
  (default on), per-category in-app toasts and desktop notifications (System is
  desktop-off by default), quiet hours (local start/end, may wrap midnight; no
  desktop notifications or taskbar flashing, still recorded), unread badge and
  taskbar flash/dock bounce toggles, **Send test notification** (ignores the
  category and background-only toggles and reports where it went) and
  **Reset to defaults**. Saved immediately to localStorage
  (`studio.notifications.prefs`, versioned and validated).

### Accounts and CLI selection

- `features/account/account-button.tsx` (dock) and the Explorer **Accounts**
  footer share GitHub (`features/github/`) and Azure DevOps
  (`features/azure/`) controls and one identity check per API client. GitHub
  supports multiple saved `gh` accounts (**Add account**/**Manage accounts**);
  a session's explicitly chosen account gets its token via
  `gh auth token --user`, never by switching the default.
- `features/bootstrap/provider-install-gate.tsx` is the first-run CLI gate:
  detects without installing, requires an explicit choice, status checks are
  bounded (15 s) and **Continue without waiting** is always available. While no
  CLI is active yet, running processes can only be the app's own startup probes,
  so the first choice is a plain selection: no blockers are listed and no
  confirmation appears (the backend neither drains nor refuses it). When
  switching away from an active CLI and the only blockers are the app's own idle
  workers (warm pool, model probe), choosing a CLI stops them and switches
  without a confirmation; **Switch active CLI?** appears only when user work
  (for example a running terminal) would be interrupted.
- `features/bootstrap/cli-selector.tsx` switches the active CLI after
  confirmation; it preserves every provider's sessions and history.

## Notifications, motion and styling

- **Notifications:** call `notify(input)` from `lib/toasts.ts`. Every call
  is recorded in the notification centre (`lib/notification-center.ts`) and
  routed by `routeNotification` (`lib/notification-preferences.ts`):
  - **Severity** (`severity`, otherwise inferred): `critical` (`critical: true`)
    shows a toast that stays until handled, ignoring category toggles;
    `actionable` (an `action`/`target`, or any error/warning) shows a
    toast; `info` stays in the centre unless the caller passes `toast: true`
    (used for user-initiated confirmations such as **Repository added**).
  - **Category** (`category`): `errors` (default for errors), `ai`,
    `updates`, `meetings`, `system` (default otherwise). Per-category
    toggles decide in-app toasts and desktop notifications.
  - **Actions:** `target` is serializable (`view` + optional `section`,
    `agent` tab, `session` console) and survives reloads and OS
    notification clicks; `action.onSelect` is runtime-only. `source` names
    the origin ("Review Board · PR #12").
  - **Grouping:** the same `key` and kind within 2 minutes merge into one entry
    (`count`); `groupTitle(count)` names the group ("3 reviews finished").
    `record: false` skips the centre and routing (transient progress toasts).
  - **Desktop:** `actionable`/`critical` notifications (and `info` with
    `attention`) can become native OS notifications; `critical` or
    `attention: true` flash the taskbar / bounce the dock — see
    *Desktop integration*.
- **Toasts** (`components/toaster.tsx`) are a preview of the centre.
  Durations: success 3 s, info 4 s, warning/error 10 s; critical toasts and
  `durationMs: null` stay until dismissed. At most 4 visible
  (`MAX_VISIBLE_TOASTS`), identical keys merge, placement is bottom-right or
  top-right (`lib/ui-preferences.ts`). Errors/warnings announce assertively
  (`role="alert"`), others politely; centre-only entries are announced
  politely by the centre's hidden `role="status"` region.
- **Notification centre** (`features/notifications/`): a bell in the status
  bar with an unread badge (`NotificationsHost` in `App.tsx`) opens a panel
  with the last 100 entries (newest first): kind icon, title, message, relative
  time, category, source and a one-click action; filters (All, Errors, AI work,
  Updates, Meetings, System); mark all read, clear (all or the filtered
  category) and per-item dismiss. **Ctrl/Cmd+Shift+N** (shortcuts sheet and
  **Open Notifications** palette command) toggles it; Escape or an outside
  click closes it; focus is trapped and returns to the bell. History persists
  in localStorage (`studio.notifications.history`, version 1, every entry
  validated on read) and follows other app windows via `storage` events.
- **Wired events** (transitions only, never routine polls):
  Review Board pass finished/failed (`review-board-run-store.ts`, grouped);
  New Task plan ready, implementation finished/failed and Bug Bash scenarios
  ready, run finished/failed (`use-agent-run-notifications.ts`, while the
  agent tab is mounted); a console entering `awaiting-input` while the app or
  its tab is not visible (`terminal-view.tsx`, flashes the taskbar); meeting
  sync import finished/new meetings/failure (`planner-meetings.tsx`, while
  the Meetings tab polls); update available after a check, downloaded or failed
  (`update-banner.tsx`); backend connection lost/restored
  (`NotificationsHost`); metasessions needing action (critical), recovered,
  degraded and recovered from degraded (`use-metasession-health.ts`). Event
  mappings are pure functions in `features/notifications/notification-events.ts`.
- **Deep links:** `requestViewSection(view, section)`
  (`hooks/use-view-section.ts`) opens a Settings tab or the Task Tracker's
  Meetings tab, even before the view mounts.
- **Motion:** see [Design system](#design-system) below.
- **Appearance:** IDE color schemes via `data-palette`, interface/code/terminal
  fonts (bundled in `styles/fonts.css`), console schemes
  (`lib/terminal-schemes.ts`). In the desktop app appearance is persisted to
  `appearance.json` in Electron user data via `lib/desktop-bridge.ts`.
  `getAppearance` is synchronous but IPC-free: the main process passes the saved
  snapshot to each window as a `--cw-appearance=` launch argument (a reload
  reuses the tab's `sessionStorage` copy), so `index.html` paints the right
  theme with no flash; the first read then refreshes asynchronously and replays
  changes through `onAppearanceChanged`. `saveAppearance` returns a promise:
  the value applies at once, and the main process writes `appearance.json` /
  `theme.json` with debounced, atomic (`fs.promises` temp file + rename)
  writes, flushing a pending write on `will-quit`. Browser-only use keeps
  origin storage.
- **Styling rules:** use CSS variables from `design-tokens.css` — don't
  hardcode colors or reference undefined variables (`styles/css-guard.test.ts`
  and `css-contrast.test.ts` enforce this). Reuse shared components/classes
  instead of restyling per feature.
- **Accessibility:** see [Accessibility](#accessibility) below.

## Design system

All tokens live in `styles/design-tokens.css`; `lib/ui-preferences.ts`
(`deriveCssVariables`) rewrites the type, spacing, radius, control-height and
motion tokens from the Appearance preferences at runtime.

- **Type scale:** 11/12/13/14/16/20/24px — `--fs-micro` 11 (badges, counts,
  `kbd`, eyebrows only; semibold), `--fs-meta`/`--fs-secondary` 12,
  `--fs-body` **13**, `--fs-card-title` 14, `--fs-section` 16,
  `--fs-page-title` 20, `--fs-display` 24. Text size scales the ramp in whole
  pixels and keeps the 12px/11px floors. Weights are 400/500/600 only
  (`--weight-bold` aliases semibold). Feature CSS uses these tokens, never
  literal `px`/`rem` sizes.
- **Spacing:** integer scale 4/8/12/16/24/32/48 (`--space-1`…`--space-7`).
- **Density** (Settings ▸ Appearance): **Comfortable** (default: 32px controls,
  `--control-height-sm` 28px) or **Compact** (28px/24px controls; each spacing
  step drops to the next smaller value of the same scale, never fractional).
  The choice is also reflected as `data-density` on `<html>`. Preferences saved
  before layout revision 2 (`layoutVersion`) migrate once: the old defaults
  (Compact density, Sharp radius) and the removed Cozy density become
  Comfortable/Soft; any other stored choice (e.g. Round) is kept.
- **Radii:** 6/8/12/999 (`--radius-sm/md/lg/pill`, Corner radius **Soft**,
  the default); Sharp and Round rescale sm/md/lg. Overlays use `--radius-lg`.
- **Elevation:** cards are flat (`--surface`, hairline border) and lift with
  `--elev-1`; popovers and hovered rows use `--elev-2`, dialogs `--elev-3`.
- **Colour:** both themes meet WCAG AA (text 4.5:1, large text/UI 3:1).
  Accent-hued text uses `--accent-text` (light `#1d4ed8`, dark `#93c5fd` for
  the blue preset; other accents derive it in `lib/accent.ts` so it stays AA on
  a 14% accent tint). Status text uses `--success-text`, `--warning-text`,
  `--danger-text`; fills carry `--on-fill`/`--on-danger`. Control boundaries
  (inputs, selects, secondary buttons) use `--border-control` (3:1);
  decorative dividers keep `--border`. Disabled controls use `--text-disabled`
  on `--surface-strong` instead of opacity. Charts, graphs and kind badges use
  the colour-blind-safe `--chart-1`…`--chart-6` (blue, amber, green, violet,
  sky, rose; brighter variants in dark); Task Tracker kinds use `--kind-*`.
  IDE colour schemes derive the readable tokens from their own colours.
  `styles/css-contrast.test.ts` measures every token pair for every theme,
  appearance and scheme (set `CSS_RATIOS_OUT=<file>` to export the table).
- **Page template:** dashboard-type views (Usage, Settings, Skills, MCP,
  Monitors, Agents, Task Tracker) render in `.settings-pane`: a page header
  (`h1` + description + actions, `.page-header-bar`) outside cards, then
  content centred at `--page-max-width` (1200px). The workspace stays
  full-bleed. Settings uses a left vertical category list. KPI rows use
  `repeat(auto-fit, minmax(…))`. Empty states show an icon, a one-line
  explanation and a primary action (`EmptyState`).
- **Motion:** scale `--motion-1`…`--motion-6` = 80/120/160/200/240/320ms;
  easings `--ease-standard` `cubic-bezier(.2,0,0,1)`, `--ease-enter`
  `cubic-bezier(.16,1,.3,1)`, `--ease-exit` `cubic-bezier(.4,0,1,1)` (no
  overshoot; `--ease-out/-smooth/-spring` are aliases). Named roles
  (`--motion-modal-enter`, `--motion-tooltip`, …) sit on the scale and stay
  literal so `useAnimatedPresence` can read them. The interaction layer is
  `styles/motion.css` (loaded after `app.css`). Animate only opacity and
  transform: the sidebar and history pane snap their widths, progress fills
  use `progressFill()` (`lib/progress.ts`, `transform: scaleX`), the Settings
  tab indicator glides with `transform`, and tree children reveal with a
  160ms opacity/translate (`hooks/use-just-expanded.ts`). Dashboard entrances
  (≤240ms, short stagger) play only while a view is on its first load
  (`.view-transition.is-fresh`, 1.5s after first show in `App.tsx`);
  keep-alive re-shows and data refreshes never replay them. Decorative glows
  and pulses run a finite number of times; only true live indicators loop,
  and stop under reduced motion. Full-window scrims are solid
  (`--backdrop-dim`), never `backdrop-filter`. Theme switches cross-fade
  (`lib/theme-transition.ts`: View Transitions API under full motion, a short
  colour fade otherwise, instant with Motion Off). **Reduced motion** (OS
  setting or the app's Reduced) keeps fades only, capped at 120ms (exits
  included, via `useAnimatedPresence`/`playExitGhost`); **Off** removes all
  motion. Loading indicators keep a calm rotation unless Motion is Off
  (`hooks/use-motion.ts`).
- **Buttons and press feedback:** every enabled `button`, `[role=button]`
  and `summary` shows a pointer cursor and a faint hover tint. Disabled ones
  show `not-allowed` and are dimmed and desaturated. These are
  zero-specificity `:where()` rules in `motion.css`, so feature styles still
  win. `lib/press-feedback.ts` (installed once in `main.tsx`) adds a ripple
  from the pointer, or from the centre for Enter/Space, and sets
  `--press-scale` so presses shrink a control by about 2px whatever its size.
  Reduced or Off motion skips the ripple. Compact toolbars use icon-only
  buttons (`.history-detail-tool.is-icon`), tinted by what they do: copy uses
  the accent, Markdown sky, HTML amber, full screen violet, and done green.
  Each keeps a `title` tooltip and an `aria-label`.
- **Usage first load:** a skeleton reserves the KPI row and period chart at
  their final size, so arriving data causes no layout shift (CLS ≈ 0.003,
  previously 0.37).

## Accessibility

- **Text size.** Body text is **13px**; readable text is at least **12px**. Use the type tokens in
  `styles/design-tokens.css` (`--fs-page-title` … `--fs-body`,
  `--fs-secondary`, `--fs-meta` = 12px) instead of literal `px`/`rem`
  sizes. `--fs-micro` (11px) is only for true micro-labels — badges, pills,
  counts, `kbd` hints and uppercase eyebrow labels — and those rules use
  semibold weight. `<small>` never drops below `--fs-meta`. Settings ▸
  Appearance ▸ **Text size** scales the ramp (`deriveCssVariables` in
  `lib/ui-preferences.ts`) but keeps the 12px/11px floors.
- **UI zoom.** Settings ▸ Appearance ▸ **UI zoom** (90–150% in 10% steps,
  default 100%) is the `uiZoom` UI preference, validated by
  `normalizeUiPreferences` and persisted with the other appearance
  preferences. `useApplyUiPreferences` applies it as native Electron page
  zoom through `window.desktop.setZoomFactor` (preload `webFrame`), so
  `px`-based CSS, charts and the terminal scale together without per-rule
  changes. **Ctrl/Cmd + =** (or **+**), **Ctrl/Cmd + -** and **Ctrl/Cmd + 0**
  zoom in/out/reset (`matchZoomShortcut` in `lib/keyboard-shortcuts.ts`,
  handled first in `App.tsx` and listed in the shortcuts sheet). The desktop
  **View** menu's Zoom In/Zoom Out/Actual Size send the same commands to the
  renderer (`ui:zoom`) instead of using Electron zoom roles, so the menu, the
  keys and the setting never disagree. Outside the desktop shell the setting is
  disabled and the browser keeps its own zoom keys.
- **Focus ring.** Every interactive element shows `--focus-outline` (2px
  solid `--focus-color`, the accent) offset by `--focus-offset` on
  `:focus-visible` (global rule in `design-tokens.css`, covering buttons,
  links, form fields, `[tabindex]` and button/tab/treeitem/option/menu roles).
  Use `box-shadow: var(--focus-ring)` only where an outline would be clipped.
  Don't add `outline: none` to a focusable element unless the same element (or
  its wrapper via `:has(:focus-visible)`) draws an equivalent ring. The status
  bar's focus ring uses the bar's own foreground colour.
- **Dialogs.** `Modal`/`ConfirmDialog`, the command palette, shortcuts sheet
  and Network Activity Center trap Tab and restore focus only to a still-valid
  opener (`attachDialogFocusOwnership` in `lib/focus-ownership.ts`).
  Tooltips appear on focus and dismiss with Escape; resize handles
  (`components/pane-resizer.tsx`) are keyboard operable.
- **Landmarks.** The first tab stop is a **Skip to main content** link that
  focuses `<main id="main-content">` (labelled with the current view). The
  activity dock is `nav` **Primary**, the Explorer panel is a complementary
  region **Explorer**, and the status bar is a `footer` labelled **Status
  bar**. Each view has exactly one `h1` (visually hidden where the design has
  no visible page title); don't nest another `main` inside a view. Navigating
  to another view moves focus to its `h1` (`app/view-focus.ts`: the heading
  gets `tabindex="-1"` and the `view-heading` class, which shows no ring for
  this programmatic focus), unless the view already focused something itself
  or a dialog is open; a view without a heading falls back to `main`. Dock
  tooltips open to the right of the icons.
- **Live regions.** Announce state changes, not streams: use `role="status"`
  (polite) for progress and status summaries and `role="alert"` for errors
  (`ErrorText`). Never put a live region on rapidly streaming text — the
  metasession console output is `role="log" aria-live="off"` and its status
  line announces instead. Progress bars pair with a `role="status"` summary
  (Review Board "Reviewing N of M perspectives", analysis stage headline).

## Desktop integration

The Electron shell (`desktop/main.cjs`, `desktop/startup-splash.cjs`,
`desktop/startup/`) shows a branded startup window and keeps the main window
hidden until the UI signals readiness through `desktopBridge.ready()` after the
initial view, its lazy panels and console connection have painted. Closing,
relaunch and update cleanup show one **Closing AI Project Studio** screen and
wait for confirmed backend shutdown. `app/desktop-lifecycle.tsx` owns the UI
side. When a hung backend blocks that, **Force restart**
(`lib/force-restart.ts` → `window.desktop.forceRestart()`; the main process
shows the confirmation) is offered in Settings ▸ System & health (danger
button, also in the embedded card), on the connection banner while the backend
is down or stopped, and as the **Force Restart App** palette command — all
hidden outside the desktop shell. Notifications use
`window.desktop.notifications` through `lib/notification-os.ts`: native
notifications while the window is unfocused/minimized (per settings), clicking
one restores the window and opens the entry's target (or the centre); the
unread count becomes the dock/taskbar badge; update downloads drive the taskbar
progress bar. All of it is a no-op in a browser. See [development.md](development.md) and
[desktop-regression.md](desktop-regression.md).

## Testing

The UI has a **100% coverage gate** (`ui/vite.config.ts` → `test.coverage`):

- Provider `v8`; thresholds lines/functions/branches/statements = **100**.
- `include: ['src/**/*.{ts,tsx}']` — every non-test UI source file.
- Excluded only: test files, `src/test-setup.ts`, `src/perf/**`,
  `src/main.tsx`, `src/**/*.d.ts`, `src/agent-host/agent-ui-contract.ts`,
  `src/features/**/*-types.ts` (type-only modules).
- Environment `jsdom`, setup `src/test-setup.ts`. CI uses a 60 s test timeout
  and one retry; local runs use 5 s and no retry.

```bash
npm run test:coverage --workspace ui        # full gate (required before finishing)
npx vitest run src/lib/api.test.ts          # one file, from ui/
npm run perf --workspace ui                 # render budgets + bundle budget
npm run build                               # backend tsc + ui tsc/vite
```

Add tests next to the code (`*.test.ts(x)`). New type-only modules should be
named `*-types.ts` under `features/` to be excluded; anything with executable
code must be covered.

## Conventions

- Get the client with `useApi()` (`app/api-context.ts`); never construct a
  second client or call `fetch` directly from features.
- Load data with `useAsync` (respects `PageVisibility`) and keep the last good
  data on refresh failure with an explicit stale/error state and retry.
- Unknown values (billing, status, sizes) are shown as unavailable, never as
  zero or guessed.
- Destructive or remote actions (post comment, approve PR, delete, sign out)
  require explicit confirmation and are never automatically retried.
- Use the shared loaders (`components/loading.tsx`, `view-skeleton.tsx`):
  progress percentages only from completed/total steps; unknown durations stay
  indeterminate.
