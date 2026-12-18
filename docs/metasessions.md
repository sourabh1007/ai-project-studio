# Metasessions

A **metasession** is a *headless* AI turn: the app drives the same CLI a user
would chat with, but non-interactively, captures the answer, and credits its
usage. Everything AI-native in the app — summaries, task plans, repository
analysis, PR reviews, monitors, and the New Task agent — runs on metasessions.

> Not the interactive terminal (that is a live `node-pty` session the user
> types into). A metasession has no terminal; it runs a prompt and returns text.

Interactive availability does not guarantee automated execution. Agency uses
native configuration and authentication; optional zero-MCP isolation refuses
unverifiable Agency overlays. Copilot and Claude preflight can also refuse
unsafe/uninspectable configuration.
These failures do not authorize a silent provider switch or weaker safety flags.
See [headless tool isolation](adding-a-provider.md#headless-tool-isolation).

## The MetaRunner port

Every AI feature depends on one small port, never the launcher:

```ts
interface MetaRunner {
  run(req: MetaRequest): Promise<string>;           // just the text
  runDetailed(req: MetaRequest): Promise<MetaRunResult>; // text + sessionId + usage
}
```

A `MetaRequest` carries the prompt, an optional working directory (`cwd`), a
`scope`, and a `label` used for usage attribution. `meta/meta-runner.ts` is the
cold implementation: it launches a provider-neutral CLI session, streams its
events, extracts the final answer (`meta-response-extractor.ts`), and stops the
process the moment the turn is done.

## Runner chain (composed in `main.ts`)

The single `metaAi` handed to every feature is a stack of decorators:

```
feature ─▶ owned ─▶ recording ─▶ pooled ─▶ warm pool (ACP hosts)
                                        └▶ cold runner (fresh CLI launch)
```

| Layer | File | Responsibility |
| --- | --- | --- |
| **owned** | `meta/owned-meta-runner.ts` | Assigns an app-owned operation id; ties the run to restart-safe ownership bookkeeping. |
| **recording** | `meta/recording-meta-runner.ts` | Persists lifecycle + full result to `usage.meta_operations` (the *Saved AI operations* history). |
| **pooled** | `meta/pooled-meta-runner.ts` | Routes to a warm host when one fits; otherwise falls back to a cold launch. |
| **warm pool** | `meta/acp/` | Pre-warmed **ACP** (Agent Client Protocol) hosts leased per turn for near-instant starts. |
| **cold** | `meta/meta-runner.ts` | Spawns a fresh headless CLI session on demand. |

The warm pool is prefilled to its saved target, not created on demand;
`GET /meta/pools` and
**Settings ▸ Metasession** expose live ready/warming counts and supported pool
target changes. Saved general capacity/admission limits remain restart-gated;
a successful save alone does not prove a running process was retired.

Copilot and Agency supply provider-owned ACP commands. The default/legacy
`copilot` warm executable setting follows the selected supported CLI; an
explicit custom path must match its configured provider. Agency runs
`agency copilot -- --acp` with native MCP and authentication policies, never a
silently substituted Copilot provider. Keep Agency's headless policy `native`;
isolated overlays still fail closed. Prewarming can initialize native MCP
servers or require user sign-in; Studio never answers authentication for you.

**Tool-free metasessions start no MCP servers.** Warm workers and cold `noTools`
turns cannot call MCP tools, so `provider/tool-free-mcp.ts` marks their spec
`mcpFree`. Copilot then adds `--disable-builtin-mcps` and `--disable-mcp-server`
for every configured server (including Studio's own bridge). Agency
additionally adds `--no-default-mcps --no-config-plugins`. This applies under
every MCP policy. Before this, the CLI started each configured server again for
every ACP session on a warm worker and never stopped the old copies, which
leaked one process per server per turn (hundreds of `studio-mcp-server.js`
processes) and opened a Microsoft sign-in page for each authenticated server.
Metasessions that use tools keep their native MCP configuration.
`meta.warmPool.maxTurnsPerSession` (default **20**, 0 = off) also replaces a warm
worker with a fresh process after that many turns, bounding anything else a CLI
accumulates per session.

Workers initialize both ACP and a native session before becoming idle.

Warm workers live in two separate pools so the IDE and agents never compete:

- **IDE pool** (`meta.warmPool.reservedSize`, default **2**, 0 to 4; ids
  `ide1`, `ide2`, …) serves IDE background jobs: summaries, planner tracking,
  context merges, repository insights, settings and prompt helpers, and
  recovery's health probe. It is never retired for idling and is the last to be
  shed in a memory crunch. With a size of 0, IDE work shares the agent pool.
- **Agent pool** (`meta.warmPool.size`; ids `s1`, `s2`, …) serves agent work:
  any request correlated to an agent run (Review Board, Bug Bash, New Task) and
  every warm-only review. `metaLaneOf` in `pooled-meta-runner.ts` routes
  requests, and `createLaneRoutedMetaRunner` gives each lane its own queue.

`meta.warmPool.size` is a **maximum**, not a guarantee. Before each new agent
session, `evaluateAgentGrowth` (`meta/agent-capacity.ts`) checks:

- that the warm process slots still unused by the IDE reserve can take it;
- that free memory, minus `meta.warmPool.sessionMemoryMb` (default **400**) for
  this session and each one still starting, stays above the shared reserve;
- that the CPU is not saturated.

When a check fails, the pool stays below its maximum and reports
`capacityLimit` (kind, reason and suggested actions), which Settings shows on
the agent lane. Pools re-check every 2 s, so they grow again once resources
free up. Settings saves `size`, `reservedSize` and `sessionMemoryMb` and applies them live through `POST /meta/pools/resize` (an IDE pool absent at startup is created on restart; a reserve resized to 0 routes IDE work to the agent pool). When memory drops below the reserve, agent sessions are shed one at a
time before IDE sessions. Unhealthy workers are retired and replaced.
Idle/busy/warming states are measured.

Both pools' workers are tool-free so strict Review Board turns use warm
capacity without weakening no-tools rules. Tool-required agents keep their
native cold path. Fresh native sessions isolate review turns and working
directories; concrete review models are applied over ACP before dispatch.
Warm-enabled Review Board runs yield capacity to other work: a review fans out
across the ready agent-pool workers minus a reserve of about 20% (at least one worker),
and narrows by one perspective for every other agent request waiting on the pool.
It never drops below one perspective, and the width is re-read before each
dispatch, so a review slows down while other metasession work needs slots
and speeds back up when they finish. All running boards share one lens lane (`kernel/shared-lane.ts`): their lenses together never exceed that width, and a board started later queues its lenses behind earlier boards instead of each board claiming the whole pool, so triggering several reviews at once no longer stalls the IDE. Ten ready workers permit eight parallel
perspectives when idle; other requests share the bounded fair lease queue.
Reviews requested during startup queue at the saved capacity and wait for
initialization, rather than locking the entire review to the first ready worker.
Strict warm reviews wait for startup/leases and retry on warm workers, not
one-shot launches. The default budget is five attempts per step, including
rejected responses, with the overall review deadline preserved. Completed
perspectives remain saved. Exhausted retries or required sign-in are explicit
failures, not a fabricated successful review.

Closing the main desktop window asks for confirmation with the app's branded
icon and explains that active AI work, terminals and warm workers will stop.
**Keep open** is the safe default and does not interrupt work. **Close app**
starts cooperative shutdown; unfinished AI work needs a deliberate retry after
reopening. Verified update/relaunch shutdowns do not ask again.

## Internal scope & IDE AI

Metasessions run with `scope = internal` are **hidden** from feature session
lists, session counts, development rollups, and session SSE — but their usage is
still tailed and credited under the separate **IDE AI** total. Repository
analysis, PR reviews, and automation checks all use internal scope. See
[usage & cost](features/usage-and-cost.md).

## Saved AI operations

Because the recording layer persists every run, unfinished operations are marked
*interrupted* (never silently re-run) on restart, and completed ones are
replayable:

- `GET /meta/operations` — paginated metadata (filter by feature/session/automation).
- `GET /meta/operations/:operationId` — the full stored result.

## See also

- [Agents](agents.md) — how attachable features drive metasessions through a scoped runner.
- [New Task](features/new-task.md) — many metasessions in parallel behind one plan.
- [architecture.md](architecture.md) · [backend-modules.md](backend-modules.md#execution) — where `meta/` sits.
