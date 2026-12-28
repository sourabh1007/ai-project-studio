# Development guide

## Prerequisites
- **Node.js ≥ 24.20.0** for source development/builds; CI and runtime
  provisioning pin **24.20.0**. Packaged users do not need system Node.
- An eligible installed **Copilot**, **Claude Code v2**, or authorized optional
  **Agency** CLI. Installation requires explicit user consent; see [sessions](features/sessions.md).
- Desktop uses **Electron 44.9.3**, 64-bit only, and requires **macOS 13+**.
  Shipped installers target Windows x64 and macOS arm64/x64, not 32-bit systems.

## Install
```bash
npm install    # installs all workspaces
```

## Everyday scripts (run from repo root)
| Command | What it does |
| --- | --- |
| `npm run dev` | Backend (tsx watch) + UI (vite) with hot reload, in the browser. |
| `npm run desktop` | Build backend + UI, then launch the Electron shell. |
| `npm run desktop:dev` | Electron shell pointed at the dev server. |
| `npm run build` | `tsc` build of backend + `tsc`/`vite` build of UI. |
| `npm test` | Backend Vitest suite only (not the UI/native qualification gates). |
| `npm run test:coverage --workspace backend` | Backend test suite with the **100% coverage gate**. |
| `npm run test:coverage --workspace ui` | UI test suite with its **100% coverage gate**. |
| `npm run perf --workspace ui` | UI render-performance and bundle-size budgets (run after a UI build). |
| `npm run lint` | Backend typecheck (`tsc --noEmit`). |
| `npm run test:perf` | Build and run isolated backend performance/correctness workloads; never starts an AI provider. |
| `npm run test:desktop:harness` | Deterministic Electron lifecycle/preload/update/clipboard contract harness. |
| `npm run test:desktop:smoke` | Isolated packaged-shell smoke; requires a freshly staged/packed build. |

## Tools and CLI configuration

**Settings → Tools & CLIs** is the shared command inventory and editor. The
metadata-only `GET /tools/commands` endpoint references each module's namespace
and safe fields; it does not resolve executables, probe providers, inspect MCP
servers, authenticate or return server environments. The existing typed
`/config/:namespace` save/reset flow remains authoritative, with drafts,
validation and a restart-required notification. Add command metadata in
`backend/src/tools/command-catalog.ts` when adding an application-managed tool.

Executable paths and optional argv stay structured. Session identities, auth
stdin, protocol/JSON arguments, destructive-operation guards and installer
package identities are not general shell templates. Provider schemas validate
required operation prefixes and reserved flags. MCP command/argument definitions
remain in their existing provider-owned MCP editor, linked from this page; no
native server environment or credential is exported. User-entered terminal and
per-automation commands keep their own owners. Internal Node/worker, extraction,
resource-sampling and lifecycle helpers are inventoried read-only.

Git (`git.executable`), GitHub CLI (`githubCli.executable`) and desktop Node
(`desktopRuntime.nodeExecutable`, empty for automatic provisioning) have one
persisted owner each: `<dataDir>/config-overrides/<namespace>.json`. These
namespaces use that file instead of a competing SQLite copy. Desktop reads the
same records before provisioning; the backend routes normal config edits to
them. Restart the **desktop** to apply runtime changes. Legacy `CW_GIT_BIN`,
`CW_GH_BIN` and `CW_NODE_BIN` overrides still win over namespaced environment
variables and persisted settings. `CW_NODE_BIN_OVERRIDE` is an internal relaunch
marker preserving the original legacy override, not an additional user setting.
Managed runtime resolution never becomes a new user override on relaunch.

## Testing

- Framework: **Vitest** in `backend/` and `ui/`.
- **Backend coverage is 100%** (lines/branches/functions/statements; see
  `backend/vitest.config.ts`). The script uses a single fork
  (`--poolOptions.forks.singleFork=true`); use the workspace script for the
  authoritative gate. Excluded IO adapters and native behavior still need their
  own contract/native qualification.
- **Run ad-hoc backend Vitest inside `backend/`.** Its config provides the
  `node:sqlite` shim; running Vitest with the backend config from the repo root
  fails to load sqlite. (`npm run … --workspace backend` already runs there.)
  ```bash
  cd backend
  npx vitest run src/terminal/terminal-manager.test.ts   # one file
  npx vitest run --coverage                               # full gate
  ```
- **UI coverage is 100%** for every non-test `src/**/*.{ts,tsx}` file (see
  `ui/vite.config.ts`): the app shell, `src/lib`, `src/hooks`, `src/app`,
  `src/agent-host`, `src/agents`, `src/components` and every `src/features`
  directory. Exclusions, each commented in the config: test files/setup and
  `src/perf`; the `src/main.tsx` bootstrap; type-only modules (`*.d.ts`,
  `agent-ui-contract.ts`, `src/features/**/*-types.ts`). The xterm console
  (`src/components/terminal-view.tsx`) is gated too, tested against faked
  xterm/WebGL/WebSocket objects. Prefer simplifying an unreachable branch over
  `/* v8 ignore */`; reserve ignore comments for environment-only branches.
  On CI only, UI tests get longer async timeouts and one retry for timing
  flakes; fix any test that needs the retry locally.
- The UI test setup binds storage to jsdom's window so Node's native Web
  Storage does not shadow `localStorage`/`sessionStorage`; storage is cleared
  between tests.
- **UI performance budgets** (`npm run build --workspace ui`, then
  `npm run perf --workspace ui`; also run by the performance workflow on all
  four OSes):
  - `ui/scripts/check-bundle-budget.mjs` measures only assets reachable from
    `dist/index.html` and fails when the initial JS (entry + preloaded chunks),
    total non-mermaid JS, CSS or the largest lazy chunk exceeds its budget; the
    lazily imported mermaid graph has its own budget. Budgets are raw bytes
    ~10% above the measured sizes recorded next to each; raise them
    deliberately.
  - `ui/src/perf/*.perf.test.tsx` (`ui/vitest.perf.config.ts`, not part of the
    coverage gate) times mounting and updating heavy views — a 1,000-entry
    active-session list, a 5,000-line live transcript, settings search over
    ~4,800 settings and a review board with 400 findings — against budgets that
    are tripled when `CI` is set.
- **AI evals** ([evals.md](evals.md)): the backend gate replays labelled
  recorded outputs through each feature's production prompt builder and parser.
  `npm run eval --workspace backend` prints the replay report;
  `npm run eval:live --workspace backend -- --provider <id>` runs the cases
  against a real CLI on demand (never in PR CI).
- **Desktop shell**: `npm run test:desktop:harness` (in CI) and
  `npm run test:desktop:smoke` (needs a freshly staged/packed build) — see
  [desktop regression](desktop-regression.md).

### Backend performance regression gate

Run `npm run test:perf` from the repository root. This builds the backend,
self-tests the measurement/gating code, then mounts the production summary
controller in an isolated loopback HTTP fixture with real SQLite databases and
native history/summary workers. It does **not** import `main.ts`, launch the
desktop, authenticate, or start a provider. (`backend/scripts/soak.mjs` is
separate: it exercises real provider processes and is not part of this gate.)

The fixed workload has 300 hierarchical features, 2,400 sessions and 19,200
usage turns, plus an 8 MiB history log. Three mixed rounds run eight summaries
and four history scans each, while unrelated HTTP probes measure responsiveness.
The same workload submits 3,000 records to the real log-writer thread and checks
ordered, exactly-once persistence across rotated files, credential-field
redaction, file-size/retention bounds and confirmed shutdown. A separate native
writer receives an intentionally invalid directory to verify that disk failure
reports unconfirmed persistence instead of success while still confirming exit.
The first summary includes worker startup; later measurements repeat the workload
against warmed files, not a purported cold disk cache. Checks also cover committed
usage freshness, feature reparenting, cancellation recovery, explicit overload
rejection, worker-failure recovery and exact accounting. Queue and worker peaks,
latency percentiles, event-loop delay, RSS, retained heap growth and throughput
are written to `backend/coverage/performance/results.json`, including failures.

`backend/scripts/performance-budgets.json` sets the CI ceilings: first summary
2 s, mixed rounds 10 s, loaded HTTP p95 100 ms, event-loop p99 100 ms, retained
heap growth 32 MiB, and a 2 s p95 for repeated summaries and history scans. Log
burst enqueue and flush ceilings are 100 ms and 5 s (flush time is background,
not API-thread blocking). These are regression guardrails, not capacity claims.
Revisit them using collected artifacts; never weaken a failed data-integrity
check.

The large-paste scenario sends a real 4 MiB UTF-8 body through the production
Express body admission, attachment controller/service and asynchronous filesystem
adapter. It verifies exact persisted bytes while probing unrelated HTTP requests.
Budgets are 2 seconds end-to-end, 100 ms health p95 and 100 ms event-loop p99.
The fixture uses no CLI and deletes only its own temporary directory. Renderer
regressions separately verify that oversized paste content never reaches xterm
or PTY input, terminal query replies continue during the input pause, and input
queue byte/frame bounds and prefix-only encoding prevent quadratic work.

For measurement without the quantitative gate, build first and run
`node --expose-gc backend/scripts/performance.mjs --baseline --output=<path>`.
This still checks correctness and reports `baseline-only`, never `pass`.
The separate performance workflow runs on Linux, Windows, macOS Apple Silicon
and Intel, retaining JSON artifacts for 14 days. The same job then builds the UI
and runs `npm run perf --workspace ui` (bundle-size and render budgets; see
Testing below). Local Windows results are not
proof that those other platform jobs have run.

### Durable create operations and deletion

Feature creation, terminal-session creation and agent attachment accept an
`Idempotency-Key` header. Reuse an opaque key only for retries of the same logical
intent and payload, not for independent creations. The resource and replay
response are committed in the same synchronous SQLite unit of work; resolver
awaits stay outside the transaction. Repeating a completed operation returns its
original response, including after process restart. It is a replay snapshot, not
a fresh read of a resource that may since have changed or been deleted.

Different input under one key returns 409 `operation_key_conflict`. A surviving
pending record permits repeating only read-only preparation. The final,
outermost transaction rechecks the key and hash: it replays a concurrent winner,
or writes the resource and completion together once. A missing or replaced
reservation returns 409 `operation_pending` without writing. Nested commits
are refused rather than acknowledged before an outer transaction can roll back.
A confirmed rollback permits retry with the same key. An unconfirmed transaction
poisons that unit of work. The composition root closes the shared native
database handle, invalidating already prepared readers and writers, and the
HTTP admission guard returns 503 `database_restart_required` for non-diagnostic
API routes. `GET /health` and the separately mounted shutdown endpoint remain
reachable. Diagnostics expose the restart requirement, confirmed connection
closure and close failures; an unsuccessful native close is explicitly
unconfirmed, not reported as safe. Direct unit-of-work clients reject further
operations with `operation_connection_unhealthy`. Restart is required; the
backend does not automatically restart itself or any AI provider.
Requests without a key get no retry protection.

The `clientOperations` config fixes the header to `idempotency-key` for protocol
compatibility, and owns key length (128 by default, minimum 64), succeeded
replay retention (24 hours), record cap (10,000) and pruning batch (500).
Unresolved records are never pruned to fit capacity; a full store returns 503
`operation_capacity` rather than guessing that a create failed. This protection
is bounded, not a forever guarantee after succeeded keys expire. Resolve an
unknown outcome before deliberately starting a new intent.

Session purge retains usage and removes its live billing/session rows in one
unit of work. An intermediate repository failure rolls the synchronous changes
back together, preventing double-counted live-plus-retained totals. External
quiescence and cleanup remain outside that transaction.

### Non-blocking file logging

File logging defaults to a dedicated writer thread while console delivery stays
independent. The `logging` config owns the bounded queue (4,096 records / 8 MiB),
batch size (256), flush interval (50 ms), acknowledgement deadline (5 seconds)
and restart budget (3). Existing daily rotation, size, retention and bounded
record formatting still apply. The generic worker termination deadline is
`backgroundWork.terminateTimeoutMs` (5 seconds).

Unacknowledged writes are counted as **unconfirmed**, never blindly replayed.
A writer whose physical exit is unconfirmed quarantines that file: no
replacement or synchronous fallback touches it until exit is proved. Rejected,
overflowed, serialization-failed and unavailable records have explicit counters;
overflow also emits a marker when capacity returns. A confirmed-dead writer may
use a synchronous degraded fallback, so that exceptional mode can block the API
and is not advertised as normal async delivery. A failed disk write never
increments the confirmed fallback-written count.

The resources/health payload exposes queue state and counters plus sink/file
failure reports and failed last-resort diagnostic writes. Sink failures do not
escape into application callers or starve sibling sinks. Shutdown drains and
confirms workers within deadlines; an unconfirmed drain is reported as failure,
not clean shutdown. These mechanisms surface disk exhaustion or broken output
channels; they cannot guarantee log persistence when storage is unavailable.
`flush()` reports accepted-record persistence; `close()` independently reports
physical worker exit. Historical write failures keep `persistenceConfirmed`
false, but do not prevent shutdown forever once the worker has truly exited.

### Resource monitoring and safe cleanup

`GET /resources` (under the configured API base path) returns cached app process
and storage measurements; independent host pressure remains in `GET /health`.
The wire shape mirrors `ui/src/features/resources/resource-types.ts`.
App CPU is the sum of process CPU-time
deltas divided by elapsed time **and the host logical CPU count** (100% means
the whole host). New processes need two samples; partial app CPU totals are
reported as null, while measured per-process rows remain available.
Process identity includes PID and creation time. The desktop
passes its PID to include main, renderer, GPU/utility and backend/CLI descendants.
Windows is currently supported for process-tree sampling; other platforms report
it unavailable without hiding the independent host-pressure measurements.
Memory is summed working set/RSS, not private committed memory: shared pages can
appear in multiple processes. Neither metric represents host pressure.

`POST /resources/storage/refresh` starts one coalesced, bounded background scan
and immediately returns the same snapshot shape with `storage.status: "scanning"`;
GET requests never walk the filesystem or spawn process probes. The `resources`
config namespace controls sample interval, stale windows, process timeout, and
storage scan scheduling. `processSamplingEnabled` defaults to true; disabling
it skips app process-tree/CIM sampling but leaves independent host pressure
available. `scanTimeoutMs` bounds discovery/cleanup operations, not the complete
resumable traversal; `maxScanEntries` caps cleanup entries and the hardlink
identity index, not the number of files an inventory may contain.
Directory traversal keeps resumable per-root
cursors and rotates after at most 64 entries or 25ms of cooperative work, yielding
the event loop between slices. Refreshes coalesce with the
ongoing scan rather than resetting its progress. `maxScanDurationMs` bounds the
whole inventory (default **300,000 ms**); expiry preserves measured bytes and
marks unfinished paths partial instead of claiming complete totals. Traversal
also stops on cancellation/shutdown; root count (256), depth (128) and the
hardlink identity index (`maxScanEntries`) bound retained state. Scans expose progress, timestamps, nullable sizes,
per-path errors, volume capacity/free/available bytes, and incomplete results.
Sizes are logical file bytes, not allocated blocks. Scoped app data/install,
managed worktree, provider, cache and log roots are de-duplicated across categories
and hardlinks; junctions/symlinks are skipped and recorded as expected exclusions,
not fabricated scan failures. Duplicate normalized roots likewise do not add
errors. The desktop supplies scoped runtime roots for Electron, backend/UI
builds and dependencies, without scanning the entire repository or profile.
Provider files may be shared by
other apps and are not evidence of exclusive Studio ownership.

`POST /resources/cleanup` accepts **only** `{ "category": "logs" | "cache" }`,
never caller-supplied paths. Logs cleanup removes only configured managed log
filenames in a dedicated app-data log directory, older than both backend startup
and its startup UTC day; links, changed files, current logs, foreign files and
subdirectories are preserved. Cleanup immediately returns a `ResourceCleanup`
job; progress and completion are available in `GET /resources`'s `cleanups`
array. Cleanup cancels an active inventory scan rather than waiting indefinitely
behind it; duplicate requests coalesce, and busy/unsupported requests return
explicit failed jobs. History retains at
most ten jobs. No HTTP handler waits for deletion or scanning. Live Electron cache cleanup is unsupported:
its caches may be in use, so no raw recursive deletion is attempted. Worktrees,
provider installs, sessions, databases, config, prompts and the user's shared
checkout are never removed by these endpoints. No cleanup runs automatically.

The desktop bridge separately offers `desktopBridge()?.clearHttpCache()` after
explicit UI confirmation. It invokes Electron `session.defaultSession.clearCache()`
only, coalesces concurrent requests, and returns `{status, scope:
"electron-http-cache", completedAt, error}`. It accepts no paths/options and
requires a trusted top-level sender. This is **Electron HTTP cache only**, not
provider caches, code caches, cookies, authentication, storage or session history.
No reclaimed-byte estimate is fabricated. When the desktop bridge does not
expose this capability, show it as unavailable.

Managed-worktree removal separately checks live terminals/running sessions,
queued application producer scopes, and unfinished or physically unconfirmed
metasessions. Primary checkouts are always protected. When a producer has not
published an exact checkout, removal conservatively protects its repository's
managed worktree directory; retry after that producer finishes. Deletion
callbacks do not count as producers, avoiding self-blocking teardown.

### Runtime rules for backend changes

These keep the API thread and the machine responsive. The full list with file
paths is in [backend-modules.md › Runtime invariants](backend-modules.md#runtime-invariants).

- **CLI discovery is cached and prewarmed.** A PATH × PATHEXT scan is hundreds
  of synchronous `existsSync` calls. `main.ts` routes all discovery through
  `kernel/cached-exists.ts` (15 s TTL, cleared around CLI installs); expired
  entries are served while an async `fs/promises` re-check runs. Never-seen
  candidates are probed asynchronously by `prewarmCliDiscovery` at startup,
  after PATH changes and installs, and awaited by the CLI install-status routes
  before their synchronous read; PTY spawns resolve through the same cache. Use
  `resolveCliExecutable`/`cliExists`; never add a synchronous filesystem scan to
  a request path.
- **MCP/skill usage capture is resumable and live-first.** `mcp-usage/mcp-log-capture.ts`
  persists a checkpoint per CLI session log in `usage.mcp_log_checkpoints`
  (byte offset, file identity/size/mtime, `complete`, `partial_reported`). Each
  tick (`mcpUsage.pollIntervalMs`, 1.5 s) reads only live sources (running
  sessions, open warm operations; up to `sourcesPerTick` 8 ×
  `bytesPerSource` 256 KiB) and yields to the event loop between sources. Ended
  sources are drained once and marked complete at end of file; the pending
  backlog is scanned only at startup, while it has more pages, when a live
  source ends, and on the completed-source sweep, which `stat`s
  `completedSweepPerTick` (64) completed logs per tick every
  `completedSweepIntervalMs` (10 min) and reopens any that grew or were
  replaced. A restart therefore re-parses nothing already complete; replays
  stay idempotent through durable call identities. "MCP usage log capture is
  partial" is warned once per source ever, then logged at debug.
- **Repeatedly failing background jobs back off.** `background-jobs-service.ts`
  doubles the retry delay for each consecutive identical failure (from the
  job's `intervalMs`, or `backoffMs` for subsystem-driven jobs such as
  `credential-refresh` and `quota-probes`) up to `backgroundJobs.maxBackoffMs`
  (6 h). The first failure is logged in full, repeats as
  "Background job still failing" with `failures` and `nextRetryAt`. While
  backing off, opted-in tracked work is skipped with `BackgroundJobBackoffError`.
  Success, any configuration override change, or (for quota probes) a
  metasession provider change resets the streak. `GET /background-jobs`
  exposes `failures`, `retryAt`, `nextRunAt` and an actionable `lastError`.
- **List endpoints are bounded or justified.** `GET /planner/tasks` accepts
  optional `from`/`to` (`YYYY-MM-DD`, inclusive) and `limit`; it returns newest
  first. A bounded request (any of `from`/`to`/`limit`) never returns more than
  `planner.maxListLimit` (5,000, also the default); an unbounded request returns
  every task so the Planner's backlog and old undated work are never hidden.
  Planner summaries list only their scope's date range.
  `GET /features` and `GET /repos` return the whole (small) catalog because the
  explorer and pickers build trees from it; each is one indexed query. Live
  session lookups use `SessionRepo.listByStatus` (index
  `sessions(status, provider)`), workspace stats use `countVisible`, and the
  Review Board queue reads a partial index instead of parsing every review.
  `GET /usage/summary` aggregates usage and usage-less sessions per tree node in
  SQL (in a worker), so it never materializes sessions or usage rows. Back new
  `WHERE`/`ORDER BY` columns with an index and assert it with
  `EXPLAIN QUERY PLAN` in the repo test.
- **No synchronous child processes or recursive deletes** on request paths:
  use async spawns and `fs/promises.rm`, never `execSync`/`spawnSync`/`rmSync`.
- **Kill trees before parents.** Cold CLI runs call
  `killProcessTree(..., true)`; killing the `agency` wrapper first orphans its
  `copilot` and MCP descendants because `taskkill /T` can no longer find them.
- **Headless CLIs run at below-normal priority** (`lowerProcessPriority`);
  children they start inherit it on Windows. Interactive terminals keep normal
  priority.
- **Tool-free warm workers** disable every MCP server the inventory reports
  (including Agency's `[mcps.builtins]`), and the warm pool waits for that
  inventory (bounded by `mcp.discoveryTimeoutMs`) before starting workers
  ([metasessions](metasessions.md#tool-free-workers)).
- **Re-warm only the lane with demand.** `resourceOptimizer.demand(lane)`
  restores released idle workers for that lane only.
- **Process sampling is demand-driven.** App process sampling (PowerShell/CIM on
  Windows) follows `resources.sampleIntervalMs` only while a client read
  `/resources` within the last three intervals, otherwise once a minute
  (`shouldSampleProcesses`); a returning reader triggers an immediate sample.

### Browser connection budget (UI)

Chromium allows 6 HTTP/1.1 connections per origin, and a request waiting for a
socket would burn its timeout before being sent. The UI therefore keeps one
shared SSE, a long-request lane, a bounded interactive read lane plus a
separate slow lane for status/inspection reads (both with timeouts that start
at dispatch), shared in-flight GETs (cleared by any write), polls paused while
the window or their kept-alive view is hidden (intervals clamped to ≥ 1 s)
and per-feature session refetch. Rules and files:
[ui-guide.md › Connection budget](ui-guide.md#connection-budget-and-live-data-do-not-break).
Frequent pollers use `/meta/pools?view=summary`, which omits per-session turn
history.

### Non-blocking background work

Use `kernel/background-work-runner.ts` for CPU-intensive operations and keep
native worker creation in an IO adapter. Declaring a handler `async` does not
prevent synchronous parsing or regular-expression backtracking from blocking
every API on that process.

The `backgroundWork` config bounds active workers (default **1**), queued work
(**16**), total queue-plus-execution deadline (**60 seconds**) and per-worker
old-generation heap (**256 MB**, not a total-process memory cap).
Cancel replaced/deleted jobs; release slots only after worker termination.
Queue saturation and deadlines fail the affected job with actionable messages.
Send real phase/progress events, throttled before persistence, rather than
invented percentages. Keep interactive requests outside the CPU queue.

Every runner that spawns a worker isolate (review/session graphs, usage
summary, document text, project scans, live-prompt scans, Claude history) also
passes the process-wide `kernel/worker-admission.ts` gate wired in `main.ts`.
It caps live isolates across all runners (`backgroundWork.maxConcurrentWorkers`,
default **3**) and refuses to start one when measured free system memory is
below the shared `processAdmission.minFreeMemoryMb` reserve (see
[backend-modules.md](backend-modules.md#shared-headless-process-admission)). V8
aborts the whole backend, uncatchably, when it cannot allocate a new isolate. A
refused job instead fails with a retryable message and logs
`Worker start refused: low free memory`. `kernel/stall-detector.ts` logs
`Event loop stalled` with the blocked duration, heap, free memory and worker
stats whenever the API thread was blocked for 2 seconds or more. It can only
log after the block ends, so `kernel/loop-watchdog-worker-adapter.ts` also
watches a shared-memory heartbeat from a worker thread (`loopWatchdog` config):

- Blocked for `reportAfterMs` (default **10 s**): it appends
  `Event loop blocked` straight to the day's log file with the main thread's
  JavaScript stack (captured through the inspector) and a trail of the last 48
  log messages and request starts/ends. A `null` stack means native code
  (synchronous I/O or an addon); the stack is then logged as
  `Event loop resumed from native code` when it returns. `Event loop recovered`
  follows a block that ends.
- Blocked for `terminateAfterMs` (default **120 s**, 0 = never): it logs
  `Terminating unresponsive backend` and kills the process, so the desktop's
  crash supervision restarts a working backend instead of the window failing
  every request with "Failed to fetch".
- It is off while a debugger is attached. Investigate a reported stack; never
  raise the limits to hide it.

Regression tests exercise two deliberately stuck CPU workers while health and
session endpoints remain responsive. New expensive features should add the same
isolation/deadline/cancellation checks; never mask stalls by increasing HTTP
timeouts.

## Frozen packaged runtime

After building, `npm run stage --workspace desktop` copies the compiled backend,
UI and documentation into `desktop/build`. The backend staging directory also
retains the committed root lockfile byte-for-byte and each workspace manifest,
so dependency installation uses the same resolution graph as repository CI:

```powershell
Set-Location desktop\build\backend
npm ci --omit=dev --workspace backend --include-workspace-root=false --no-audit --no-fund
```

Do not substitute `npm install` or regenerate a standalone backend lockfile
during packaging. Update dependencies and the committed workspace lockfile in
the source tree first. The staged root manifest adds `type: module` so the
existing `dist/main.js` entrypoint keeps its ESM semantics; runtime dependency
versions still come exclusively from the committed lock graph.

The desktop harness checks staging and ESM execution. An offline installation
with scripts disabled can check graph consistency, but **does not qualify native
dependencies or the packaged application**. Release installation enables lifecycle
scripts; native/installer and supported-platform qualification remain separate.

## Native dependency installation

CI and installer builds use Node.js 24.20.0 and Node-24-compatible GitHub
Actions.

Root/backend engines require **Node.js ≥ 24.20.0**; use the pinned CI version for
reproducible builds. The desktop provisions the backend runtime independently of
system Node. Explicit desktop runtime overrides must also meet **24.20.0**.
Startup probes of Node, Git and `gh` run asynchronously so a slow first run
(for example a macOS Gatekeeper scan) never freezes the splash.

On macOS and Linux the desktop recovers the user's login-shell `PATH` before
provisioning (`desktop/shell-path.cjs`; one `$SHELL -ilc` read bounded to 4 s,
plus Homebrew, `/usr/local/bin`, `~/.local/bin` and `~/.npm-global/bin`).
Finder/Dock launches otherwise inherit launchd's minimal `PATH`, hiding
installed CLIs from the backend.

On macOS, the backend's installation hook restores executable permission on
`node-pty`'s native spawn helper (the 1.1.0 npm tarball ships it as `0644`).
Runtime staging includes the hook so both workspace installs and the packaged
backend's production dependency install apply the same repair.

## Code signing

Installers are built by the **Release prerelease** workflow (`.github/workflows/release.yml`) when you push a `v*` tag or dispatch it manually. Verification includes Windows, macOS, and Linux; both shipped installer platforms depend on the complete verification matrix. Manual dispatch retains internal candidates only. A tag push publishes the exact candidate installers as an explicitly **unqualified GitHub prerelease** after every verification and build job succeeds. Signing depends on the configured service; publication is never proof of qualification. Only the publication job has repository write permission; it checks artifact hashes and provenance, uploads through a draft, and never marks the prerelease latest.

Ordinary CI and release verification run on native Apple Silicon (`macos-15`)
and Intel (`macos-15-intel`) runners in addition to Windows and Linux. Release
builds produce separate `arm64` and `x64` Mac installers on matching native hosts,
so staged native dependencies are not accidentally copied from another architecture.

Each artifact bundle includes `candidate-<platform>-<arch>.json` (`desktop/scripts/release-candidate.cjs`) with the exact source SHA, platform/architecture, CI run/attempt, staged-lock hash, and artifact hashes and sizes. The release build job records `qualification: "passed"` (the exact commit passed the full verify matrix), which is what the in-app updater requires; `signatureVerification` and `packagedRuntimeVerification` stay `pending`, and the channel stays `internal`. The recorded Node version/ABI describes the **build host**, not the packaged runtime.

The publication job keeps Windows and both Mac architecture downloads in separate directories so shared filenames (e.g. `builder-debug.yml`) cannot overwrite each other before each manifest is verified. It publishes the `.exe`, `.dmg`, macOS update `.zip` and `candidate-*.json` files; blockmaps, `.yml` feeds and diagnostics remain internal artifacts.

**Channel policy:** unsigned or not fully qualified builds are distributed only as explicitly labeled prereleases, never stable releases. Production promotion requires signature verification (Windows signing; macOS Developer ID signing and notarization), packaged/native and upgrade/restore evidence for every shipped platform, tied to these exact artifact hashes. Promote the qualified bytes without rebuilding; a changed artifact invalidates its qualification. There is no automatic stable promotion path.

### Windows — Azure Trusted Signing
Signed automatically **when all signing settings are configured**. If every setting is absent, the workflow may emit an explicitly unsigned internal candidate; partial configuration fails rather than silently falling back to unsigned output. A configured signing build is not itself signature-verification evidence. electron-builder's native `win.azureSignOptions` support installs the `TrustedSigning` PowerShell module on the runner and signs packaged executables — no certificate files or hardware tokens required.

One-time setup:
1. In Azure, create a **Trusted Signing account** + a **certificate profile**, and complete identity validation.
2. Create a **Microsoft Entra ID app registration** (service principal) and grant it the **Trusted Signing Certificate Profile Signer** role on the account.
3. Add these **GitHub Actions secrets** (Settings → Secrets and variables → Actions):

   | Secret | Example / meaning |
   | --- | --- |
   | `AZURE_TENANT_ID` | Entra tenant (directory) ID |
   | `AZURE_CLIENT_ID` | Service-principal application ID |
   | `AZURE_CLIENT_SECRET` | Service-principal client secret |
   | `AZURE_CODE_SIGNING_ENDPOINT` | Region endpoint, e.g. `https://eus.codesigning.azure.net` |
   | `AZURE_CODE_SIGNING_ACCOUNT` | Trusted Signing account name |
   | `AZURE_CODE_SIGNING_PROFILE` | Certificate profile name |

The first three authenticate via `azure.identity` `EnvironmentCredential`; the last three are injected as `-c.win.azureSignOptions.*` overrides at build time, so nothing is hardcoded in `electron-builder.yml`.

> SmartScreen reputation for Trusted Signing certs builds over time/downloads; a brand-new certificate profile may still warn on the first few installs even though the publisher is shown as verified.

### Windows — SignPath Foundation (free, open source)
A **free**, Windows-trusted alternative to Azure Trusted Signing for public open-source projects, via the [SignPath Foundation](https://signpath.org/). The private key never touches CI: the workflow uploads the unsigned `.exe`, SignPath signs it in a managed cloud workflow, and the signed `.exe` is written back into `desktop/release/` **before** the provenance hash is recorded. Both required SignPath secrets must be present; partial configuration fails closed. With no SignPath settings, Windows uses fully configured Azure signing or the explicitly unsigned candidate path. Configuring both signing services fails; pick one.

One-time setup:
1. Apply to the **SignPath Foundation** open-source program and have them create (or link) a SignPath organization for this repo. The certificate is issued to *"SignPath Foundation"*, so that's the publisher Windows shows — a real OV signature that clears the "Unknown Publisher" block.
2. In SignPath, create a **project** and configure its slugs to match the workflow:

   | Workflow input | Value (must match SignPath project) |
   | --- | --- |
   | `project-slug` | `ai-project-studio` |
   | `signing-policy-slug` | `release-signing` |
   | `artifact-configuration-slug` | `windows-exe` |

   (Adjust the three literals in `release.yml` if your SignPath project uses different slugs.)
3. Add these **GitHub Actions secrets**:

   | Secret | Meaning |
   | --- | --- |
   | `SIGNPATH_ORGANIZATION_ID` | SignPath organization GUID (also the enable flag) |
   | `SIGNPATH_API_TOKEN` | SignPath CI user API token |

> The **first** signing request for a new policy may require a one-time manual approval in the SignPath UI; with `wait-for-completion: true` the job blocks until it's approved (or times out). Approve it once and subsequent releases are automatic.

### macOS — ad-hoc (free, default) or Developer ID + notarization (paid)
The free default is an **ad-hoc signature** (`mac.identity: '-'`): Apple Silicon does not report the download as "damaged", but it is un-notarized, so Gatekeeper shows the "unidentified developer" prompt (cleared with `xattr -dr com.apple.quarantine …`). This path is **not eligible for production promotion**.

The workflow also supports **Developer ID signing + Apple notarization**. This
requires paid Apple Developer Program membership. All five Apple secrets must
be present; partial configuration **fails closed**, rather than silently using
ad-hoc signing. A normal macOS first-launch confirmation can still appear:

   | Secret | Meaning |
   | --- | --- |
   | `APPLE_CSC_LINK` | Base64 of the **Developer ID Application** `.p12` (`base64 -i cert.p12`) |
   | `APPLE_CSC_KEY_PASSWORD` | Password for that `.p12` |
   | `APPLE_ID` | Apple ID email used for notarization |
   | `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for that Apple ID |
   | `APPLE_TEAM_ID` | Apple Developer Team ID |

When set, the macOS build overrides the ad-hoc identity with the imported Developer ID, enables Hardened Runtime, signs the DMG, and submits to Apple's notary service via `notarytool`. The configured workflow verifies native signing/Gatekeeper/notarization evidence with `codesign`, `spctl` and stapling checks. These are workflow requirements, not a claim that signing was run locally. Production promotion still requires the resulting exact-artifact evidence and native install/upgrade qualification; bypassing Gatekeeper is not qualification.

## Auto-update
The desktop uses a **custom GitHub Releases updater** in
`desktop/update-manager.cjs`, not `electron-updater` feeds. The renderer uses
`window.desktop.updates`, `ui/src/hooks/use-app-updates.ts` and
`ui/src/lib/update-state.ts`; surfaces are the top banner
(`features/updates/update-banner.tsx`) and **Settings ▸ About ▸ Software
updates** (`features/updates/software-update-section.tsx`).

**Flow**
- Packaged apps check shortly after launch and every 4 hours (the Releases list,
  so prereleases are found). The app notifies first; downloading and installing
  always need the user's click. Source builds support only an explicit check and
  open the release page.
- **In place on Windows and macOS.** A release installs in place when it has the
  exact artifact for this platform/architecture and its `candidate-<platform>-<arch>.json`
  manifest with `qualification: "passed"`, and the download matches the
  manifest's SHA-256 and size (checked after download and again right before
  install). Then the backend is stopped and:
  - **Windows:** the NSIS installer (`AI-Project-Studio-<v>-win-<arch>.exe`)
    runs silently (`/S --force-run`) and relaunches the app.
  - **macOS:** the zipped bundle (`AI-Project-Studio-<v>-mac-<arch>.zip`) is
    unpacked with `ditto` *before* anything stops; after the app quits a
    detached script swaps the `.app`, clears quarantine and relaunches. If the
    swap fails the previous bundle is restored. The bundle's folder must be
    writable (Applications usually is); otherwise the update is guided.
- Anything unverifiable (missing asset or manifest, `pending` qualification,
  checksum mismatch, rate-limited discovery via the public feed, unwritable
  macOS bundle) leaves the app running and offers the release page, with the
  reason in the banner and Settings.
- Leftover downloads in `<userData>/updates` are deleted on the next start.

**Trust**
- `desktop/package.json` `updateTrust` is packaged with the app; a downloaded
  manifest can never supply trust pins. `requireAuthenticode: false` (current)
  trusts the release's manifest over HTTPS from this repository plus the exact
  SHA-256/size. When a signing certificate exists, set
  `requireAuthenticode: true` and pin `signerThumbprints`/`signerSubjects`;
  Windows installers then also need a valid Authenticode signature from a
  pinned signer (`signatureVerification: "passed"` in the manifest).
- Only `.github/workflows/release.yml`'s build job records
  `qualification: "passed"` (`RELEASE_QUALIFICATION=passed` →
  `desktop/scripts/release-candidate.cjs`), and that job runs only after the
  exact commit passed the verify matrix on all four runners. Local or ad-hoc
  candidates stay `pending` and never install in place.
- An app only gains a new trust policy by installing a release that contains
  it; older installs keep their packaged policy.

**Testing:** `node --test desktop/tests/update-manager.test.cjs
desktop/tests/release-candidate.test.cjs` covers selection, trust, checksum,
install handoff and fallbacks with injected IO. They do not exercise a live
download, a real installer or a real bundle swap.
## Desktop notifications and taskbar signals
- `desktop/os-notifications.cjs` performs the OS effects for the renderer's
  notification centre; Electron objects are injected so it is unit-tested.
  Wired in `desktop/main.cjs` (`registerNotificationIpc`) and exposed by the
  preload as `window.desktop.notifications` (typed in
  `ui/src/lib/desktop-bridge.ts`, used via `ui/src/lib/notification-os.ts`).
- **IPC** (every handler requires `isTrustedSender`):
  - `notifications:show` (invoke) — payload validated (id `[\w:.@-]{1,200}`,
    title ≤ 200 and body ≤ 1000 characters, control characters stripped).
    With `onlyWhenBackground` it is skipped while the main window is visible,
    unminimized and focused. Shown notifications stay referenced (≤ 20) so
    clicks survive GC; a repeated id replaces the previous one. Windows:
    critical ones use `timeoutType: 'never'`; Linux sets `urgency`.
    Clicking restores/shows/focuses the main window and sends
    `notifications:activate` `{ id }` to it; the renderer runs the entry's
    action or opens the centre.
  - `notifications:badge` (main window only) — unread count: macOS/Linux
    `app.setBadgeCount`; Windows a generated 16×16 red dot overlay
    (`setOverlayIcon`, no image asset) with an "N unread notifications"
    description, cleared at 0.
  - `notifications:attention` — macOS `app.dock.bounce` (critical or
    informational); elsewhere `flashFrame(true)` on an unfocused window until
    it is focused.
  - `notifications:progress` (main window only) — `setProgressBar` with a
    fraction in [0, 1] or `-1` to clear. Only update downloads report a
    determinate value; everything else clears it.
- The renderer decides routing (preferences, quiet hours, background state);
  the main process only validates and performs the effect. In a browser or an
  older shell without the namespace every call is a no-op.
- **Testing:** `desktop/tests/os-notifications.test.cjs` (validation,
  background gating, click focus/activation, badge/overlay, attention,
  progress, IPC sender rules) and `preload-integration.test.cjs`. Real OS
  toasts, badges and flashing are not exercised.
## Desktop shutdown, restart and force restart
- **Normal Quit / Restart / Update** stay cooperative: the desktop asks the
  backend to stop (IPC + HTTP) and proceeds only after it acknowledges cleanup
  and exits with code 0. Nothing is killed on this path.
- When that is not confirmed (a hung backend), the **Shutdown not confirmed**
  dialog keeps its explanation but offers **Force restart** (or **Force quit**
  for quit) and **Cancel**. An unconfirmed update only ever force-restarts; it
  never runs the installer afterwards. A hung backend at quit still gets
  **Force close**, which now ends the owned tree first.
- **Force restart / Force quit** (`forceTerminate` in `desktop/main.cjs`)
  bypasses the cooperative gate (`stoppingBackend`/`shutdownAction` cannot
  block it) and disables crash supervision first. After a native confirmation
  it ends the backend and every process it started (CLI terminals, warm
  metasession workers, MCP servers, the studio MCP bridge) plus leftovers from
  earlier runs; running terminal and unfinished AI work are lost. It re-lists
  for up to ~5 s, ends survivors individually, records a `force-restart` /
  `force-quit` entry (killed count, roots, survivors) in
  `<userData>/logs/desktop-supervisor.log`, then `app.relaunch(); app.exit(0)`
  (or just exits). Survivors are still named to the user. Entry points: Help ▸
  **Force Restart…** (main process, works with a frozen renderer), IPC
  `app:forceRestart` / `app:forceQuit` (trusted sender only;
  `window.desktop.forceRestart()`), Settings ▸ System & health, the connection
  banner and the command palette.
- **Owned-process ledger** (`desktop/process-ledger.cjs`,
  `desktop/force-restart.cjs`): right after backend start, when it is ready and
  every 90 s, one bounded async listing (Windows: a hidden `powershell
  -NoProfile` running `Get-CimInstance Win32_Process … | ConvertTo-Json`;
  POSIX: `ps -A -o pid=,ppid=,lstart=,args=`) records the backend's descendant
  tree in `<userData>/owned-processes.json` (`{ pid, ppid, name, createdAt,
  commandSnippet, launchId }`, written temp + rename, ≤ 400 entries). Entries
  from earlier launches stay until seen dead; a cooperatively confirmed
  shutdown forgets its own launch. Listing/ledger failures are logged, never
  fatal.
- **Targets and safety:** the current backend and its descendants; ledger
  entries whose PID **and** creation time still match (PID reuse never
  matches) plus their descendants; and *orphaned* processes (parent gone or
  younger than the child) whose command line references
  `<userData>/runtime/`, this build's `backend/dist/main.js` or its
  `studio-mcp-server.js`. A child counts as a descendant only if it started
  after its parent. Never selected: the desktop, its ancestors, its other
  children (renderer/GPU/utility helpers, the lister) or anything else — your
  own Copilot/Agency/Claude terminals survive even when they run the studio MCP
  bridge. Windows ends each root with `%SystemRoot%\System32\taskkill.exe /PID
  <root> /T /F` (process by process when a tree would reach a protected
  process); POSIX sends SIGKILL deepest first.
- **Clean start:** packaged/source launches (not `CW_DESKTOP_DEV`) reap ledger
  and signature leftovers before resolving the port and spawning the backend,
  so a hung earlier process cannot hold the port, SQLite databases or CLI
  locks. Bounded to 6 s (work continues in the background past that); a
  `startup-reap` entry is logged when something was found.
- **Testing:** `desktop/tests/process-ledger.test.cjs` (parsing, targeting,
  ledger, kill commands), `force-restart.test.cjs` (kill → verify → log
  ordering, reaping budget) and `shutdown.test.cjs` (dialogs, IPC, menu,
  supervision) use injected IO; no real process is listed or killed.

## Debugging the desktop app
- `npm run desktop` prints backend logs prefixed with `[backend]`, including the dynamic API port (`… API listening on http://127.0.0.1:<port>/api`).
- Verify the backend is up: `curl http://127.0.0.1:<port>/api/providers`.
- AI readiness waits for the selected CLI, not an unrelated CLI's pending
  checks. A failed readiness request shows its reason and **Refresh automation
  readiness** directly; an unknown status is not reported as missing CLI setup.
- Main and detached windows recover from renderer crashes without restarting the
  backend. Two consecutive automatic reloads are allowed; further crashes show a
  lightweight **Reload interface** page instead of looping. A healthy app load
  resets the budget after one minute. Unresponsive windows offer **Wait** or
  **Reload interface**; unsent input can be lost when reloading. Renderer exit
  reasons and recovery failures survive restart in the bounded
  `<userData>/logs/desktop-renderer.log`.
- Kill a stray Electron: find the PID (`Get-Process electron`) and `Stop-Process -Id <pid>`.

## Environment quirks
- **Windows/ConPTY:** node-pty doesn't search PATH/PATHEXT; `terminal/executable-resolver.ts` resolves executables. The Copilot CLI is a `.EXE` shim and **rejects a non-UUID `--session-id`** ("not a valid UUID").
- **PowerShell:** use `;` not `&&` before PS keywords; each command runs in a fresh process (no persisted cwd/env).
- Module config uses **`CW__<namespace>__<key>`** environment variables,
  validated by each module's schema. `CW_LOG_LEVEL` is a special legacy override,
  not the general naming pattern. Saved overrides are restart-gated unless the
  owning module explicitly provides a safe live operation.

## Commit & PR conventions
- Conventional-commit style subjects (`feat(scope):`, `fix(scope):`, `docs:`…).
- Include the repo's co-author/session commit trailers.
- Keep commits build- and test-green; CI runs build, both coverage gates and
  `test:desktop:harness` on its configured push/PR triggers.
