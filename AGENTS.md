# AGENTS.md — working agreement for this repo

Entry point for AI agents and new developers working on **AI Project Studio**.
Read it fully before changing anything, then follow the links into
[`docs/`](docs/) for detail. Docs describe current behavior only;
`docs/releases/*.md` are historical release notes, not a reference for how the
app works today.

## What this project is

An Electron desktop app that wraps AI coding CLIs (GitHub Copilot, optional
Agency, native Claude Code v2) in an IDE-style workspace organized as
**Repository → Feature → Session**. It adds provider-reported usage/cost (AIC)
analytics and AI features built on headless **metasessions**: summaries, skills,
the Task Tracker (view id `planner`), monitors, and attachable **agents** (Review Board, New Task, Bug
Bash). npm workspaces:

| Workspace | What it is |
| --- | --- |
| `backend/` | Express API + domain modules (TypeScript, **ports & adapters**). |
| `ui/` | React + Vite SPA. |
| `desktop/` | Electron shell: spawns the backend, loads the UI, owns auto-update. |

## Golden rules

1. **100% coverage gates.** Backend and every non-test UI source file are gated
   at 100% lines/branches/functions/statements (`backend/vitest.config.ts`,
   `ui/vite.config.ts`). Add tests for every behavior change; exclusions are
   explicit and limited to thin IO adapters / type-only files.
2. **Keep IO at the edges.** Domain logic is pure and tested against **ports**.
   Native/IO adapters (node-pty, `node:sqlite`, HTTP, fs, process spawning) stay
   thin; never put policy or parsing in them.
3. **Inject dependencies via `*Deps` objects**, wired only in
   `backend/src/main.ts` (the composition root). No singletons or globals.
4. **Each backend module owns its config**: `{ NAMESPACE, zodSchema, defaults }`
   in `<module>/config.ts`, registered in `main.ts`, overridable via
   `CW__<namespace>__<key>`. Never read `process.env` ad hoc.
5. **Stay provider-agnostic.** Copilot, Agency and Claude are adapters behind
   `IAIProvider`; add behavior through generic provider/registry hooks
   ([adding-a-provider.md](docs/adding-a-provider.md)).
6. **Keep the API event loop responsive.** CPU-heavy work goes in bounded,
   cancellable workers (`kernel/background-work-runner.ts`); `async` alone does
   not isolate CPU work. No synchronous `child_process` or filesystem scans on
   request paths. A block over 10 s is logged by the loop watchdog with the
   stuck stack (`Event loop blocked`); one over 120 s restarts the backend.
7. **Prefer editing existing files**; match surrounding style; comment only
   non-obvious intent.
8. **Commit trailers**: include the co-author/session trailers used in this
   repo's history.
9. **UI text, focus and announcements.** Size UI text with the `--fs-*`
   tokens: readable text is never below 12px (`--fs-meta`); `--fs-micro`
   (11px, semibold) is only for badges, pills, counts, kbd hints and eyebrow
   labels. Keyboard focus uses the shared `--focus-outline` on
   `:focus-visible`; never `outline: none` without an equivalent ring.
   Announce state changes (`role="status"`/`role="alert"`), not streaming
   text. See [docs/ui-guide.md](docs/ui-guide.md#accessibility).

## Architecture in one screen

```
Electron (desktop/main.cjs, update-manager.cjs)
   │ spawns backend, loads UI
   ▼
React UI (ui/) ◀── HTTP (read lane / long lane) · one shared SSE · terminal WS ──▶ Express API (backend/src/api)
                                                                                   │ controllers → domain services
   provider registry ─▶ Copilot / Agency / Claude adapters                         │
     ├─ terminal (node-pty): interactive CLI TUI per session                       │
     └─ meta: headless metasessions ─ owned ▸ recording ▸ pooled ─▶ warm ACP pools (IDE + agent) / cold runs
              all headless CLIs + MCP inspections pass one ProcessAdmission
   provider usage stores ─▶ usage tailer ─▶ credit ─▶ aggregation (revision-keyed cache) ─▶ API ─▶ UI
   persistence: node:sqlite workspace.db + ATTACHed usage/content/tasks/automations DBs
   kernel/: event bus, clock, ids, logger, typed errors, admission, lanes, workers
```

Live updates: domain events on the event bus (`usage.recorded`, `session.*`,
`meta.usage.updated`, …) are forwarded over SSE by `api/usage-stream.ts`.

Detail: [architecture](docs/architecture.md) ·
[backend modules](docs/backend-modules.md) ·
[metasessions](docs/metasessions.md) · [agents](docs/agents.md) ·
[UI guide](docs/ui-guide.md) · [development](docs/development.md) ·
[feature guides](docs/features/README.md).

## Where things live

| Area | Path |
| --- | --- |
| Composition root (all wiring) | `backend/src/main.ts` |
| HTTP route table / controllers | `backend/src/api/routes.ts`, `backend/src/api/*-controller.ts` |
| Provider contract + adapters | `backend/src/provider/` (`provider-contract.ts`, `copilot-adapter/`, `agency-adapter/`, `claude-adapter/`, `process-kernel/`) |
| Metasessions + warm pools | `backend/src/meta/` (`acp/`, `pooled-meta-runner.ts`, `agent-capacity.ts`) |
| Agent platform | `backend/src/agents/`, `ui/src/agent-host/`, `ui/src/agents/<id>/` |
| Persistence (schema + repos) | `backend/src/persistence/` (`db/schema.ts`, `*-repo.ts`) |
| Shared kernel | `backend/src/kernel/` |
| UI shell | `ui/src/App.tsx` — views: workspace, planner, skills, mcp, automations, usage, agents, settings |
| UI data layer | `ui/src/lib/` (`api.ts`, `usage-stream-source.ts`, `live-store.tsx`, `visible-interval.ts`), `ui/src/hooks/` |
| UI styles/tokens | `ui/src/styles/` |
| Desktop shell + updater | `desktop/main.cjs`, `desktop/update-manager.cjs`, `desktop/tests/` |
| CI / release | `.github/workflows/ci.yml`, `release.yml`, `performance.yml`, `evals.yml` |

## Build / test / run

Run from the repo root unless noted.

```bash
npm install                                  # once
npm run build                                # backend tsc + UI tsc/vite build
npm run lint                                 # backend typecheck (tsc --noEmit)
npm run test:coverage --workspace backend    # backend, 100% gate (npm runs it in backend/)
npm run test:coverage --workspace ui         # UI, 100% gate
npm run test:desktop:harness                 # Electron lifecycle/preload/update contract tests
npm run desktop                              # build + launch Electron
npm run dev                                  # backend + UI with hot reload (browser)
```

Iterate with a targeted test, then run the full gates. Run ad-hoc backend
Vitest commands **inside `backend/`** — its config provides the `node:sqlite`
shim (`cd backend; npx vitest run src/path/file.test.ts`). CI (`ci.yml`) runs
build, both coverage gates and the desktop harness on Linux, Windows and macOS
(arm64 + Intel). More scripts (perf, evals, smoke):
[development.md](docs/development.md#everyday-scripts-run-from-repo-root).

## Common tasks

- **API endpoint** → controller in `api/`, register in `api/routes.ts`
  (`ApiRoutesDeps` + `createApiRoutes`), wire deps in `main.ts`, test the
  controller. Long-running client calls must be added to
  `LONG_REQUEST_METHODS` in `ui/src/lib/api.ts`.
- **Domain module** → `<module>/` with `*-contract.ts` (ports/types), pure
  service, `config.ts` trio, repo port if it persists; wire in `main.ts`.
  Mirror `skills/` or `feature-tasks/`.
- **Provider** → implement `IAIProvider` under `provider/<tool>-adapter/`, pass
  the contract suite, register in `main.ts`
  ([adding-a-provider.md](docs/adding-a-provider.md)).
- **Feature agent** → engine module + `agents/<id>-agent.ts` definition +
  `api/<id>-controller.ts` + `ui/src/agents/<id>/<id>-module.tsx`, registered in
  `createAgentRegistry([...])` (`main.ts`) and `AGENT_MODULES`
  (`ui/src/agent-host/agent-registry.ts`) ([agents.md](docs/agents.md#adding-an-agent)).
- **AI prompt / parser change** → update the feature's eval cases and review
  the `__prompt-goldens__` snapshot diff from its `*.prompt-contract.test.ts`
  ([evals.md](docs/evals.md#prompt-contract-snapshots)).
- **Persisted shape** → `persistence/db/schema.ts` + the `*-repo.ts` and tests.
  New tables that feed usage rollups must be tracked by
  `persistence/usage-revision.ts`.
- **UI view/panel** → `ui/src/features/<area>/`; poll with
  `startVisibleInterval`, read live state with `useLiveSelector`.

## Do not break — runtime invariants

Each rule exists because breaking it froze, starved or mis-billed the app.
Details: [backend-modules.md › Runtime invariants](docs/backend-modules.md#runtime-invariants),
[metasessions.md](docs/metasessions.md), [ui-guide.md › Connection budget](docs/ui-guide.md#connection-budget-and-live-data-do-not-break).

**Processes (backend)**
- One `ProcessAdmission` (`kernel/process-admission.ts`) admits every headless
  CLI (warm and cold) and every MCP inspection (`mcp/mcp-inspection-gate.ts`),
  including the shared free-memory reserve. Never spawn around it.
- Headless CLIs run at below-normal priority
  (`provider/process-kernel/process-priority.ts`); interactive terminals keep
  normal priority.
- Kill process trees before parents (`provider/process-kernel/process-tree-kill.ts`);
  killing the parent first orphans MCP/CLI descendants.
- No `execSync`/`execFileSync`/`spawnSync`/`rmSync` on the API thread. CLI
  discovery goes through `resolveCliExecutable`/`cliExists`, backed by the
  stale-while-revalidate cache in `kernel/cached-exists.ts`.
- CPU-heavy work: `kernel/background-work-runner.ts` + `kernel/worker-admission.ts`.

**Warm metasessions**
- Two pools: an **IDE pool** (`meta.warmPool.reservedSize`, default 2) for IDE
  background jobs and an **agent pool** (`meta.warmPool.size`, default 5) for
  agent work. `size` is a **maximum**: each new agent worker must pass
  `evaluateAgentGrowth` (`meta/agent-capacity.ts`: process slots, free memory
  minus `sessionMemoryMb`, CPU).
- Warm workers are tool-free: they disable every inventoried MCP server
  (`provider/tool-free-mcp.ts`), and the pool waits (bounded by
  `mcp.discoveryTimeoutMs`) for the MCP inventory before starting workers.
- Idle-released agent workers are restored only for agent demand —
  `resourceOptimizer.demand(lane)` re-warms only the lane that has work.
- Concurrent Review Boards share one lens lane (`kernel/shared-lane.ts`) and
  queue instead of each claiming the whole pool.

**Usage**
- Usage detail is paged (keyset `limit`/`cursor`); aggregate rollups are cached
  by the trigger-maintained usage revision (`persistence/usage-revision.ts`).
- Session/feature/folder moves re-attribute usage in the same unit of work as
  the move (`UsageAttributionRepo`).
- Unavailable billing is `null`/partial, never zero; never substitute tokens or
  USD for AIC.

**UI connection budget** (Chromium allows 6 connections per origin)
- One shared SSE (`ui/src/lib/usage-stream-source.ts`); never open another
  `EventSource`.
- Long requests use the long lane (`LONG_REQUEST_METHODS`); plain GETs use the
  read lane (`MAX_PARALLEL_READS`), whose timeout starts at dispatch. Identical
  in-flight GETs are shared; any write clears the sharing map (`ui/src/lib/api.ts`).
- Poll only via `startVisibleInterval` (`ui/src/lib/visible-interval.ts`).
- Read live state via `useLiveSelector` (`ui/src/lib/live-store.tsx`), provider
  state via `useProviderBootstrap` (`ui/src/hooks/use-provider-bootstrap.ts`);
  refetch a feature's sessions only on its `featureSessionRevision`.

**Desktop**
- Auto-update installs in place on Windows and macOS only for releases with a
  `qualification: "passed"` candidate manifest and matching SHA-256/size
  (`desktop/update-manager.cjs`); anything unverifiable falls back to the
  release page ([development.md › Auto-update](docs/development.md#auto-update)).

## Environment quirks (Windows)

- **Node ≥ 24.20.0**; CI and runtime provisioning pin **24.20.0**. Packaged
  users do not need system Node.
- ConPTY doesn't search PATH/PATHEXT; executables are resolved by
  `terminal/executable-resolver.ts`. The Copilot CLI is a `.EXE` shim and
  requires a valid UUID `--session-id`.
- PowerShell: use `;` (not `&&`) before PS keywords; each command runs in a fresh
  process; multi-line commit messages via here-strings.

## Definition of done

- [ ] Behavior implemented as requested; invariants above preserved.
- [ ] `npm run build` and `npm run lint` pass.
- [ ] `npm run test:coverage --workspace backend` passes at 100%.
- [ ] `npm run test:coverage --workspace ui` passes at 100% if UI changed.
- [ ] `npm run test:desktop:harness` passes if `desktop/` changed.
- [ ] New config/deps wired in `main.ts`; no stray globals.
- [ ] Docs updated (current behavior only, no history narrative).
