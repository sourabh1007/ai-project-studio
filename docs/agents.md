# Agents

An **agent** is an isolated, attachable analysis/automation surface a user
attaches to a **feature**. Agents are contributed to a registry and never
hand-wired into core: the host owns attachment, prerequisite gating, usage
roll-up, and the management view generically. Three ship today:

| Agent | Attaches when | Does |
| --- | --- | --- |
| **Review Board** | the feature has a PR review | Reviews a pull request through evidence-grounded perspectives ([PR reviews](features/pr-reviews.md)). |
| **New Task** | the feature has a linked repository | Plans and implements a change, then opens a PR ([New Task](features/new-task.md)). |
| **Bug Bash** | the feature has a linked repository | Generates edge-case test scenarios, runs them across a tester team, and reports what breaks ([Bug Bash](features/bug-bash.md)). |

Attachment prerequisites do not guarantee AI execution readiness. All three
agents require a ready metasession-capable active CLI: **Copilot**, **Agency
(Microsoft internal only)** or **Claude Code**. Agency and Claude use native CLI
configuration, sign-in and permissions by default; explicitly running an agent
can start native MCP servers or request authentication. Text-only turns retain
no-tools restrictions. `mcp.headlessPolicies` makes zero-MCP isolation optional
per provider, with Copilot isolated by default. Isolated Agency refuses
unverifiable native overlays; isolated Claude requires supported API/cloud
credentials and no conflicting managed MCP policy. Restart after changing
execution policy. Studio never collects native sign-in credentials.

An agent:

- renders as a **workspace tab** on the feature it is attached to;
- talks to AI **[metasessions](metasessions.md)** through a scoped `MetaRunner`
  (never the raw launcher), with every turn tagged for usage roll-up;
- owns its **prompts + config** (editable from the **Agents** view);
- is **sandboxed** — a broken agent renders a fallback and can never take down
  the shell.

> "Agent" here means an attachable *feature* agent. It is unrelated to the AI
> coding agents that work on this repo (`AGENTS.md`) or to
> `automation`/`subagent` background runs.
> This file is `docs/agents.md`; the contributor agreement is the root
> [`AGENTS.md`](../AGENTS.md). On case-insensitive filesystems, spelling this
> document as `docs/AGENTS.md` does not identify a separate instruction file.

## Rules the host enforces

1. **Prerequisite gating** — an agent declares what a feature must have before
   it can attach; the UI only offers it where the prereq is met and the backend
   re-checks on attach.
2. **Multiplicity** — each manifest sets `allowMultiplePerFeature`. Review Board
   is single-instance; New Task and Bug Bash allow many (one per problem or
   feature under test).
3. **Isolation** — capabilities are **injected**, routes and config are
   **namespaced** (`/agents/:id/*`, config namespace = id), and manifests are
   validated at registration. An agent cannot reach globals, the DB, the
   launcher, or another agent.
4. **Usage roll-up** — every AI turn is tagged with the manifest's `usageLabel`,
   so the Agents view can show average credits per run.

### Live AI credits

Agent AIC comes from the vendor's `assistant_usage_events.total_nano_aiu`,
divided by 1,000,000,000; tokens and model rates are not substituted for billing.
Warm ACP publishes its provider session identity before prompting so charges can
be attributed while it runs, including attempts that fail. A bounded background
scan repairs late usage and replaces persisted operation snapshots rather than
adding a repeated capture. Warm usage is also saved for the IDE usage summary.
Cold-session operations depend on background capture; new/changed operations
receive a bounded priority pass independently of historical repair. A completed
operation can still show unavailable/partial billing until its provider publishes
the charge; completion is not proof of immediate billing availability.
`meta.usage.updated` invalidates mounted agent meters; polling and reconnects
recover missed updates.

Review Board labels retain a perspective ID (`Review board · <perspective>`).
Older board operations without that attribution remain in the board total, not
invented per-perspective totals. New Task and Bug Bash windows retain session
IDs for their agent meters. Their summary meter is explicitly feature-wide
across attachments; historical windows without identities remain unavailable.
Unknown AIC is not zero, a partly captured total is marked partial, and charged
retries are counted once per operation.

UI consumers can call `useAgentUsage(featureIdOrIds, usageLabel, perspectiveId,
live)` with their existing `LiveState`, or `'shared'` to follow the shared live
store; inside the monitoring host it follows that store automatically. This
opens no additional SSE connection.
The hook returns the measured total, `byFeature` totals, operation `snapshots`,
loading/error flags, and counts of unknown usage. A bulk tracker passes its
feature IDs once and renders `byFeature` for PR rows and the combined result for
the batch. Use `aggregateAgentUsage(snapshots, usageLabel, perspectiveId)` for
perspective meters and `AgentUsageValue` to preserve unavailable/partial labels.

## Where it lives

| Piece | Path |
| --- | --- |
| Platform contract | `backend/src/agents/agent-contract.ts` |
| Registry + service | `backend/src/agents/agent-registry.ts`, `agent-service.ts` |
| Shipped agents | `backend/src/agents/review-board-agent.ts`, `new-task-agent.ts`, `bug-bash-agent.ts` |
| UI host + registry | `ui/src/agent-host/` |
| UI agent modules | `ui/src/agents/<id>/<id>-module.tsx` |

Attachments are persisted (`agent_attachment(featureId, agentId)`, mirroring
skill attachments) and all three agents are registered in one array in `main.ts`
(`createAgentRegistry([...])`).

## Host routes (generic)

| Route | Purpose |
| --- | --- |
| `GET /agents` | Catalog: manifest + average credits per run. |
| `GET /agents/:id` | One agent's config, prompt fields, usage summary. |
| `GET /features/:featureId/agents` | Agents attached to a feature. |
| `GET /features/:featureId/agents/available` | Types that can attach now. |
| `POST /features/:featureId/agents` | Attach `{ agentId }`. |
| `DELETE /features/:featureId/agents/:attachmentId` | Detach. |
| `/agents/:id/*` | The agent's own routes, auto feature-scoped. |

## Adding an agent

Adding an agent touches **only its own folders plus the two registry arrays** —
nothing in core changes:

1. **Backend** `backend/src/agents/<id>-agent.ts` — an `AgentDefinition`:
   `manifest` (id, title, icon, `allowMultiplePerFeature`, prerequisite,
   `usageLabel`), `promptFields`, and `routes(ctx)`. Drive metasessions via
   `ctx.ai.runDetailed(...)`; keep logic pure behind ports.
   Prompt fields can declare `group` and `subgroup` for the Agents view's
   grouped prompt tree; keep these labels with the owning agent.
2. **Frontend** `ui/src/agents/<id>/<id>-module.tsx` — an `AgentUiModule` whose
   lazy `component` renders the tab through the injected `ctx` (no core imports).
3. **Register** in `createAgentRegistry([...])` (backend) and the UI registry.
4. **Test** the definition + service; keep backend coverage at **100%** (only
   thin host IO adapters go on the coverage `exclude` list).
