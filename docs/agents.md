# Agents

An **agent** is an attachable analysis/automation surface a user attaches to a
**feature**. Agents are contributed to a registry; the host owns attachment,
prerequisite gating, usage roll-up and the **Agents** management view
generically. Three ship today:

| Agent (id) | Attaches when | Multiple per feature | Usage label | Does |
| --- | --- | --- | --- | --- |
| **Review Board** (`review-board`) | the feature has a PR review | no | `Review board` | Reviews a pull request through evidence-grounded perspectives ([PR reviews](features/pr-reviews.md)). Auto-attached when a PR is imported. |
| **New Task** (`new-task`) | the feature has a linked repository | yes | `New task` | Plans and implements a change, then opens a PR ([New Task](features/new-task.md)). |
| **Bug Bash** (`bug-bash`) | the feature has a linked repository | yes | `Bug bash` | Generates edge-case scenarios, runs them across a tester team, reports what breaks ([Bug Bash](features/bug-bash.md)). |

> "Agent" here means an attachable *feature* agent — not the AI coding agents
> working on this repo (root [`AGENTS.md`](../AGENTS.md)) and not
> `automation`/`subagent` background runs. On case-insensitive filesystems
> `docs/AGENTS.md` is this same file.

Attachment does not guarantee AI execution readiness. Every agent needs a ready
metasession-capable active CLI (**Copilot**, **Agency** — Microsoft internal
only — or **Claude Code**). Agency and Claude use native CLI configuration,
sign-in and permissions by default, so running an agent can start native MCP
servers or request sign-in. Text-only turns keep no-tools restrictions.
`mcp.headlessPolicies` controls zero-MCP isolation per provider (see
[headless tool isolation](adding-a-provider.md#headless-tool-isolation)).
Studio never collects native credentials.

## Rules

1. **Prerequisite gating.** Each `AgentDefinition` has a pure
   `checkPrerequisite(featureId)`; the UI offers only attachable agents and
   `attach` re-checks, throwing `ConflictError` when unmet.
2. **Multiplicity.** `manifest.allowMultiplePerFeature` is enforced on attach.
3. **Metasessions only.** Agent engines get an injected
   `Pick<MetaRunner, 'runDetailed'>` (never the raw launcher) — see
   [metasessions](metasessions.md).
4. **Usage tagging.** Every AI turn must be labelled with the manifest's exact
   `usageLabel`; the catalog rolls up total credits, run count and average
   credits per run from it.
5. **Injected dependencies.** Engines receive ports via `*Deps`; no globals or
   cross-agent imports. Wire everything in `backend/src/main.ts`.
6. **UI isolation.** The workspace renders each agent tab inside a
   `ViewErrorBoundary` + `Suspense`; a broken agent shows a fallback, never takes
   down the shell. UI modules talk to the host only through `AgentUiContext`.

## Where it lives

| Piece | Path |
| --- | --- |
| Platform contract | `backend/src/agents/agent-contract.ts` (`AgentManifest`, `AgentDefinition`, `AgentPromptField`) |
| Registry + service | `backend/src/agents/agent-registry.ts`, `agent-service.ts` |
| Definitions | `backend/src/agents/review-board-agent.ts`, `new-task-agent.ts`, `bug-bash-agent.ts` |
| Engines | `backend/src/review-board/`, `new-task/`, `bug-bash/` (config namespaces `reviewBoard`, `newTask`, `bugBash`) |
| Engine routes | `backend/src/api/review-board-controller.ts`, `new-task-controller.ts`, `bug-bash-controller.ts` |
| Host routes | `backend/src/api/agent-controller.ts` |
| Persistence | `agent_attachments` (+ `agent_backfill_state`) via `persistence/agent-attachment-repo.ts` |
| UI host + registry | `ui/src/agent-host/` (`agent-registry.ts` `AGENT_MODULES`, `agent-ui-contract.ts`) |
| UI modules | `ui/src/agents/<id>/<id>-module.tsx` |

Backend registration is one array in `main.ts`: `createAgentRegistry([...])`
(duplicate ids throw). The Review Board is auto-attached on PR import
(`autoAttach`) and once to existing PR-review features
(`backfillAutoAttachments`); a later detach is not undone.

## Host routes

| Route | Purpose |
| --- | --- |
| `GET /agents` | Catalog: manifest, usage summary, attachment count. |
| `GET /agents/:agentId` | One catalog entry (prompt fields, usage). |
| `GET /features/:featureId/agents` | Attached agents. |
| `GET /features/:featureId/agents/available` | Agents with `attachable` and a `reason` when not. |
| `POST /features/:featureId/agents` | Attach `{ agentId }`. |
| `DELETE /agents/attachments/:attachmentId` | Detach. |

Engine routes are feature-scoped: `/features/:featureId/review-board/...`,
`/features/:featureId/new-task/:attachmentId/...`,
`/features/:featureId/bug-bash/:attachmentId/...`. Long runs are owned by the
backend, not the request: a closed stream only detaches, and a GET `.../stream`
route reattaches (Review Board: `.../review-board/run/stream`).

## Live AI credits

- Agent AIC comes from the provider's native charge
  (`assistant_usage_events.total_nano_aiu` ÷ 1,000,000,000 for Copilot/Agency);
  tokens and model rates are never substituted.
- Warm ACP publishes the provider session identity before prompting, so charges
  are attributed while a run is in progress, including failed attempts. Cold
  operations depend on background capture; a completed operation can still show
  unavailable/partial billing until the provider publishes the charge.
- Unknown AIC is not zero, partial totals are marked partial, and charged
  retries count once per operation.
- `meta.usage.updated` invalidates mounted meters; polling and reconnects
  recover missed updates.
- Review Board operations are labelled `Review board · <perspective>`; older
  operations without a perspective count only toward the board total.

UI meters use `useAgentUsage(featureIdOrIds, usageLabel, perspectiveId?, live?)`
(`ui/src/hooks/use-agent-usage.ts`); pass a `LiveState` or `'shared'` to follow
the shared live store without opening another SSE connection. It returns the
total, `byFeature` totals, operation `snapshots`, loading/error flags and
unknown-usage counts. Use `aggregateAgentUsage` (`ui/src/lib/agent-usage.ts`)
for perspective meters and `AgentUsageValue`
(`ui/src/components/feature-agent-usage.tsx`) to keep unavailable/partial
labels.

## Adding an agent

1. **Engine** — `backend/src/<id>/`: pure service behind ports, `config.ts`
   trio for its prompts/settings, tests. Drive AI only through an injected
   `runDetailed`, tagged with your `usageLabel`.
2. **Definition** — `backend/src/agents/<id>-agent.ts` returning an
   `AgentDefinition`: `manifest` (`id`, `title`, `description`, `icon`,
   `allowMultiplePerFeature`, `prerequisiteLabel`, `usageLabel`,
   `promptFields`) and `checkPrerequisite`. Prompt fields point at config
   `namespace`/`key` and may set `group`/`subgroup` for the Agents view tree.
3. **Routes** — `backend/src/api/<id>-controller.ts` under
   `/features/:featureId/<id>/...`, registered in `api/routes.ts`.
4. **Wire** — register the config trio, construct the engine, add the definition
   to `createAgentRegistry([...])` and pass the engine to the routes in
   `main.ts`.
5. **UI** — `ui/src/agents/<id>/<id>-module.tsx` exporting an `AgentUiModule`
   (`id`, `title`, `icon`, `allowMultiplePerFeature`, lazy `component` taking
   `{ ctx }`), appended to `AGENT_MODULES`.
6. **Test** — definition, service and controller; backend coverage stays at
   100%, UI coverage gate applies to the module.
