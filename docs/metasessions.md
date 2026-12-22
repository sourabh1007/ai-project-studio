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
| **pooled** | `meta/pooled-meta-runner.ts` | Routes to a warm host of the request's lane (`metaLaneOf`) whenever that pool has a target size and no capacity limit or boot failure — even while its workers are still starting, so requests queue for a warming worker instead of launching a hidden cold CLI. Otherwise falls back to a cold launch. |
| **warm pools** | `meta/acp/` | Pre-warmed **ACP** (Agent Client Protocol) hosts leased per turn. |
| **cold** | `meta/meta-runner.ts` | Spawns a fresh headless CLI session on demand. |

Before dispatch, `main.ts` calls `resourceOptimizer.demand(lane)` for the lane
that will serve the request, so only that lane's idle-released workers are
re-warmed (`background-jobs/resource-optimizer.ts`). Do not call `demand()`
without a lane for ordinary requests: an IDE job must not re-warm every idle
agent worker.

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
re-check every 2 s. Idle agent workers are released after `idleWorkerMs`, but
the resource optimizer always keeps **at least one** agent worker warm so agent
work (e.g. Review Board context discovery) never finds an empty pool. Under low memory, agent workers are shed one at a time
before IDE workers ([process admission](backend-modules.md#shared-headless-process-admission)).
Unhealthy workers are retired and replaced.

Settings ▸ Metasession and `GET /meta/pools` show live ready/warming/busy counts.
Each busy session's `live` turn carries its prompt, streamed reply and the last
200 tool/activity lines (`live.activity`). Clicking a session opens its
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
  with a fresh process after that many turns.

Metasessions that need tools keep their native MCP configuration and run cold.
Workers initialize both ACP and a native session before becoming idle.

### Providers

Copilot and Agency supply provider-owned ACP commands; Claude runs cold. The
default `copilot` warm executable follows the selected supported CLI; an
explicit custom path must match its configured provider. Agency runs
`agency copilot -- --acp` with its native MCP and authentication policy, never
a substituted Copilot provider. Prewarming can initialize native MCP servers or
require sign-in; Studio never answers authentication for you.

## Review Board fan-out

Both pools are tool-free, so strict Review Board turns use warm capacity
without weakening no-tools rules. Fresh native sessions isolate review turns
and working directories; review models are applied over ACP before dispatch.

- **Width** — `yieldingFanOutWidth` (`meta/warm-route-policy.ts`): ready
  agent-pool workers minus a reserve of about a fifth (at least one), minus one
  per other request waiting on the pool; never below 1. Re-read before each
  dispatch.
- **Shared lens lane** — every running board shares one FIFO lane
  (`kernel/shared-lane.ts`), so concurrent boards together never exceed that
  width; a later board queues behind earlier ones.
- **Startup and retries** — reviews requested during startup wait for
  initialization. Strict warm reviews retry on warm workers, never one-shot
  cold launches: `reviewBoard.transientRetryAttempts` (default 4) plus one final
  attempt per step, within the overall review deadline. Completed perspectives
  stay saved; exhausted retries or required sign-in are explicit failures.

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
