# Monitors & Automations — background checks and actions

A **monitor** periodically runs a **check**, evaluates the result against a
**condition**, and fires an **action** when it matches. **Subagents** are
tracked background AI tasks.

AI checks, metasession/report actions and subagents run as metasessions on the
active CLI and follow its [headless execution policy](../adding-a-provider.md#headless-tool-isolation).
Shell, HTTP and CI checks with command actions need no AI turn.

## Where to find it

Click **Monitors** in the activity bar. Monitors are grouped into **Watching**,
**Needs sign-in**, **Paused** and **Finished**, followed by **Subagents**.

Each card shows name, mode, status, origin, progress and ETA (when reported),
planned steps, last check result, next-run countdown and run count.

## Create a monitor

Monitors are created from a session: ask the in-session AI (for example
"monitor my CI pipeline and report when it finishes"). The app's built-in
`ai-project-studio` MCP server gives the CLI these tools:

| Tool | Purpose |
| --- | --- |
| `create_monitor` | Register a monitor (check, condition, action, mode, interval). |
| `set_planned_steps` / `update_monitor_progress` | Report plan and progress. |
| `register_subagent` / `update_subagent_progress` | Track a background AI task. |
| `list_automations` | List existing monitors and subagents. |

Monitors are workspace-global but keep the originating session/feature.

## Modes

- **Short** — fires once when its condition matches, then completes.
- **Long** — keeps polling until stopped or an optional `maxRuns` cap. Long
  monitors are edge-triggered: they fire on the transition into a matching
  state, not on every tick while it stays matching.

## Checks, conditions and actions

| Checks | Conditions | Actions |
| --- | --- | --- |
| `shell` — command exit code/output | `always` | `metasession` — headless AI turn |
| `http` — URL status/body | `exit-code` (equals) | `subagent` — tracked background AI task |
| `ai` — yes/no question via metasession | `status-equals` | `report` — metasession output kept on the run |
| `ci-pipeline` — GitHub Actions run (Azure Pipelines not supported) | `conclusion-equals`, `text-contains`, `ai-verdict` | `command` — shell command |

To watch an Azure DevOps pipeline or release, use an `http` check against its
REST API or a `shell` check running the `az` CLI.

## Sign-in handling

Monitors run with the app's environment, so they reuse existing logins (`az
login`, `gh auth login`, IDE-provided tokens). When a check can't authenticate
(HTTP 401/403, a sign-in redirect, or "not logged in" output), the monitor moves
to **Sign-in required** (`needs-auth`) and stops scheduling. Then either:

- **Sign in** on the card (GitHub or Microsoft identity, in a browser window),
  which resumes the monitor; or
- **Already signed in — resume** if you signed in elsewhere.

## Manage monitors

On each card:

- **Poll frequency** selector — change the interval.
- **Pause** / **Resume** — stop or continue scheduling.
- **Run now** — an immediate check/action cycle. If an earlier action's outcome
  is uncertain, you are asked before retrying a possibly duplicated action.
- **Stop** — cancel a running or scheduled monitor.
- **Logs** — run history and execution insights.
- Trash icon — delete the monitor.

## Persistence and cost

Monitors persist in the attached `automations.db` (`automations`,
`automation_runs`, `subagents`) and the scheduler resumes them after restart.
AI runs go through the shared meta runner: usage is attributed to the origin
feature when present, otherwise to an `automation:<id>` key under **IDE AI**.

## API and events

REST under `/api`: `GET|POST /automations`, `GET|DELETE /automations/:id`, and
`POST /automations/:id/{pause,resume,cancel,run,interval,progress,planned-steps,subagents}`,
and `POST /subagents/:id/{progress,complete,fail}`.
Live updates stream as `automation.updated`, `automation.removed` and
`subagent.updated` events.

## Related

- [Console control](console-control.md) — the same MCP server's IDE tools.
- [Usage & cost](usage-and-cost.md) — how automation AI usage is attributed.
- [Architecture](../architecture.md#monitors--automations) — scheduler,
  persistence and data-flow internals.
