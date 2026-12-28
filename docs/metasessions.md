# Metasessions

A **metasession** is a *headless* AI turn: the app drives the same CLI a user
would chat with, non-interactively, captures the answer and credits its usage.
Every AI feature — summaries, task plans, repository analysis, PR reviews,
monitors, and the New Task / Bug Bash / Review Board agents — runs on
metasessions.

> Not the interactive terminal (a live `node-pty` session the user types into).
> A metasession has no terminal; it runs a prompt and returns text.

Interactive availability does not guarantee automated execution. Provider
preflight can refuse unsafe or uninspectable configuration; such failures never
authorize a silent provider switch or weaker safety flags. Agency and Claude run
headless with their native MCP configuration and sign-in by default; Copilot is
isolated by default (`mcp.headlessPolicies`). See
[headless tool isolation](adding-a-provider.md#headless-tool-isolation).

## The MetaRunner port

Every AI feature depends on one small port, never the launcher:

```ts
interface MetaRunner {
  run(req: MetaRequest): Promise<string>;                // just the text
  runDetailed(req: MetaRequest): Promise<MetaRunResult>; // text + sessionId + usage
}
```

A `MetaRequest` carries the prompt, an optional working directory (`cwd`), a
`scope` and a `label` used for usage attribution. `meta/meta-runner.ts` is the
cold implementation: it launches a provider-neutral CLI session, streams its
events, extracts the final answer (`meta-response-extractor.ts`) and stops the
process when the turn is done.

## Runner chain (composed in `main.ts`)

The single `metaAi` handed to every feature is a stack of decorators:

```
feature ─▶ owned ─▶ recording ─▶ pooled ─▶ warm pools (ACP hosts: IDE lane / agent lane)
                                        └▶ cold runner (fresh CLI launch)
```

| Layer | File | Responsibility |
| --- | --- | --- |
| **owned** | `meta/owned-meta-runner.ts` | Assigns an app-owned operation id for restart-safe ownership bookkeeping. |
| **recording** | `meta/recording-meta-runner.ts` | Persists lifecycle + result to `usage.meta_operations` (*Saved AI operations*). |
| **pooled** | `meta/pooled-meta-runner.ts` | Routes to a warm host of the request's lane (`metaLaneOf`) while that pool has a usable (non-retiring) worker, or can bring one up (positive target, no capacity limit, no process-slot shortage, no failing boot). Otherwise ordinary work runs cold; see [budgets and cold fallback](#budgets-and-cold-fallback). |
| **warm pools** | `meta/acp/` | Pre-warmed **ACP** (Agent Client Protocol) hosts leased per turn. |
| **cold** | `meta/meta-runner.ts` | Spawns a fresh headless CLI session on demand. |

Before dispatch, `main.ts` calls `resourceOptimizer.demand(lane)` for the lane
that will serve the request, so only that lane's idle-released workers are
re-warmed (`background-jobs/resource-optimizer.ts`). Do not call `demand()`
without a lane for ordinary requests: an IDE job must not re-warm (or keep
warm) idle agent workers.

Routing and growth checks read `MetaSessionPool.counts()` (sizes and per-session
state only). `stats()` copies session histories and live turns and is for status
surfaces only.

### Budgets and cold fallback

| Setting (default) | Applies to | Meaning |
| --- | --- | --- |
| `meta.timeoutMs` (**300 s**) / request `timeoutMs` | every turn | Execution budget. Starts when a warm session is leased (or a cold launch starts), never at arrival. |
| `meta.warmPool.maxWarmWaitMs` (**30 s**, 0 = off) | ordinary requests when no session is idle | Longest wait for a busy or booting worker. If none was leased in time (nothing was dispatched), the request runs cold. |
| `meta.warmPool.maxQueueWaitMs` (**10 min**) | warm-only reviews; ordinary requests when a session is idle or the bound above is off | Longest warm queue wait. Warm-only reviews never run cold. |

The request's `deadlineAt` (the caller's, e.g. the Review Board's overall review
deadline, or arrival + queue budget + `timeoutMs`) is an absolute ceiling over
queueing and execution (`hardDeadlineAt` on the ACP turn). Timeout errors say how
long the request waited for a session and how long it ran.

Ordinary requests also run cold when the warm wait queue is full (still bounded
by cold admission), or when a warm turn fails before dispatch
(`AcpRequestError.allowFallbackToCold`). A warm turn that was dispatched is never
retried cold. Warm-only reviews surface `queue-full` and other errors. Each cold
route reason (`capacity-limit`, `waiting-for-capacity`, `boot-failure`,
`no-target`, `warm-wait-expired`, `queue-full`) is logged as
`Metasession ran cold instead of warm` at most once a minute per lane.

## Warm pools

Warm workers live in two pools so IDE work and agents never compete:

| Pool | Setting (default) | Ids | Serves |
| --- | --- | --- | --- |
| **IDE** | `meta.warmPool.reservedSize` (**2**, 0–4) | `ide1`, `ide2`… | Summaries, planner tracking, context merges, repository insights, settings/prompt helpers, recovery's health probe. Never retired for idling; shed last under memory pressure. With 0, IDE work uses the agent pool. |
| **Agent** | `meta.warmPool.size` (**5**) | `s1`, `s2`… | Requests correlated to an agent run (Review Board, Bug Bash, New Task) and every warm-only review. |

`createLaneRoutedMetaRunner` gives each lane its own queue. Pools are prefilled
to their target, not created on demand; the IDE pool starts first so it always
gets its process slots.

**`meta.warmPool.size` is a maximum, not a guarantee.** Before each new agent
worker, `evaluateAgentGrowth` (`meta/agent-capacity.ts`) checks that:

- warm process slots remain after the IDE reserve (`processAdmission.maxWarmProcesses`);
- free memory minus `meta.warmPool.sessionMemoryMb` (default **400**) for this
  worker and each one still starting stays above the shared reserve;
- the CPU is not saturated.

A failed check keeps the pool below its maximum and reports `capacityLimit`
(kind, reason, suggested actions), shown on the agent lane in Settings. Pools
re-check every 2 s. Unhealthy workers are retired and replaced.

**Idle release and restore** (`background-jobs/resource-optimizer.ts`):

- Pools lease the **most recently used** idle worker first, so surplus workers
  stay untouched.
- An idle agent worker unused for `backgroundJobs.idleWorkerMs` (default
  **5 min**) is released. Demand is tracked per lane: IDE jobs never keep agent
  workers warm. While its own lane saw demand within that window, a pool keeps
  one spare beyond its in-flight and waiting work. At least **one** agent worker
  always stays warm so agent work (e.g. Review Board context discovery) never
  finds an empty pool.
- A released pool is restored **in proportion to demand**: each request grows it
  to in-flight + waiting + 1, capped at the saved size, while resources are
  healthy (only one worker under pressure). A user resize replaces the saved size.
- A running agent fan-out can **pin** its lane: `resourceOptimizer.pin(lane,
  count, untilMs)` restores released capacity up to `count` at once and keeps
  idle release from shrinking the lane below it. The pin ends when its release
  function runs or `untilMs` passes, so a stuck run cannot hold workers forever;
  memory/CPU pressure and shedding still apply.
- Under low memory, agent workers are shed one at a time before IDE workers
  ([process admission](backend-modules.md#shared-headless-process-admission)).
- Agent-lane waiters cannot take the last `processAdmission.ideQueueReserve`
  (default **8**) wait-queue slots, so agent bursts never make IDE work fail
  with `queue-full`.

Settings ▸ Metasession and `GET /meta/pools` show live ready/warming/busy counts.
The settings page is one live flow diagram: requests travel as dots along the
wires CLI → process gate → IDE pool (`reservedSize`) / agent pool (`size`), each
session is a slot coloured warming/idle/busy, and every stage has a tone
(off/idle/live/warn/fail). The first failing stage breaks its incoming wire and
heads a fault list (boot failures, held-back capacity, closed admission, CLI or
health problems, unreachable status) with the fix beside it. The **Keep
metasessions warm** switch and the lane size steppers sit on the diagram;
memory per session, credentials, history and model are under Advanced. When no
CLI is active, availability reports `selectionRequired: true` and the fault
offers **Choose CLI**.
Each busy session's `live` turn carries a bounded view: the first 2,000 prompt
characters (`prompt`, full length in `promptChars`), the last 16,000 streamed
reply characters (`response`, total in `responseChars`) and the last 200
tool/activity lines (`live.activity`). The console notes when either is
truncated. Clicking a session opens its
**console**: the running command, its activity and reply, and a prompt box that
runs a turn on that exact idle session (`POST /meta/pools/sessions/:id/prompt`,
purpose `console`; `MetaSessionBusyError` → 409 when it is not idle).
`size`, `reservedSize` and `sessionMemoryMb` apply live through
`POST /meta/pools/resize` (an IDE pool absent at startup is created on restart;
resizing the reserve to 0 routes IDE work to the agent pool). Other saved
capacity/admission limits are restart-gated.

### Tool-free workers

Warm workers (and cold `noTools` turns) cannot call MCP tools, so they start
**no MCP servers**:

- `provider/tool-free-mcp.ts` marks their spec `mcpFree` and adds every server
  name from the MCP inventory to `suppressMcpServers`. Copilot adds
  `--disable-builtin-mcps` and `--disable-mcp-server <name>` for each (including
  Studio's own bridge); Agency also adds `--no-default-mcps --no-config-plugins`.
- The warm pool **waits for the MCP inventory** (bounded by
  `mcp.discoveryTimeoutMs`) before starting workers, and logs a warning if the
  names stay unknown.
- Rule: a CLI that loads MCP config per ACP session restarts every configured
  server on each turn and never stops the old copies (one leaked process per
  server per turn, plus a sign-in page per authenticated server). Never start a
  warm worker without the suppression list.
- `meta.warmPool.maxTurnsPerSession` (default **20**, 0 = off) replaces a worker
  with a fresh process after about that many turns. Each worker's limit is moved
  by up to ±25% based on its creation order, and only one worker per pool is
  recycled at a time: a worker that comes due while another replacement is
  booting keeps serving and is recycled once that replacement is warm.

Metasessions that need tools keep their native MCP configuration and run cold.
Workers initialize both ACP and a native session before becoming idle.

### Providers

Copilot and Agency supply provider-owned ACP commands; Claude runs cold. The
default `copilot` warm executable follows the selected supported CLI; an
explicit custom path must match its configured provider. Agency runs
`agency copilot -- --acp` with its native MCP and authentication policy, never
a substituted Copilot provider. Prewarming can initialize native MCP servers or
require sign-in; Studio never answers authentication for you.

For Copilot and Agency warm turns that finish with no streamed text (some
routed models write the final answer to the session transcript without
streaming it over ACP), the runner recovers the last top-level assistant
message after the latest user message from
`~/.copilot/session-state/<id>/events.jsonl`
(`provider/cli-store/cli-session-transcript.ts`) and logs
"Reply recovered from the CLI session transcript". The same transcript's
`session.usage_record` events supply warm-turn AIC when the CLI session store
hasn't been flushed yet (`cli-event-usage-source.ts`).

## Review Board fan-out

Both pools are tool-free, so strict Review Board turns use warm capacity
without weakening no-tools rules. Fresh native sessions isolate review turns
and working directories; review models are applied over ACP before dispatch.

- **Width** — `yieldingFanOutWidth` (`meta/warm-route-policy.ts`) applied to
  `metaFanOutCapacity`: the agent pool's ready and warming workers, or the size
  it is at or restoring to after idle release unless a capacity limit or
  process-slot shortage stops it growing; minus a reserve of about a fifth (at
  least one), minus one per other request waiting on the pool; never below 1.
  Re-read before each dispatch, so a board started right after idle release
  queues work for workers that are coming instead of running serially.
- **Shared lens lane** — every running board shares one FIFO lane
  (`kernel/shared-lane.ts`), so concurrent boards together never exceed that
  width; a later board queues behind earlier ones.
- **Reservation** — when a run starts preparing it pins the agent lane at its
  perspective count (capped at `meta.warmPool.size`) until the run ends or its
  `reviewBoard.reviewTimeoutMs` deadline passes, so workers boot while context
  is prepared and are not idle-released mid-review.
- **Readiness gate** — before dispatching, a strict review waits (polling every
  second, at most `reviewBoard.capacityWaitMs`, default **2 min**) for one ready
  agent worker and streams `capacity` events (ready/starting/target and the
  limit reason: startup, recovery, process slots, memory, boot failure).
- **Retries** — runner-level: `reviewBoard.transientRetryAttempts` (default 4)
  plus one final warm attempt per step, within the overall review deadline.
  Run-level: a perspective whose failure is transient (no warm session before
  dispatch, a lost worker, upstream 5xx) is retried
  `reviewBoard.lensRetryAttempts` (default 2) more times with linear backoff;
  a dispatched turn that failed otherwise is reported, not retried.
- **Cold fallback** — `reviewBoard.coldFallback` (default `{ enabled: true,
  afterMs: 120000, maxConcurrent: 2 }`). The review service, not the generic
  runner, decides it: a lens not dispatched to a warm worker within `afterMs`
  (immediately when the gate found warm workers unavailable, or after a capacity
  failure) gives up its warm wait and runs once with `forceCold` and
  `requireWarm: false`, still `noTools` — the same headless MCP isolation as
  any cold metasession. At most `maxConcurrent` cold lenses run across all
  boards. The pooled runner still refuses to route a `requireWarm` request cold.
  Completed perspectives stay saved; exhausted retries or required sign-in are
  explicit failures.

## Internal scope & IDE AI

Metasessions with `scope = internal` are **hidden** from feature session lists,
session counts, development rollups and session SSE, but their usage is still
tailed and credited under the separate **IDE AI** total. Repository analysis,
PR reviews and automation checks use internal scope. See
[usage & cost](features/usage-and-cost.md).

## Saved AI operations

The recording layer persists every run. On restart, unfinished operations are
marked *interrupted* (never silently re-run); completed ones are replayable:

- `GET /meta/operations` — paginated metadata (filter by feature/session/automation).
- `GET /meta/operations/:operationId` — the full stored result.

## Shutdown

Closing the main window asks for confirmation (**Keep open** is the default;
**Close app** starts cooperative shutdown and stops active AI work, terminals and
warm workers). Unfinished AI work needs a deliberate retry after reopening.
Verified update/relaunch shutdowns do not ask.

## See also

- [Agents](agents.md) — attachable features that drive metasessions through a scoped runner.
- [New Task](features/new-task.md) — many metasessions in parallel behind one plan.
- [Backend modules](backend-modules.md#runtime-invariants) — process admission and other invariants.
