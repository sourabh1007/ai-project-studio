# Feature guide

Task-focused guides: what each feature is, where to find it in the app, and how
to use it.

| Guide | What it covers |
| --- | --- |
| [Feature categories](feature-categories.md) | How work is organized: repository → feature → subcategory → session, plus agent tabs. |
| [Sessions](sessions.md) | Running an AI CLI in the embedded terminal, bootstrap context, summaries, history import. |
| [Task Tracker](task-tracker.md) | Dated tasks/backlog, remote imports, exports, AI summaries, launches, automatic work tracking and opt-in Teams meeting involvement (Agency). |
| [Skills](skills.md) | Reusable instruction skills tagged onto features/sessions, and Shared Context. |
| [PR reviews](pr-reviews.md) | Open Pull Request, the Review Board, change graph, comments and approval. |
| [New Task](new-task.md) | The New Task agent: plan a change, implement it with an agent team, open a PR. |
| [Bug Bash](bug-bash.md) | The Bug Bash agent: generate edge-case scenarios, run them across testers, report findings. |
| [Monitors & Automations](automations.md) | Background checks, conditions and actions, plus tracked subagents. |
| [MCP servers](mcp-servers.md) | Per-provider MCP configuration, capability-gated edits and tool inspection. |
| [Console control](console-control.md) | Letting AI consoles drive the IDE, approvals, Ctrl+Click links and CLI setup answers. |
| [Usage & cost](usage-and-cost.md) | AIC/token/time meters, feature dashboards, the Usage view and IDE AI attribution. |

## AI provider readiness

AI features (summaries, Task Tracker AI, agents, AI monitors, Review Board) run as
headless **metasessions** on the active CLI: Copilot, Agency (Microsoft internal
only) or Claude Code. Automated runs follow `mcp.headlessPolicies` (defaults:
Copilot `isolated`, Agency and Claude `native`); an `isolated` policy can refuse
a launch it cannot verify. Installing or signing in to a CLI does not bypass
these checks. Plain organization, imports and non-AI checks need no AI turn. See
[headless execution policy](../adding-a-provider.md#headless-tool-isolation).

## The app at a glance

The **activity bar** on the left has eight destinations:

| Activity bar item | View | Guide |
| --- | --- | --- |
| Explorer | Workspace (Explorer tree + editor tabs) | [Feature categories](feature-categories.md), [Sessions](sessions.md) |
| Task Tracker | Task Tracker | [Task Tracker](task-tracker.md) |
| Skills | Skills | [Skills](skills.md) |
| MCP Servers | MCP Servers | [MCP servers](mcp-servers.md) |
| Monitors | Monitors (automations) | [Monitors & Automations](automations.md) |
| Usage | Usage | [Usage & cost](usage-and-cost.md) |
| Agents | Agents catalog: prompts, settings and average credits per run | [Agents](../agents.md) |
| Settings | Settings | [Console control](console-control.md), [development](../development.md) |

The bottom of the activity bar holds the account button, **Choose active CLI**
and the theme toggle. Repository dashboards and Shared Context panels open
inside the workspace or Settings; they are not separate activity-bar views.

The **status bar** shows the active view, active sessions, background activity,
resource status, the metasession model, plan quota (when the provider reports
it), **IDE AI** credits and the theme mode.

Technical references: [UI guide](../ui-guide.md) (what is mounted where) and
[architecture](../architecture.md).
