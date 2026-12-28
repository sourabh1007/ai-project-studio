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
planned steps, last check result, run count and a live **Next check in …**
countdown that ticks every second while the view is visible. Once a check is
due or running, the countdown becomes an animated **Checking…** (or
**Queued…** / **Running action…**) indicator, and the page silently refreshes
at most every 5 seconds until the result lands, so a missed live event never
leaves a stale card. After a monitor has checked at least once, the card
previews the last three lines of the latest captured output under
**Last output**; **View output** opens the logs.

## Create a monitor

Click **New monitor** in the page header (or **Create from a template** on the
empty page). Pick a template, then fill only the fields it needs: name, the
check's inputs, **When it matches** (act once, then finish = short; keep
watching = long), the check interval, and **Then** — log the match (a plain
`echo`, no AI), write an AI report, run an AI prompt, or run a command. Fields
are validated inline; API errors appear in the dialog.

| Template | Check | Condition |
| --- | --- | --- |
| GitHub Actions run finishes | `ci-pipeline` (GitHub) | `status-equals completed` |
| GitHub Actions run fails | `ci-pipeline` (GitHub) | `conclusion-equals failure` |
| Azure pipeline succeeds | `shell` running `az pipelines runs list` | `text-contains succeeded` |
| Command succeeds | `shell` | `exit-code` 0 |
| Command output contains text | `shell` | `text-contains` |
| HTTP endpoint healthy | `http` GET | `status-equals 200` |
| HTTP endpoint down | `http` GET | `status-equals` a chosen status (`0` = unreachable) |
| AI yes/no question | `ai` | `ai-verdict` |
| Scheduled command | `shell` | `always` |
| Scheduled AI report | `shell` (`echo`) | `always`, report action |

Templates live in `ui/src/lib/monitor-templates.ts`.

Monitors can also be created from a session: ask the in-session AI (for example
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
- **Run now** — an immediate check/action cycle. While a check is queued or
  running the button reads **Queued…**, **Checking…** or **Running action…** and
  is disabled. If an earlier action's outcome is uncertain, you are asked
  before retrying a possibly duplicated action.
- **Stop** — cancel a running or scheduled monitor, after confirmation.
- **Logs** — run history and execution insights. Each run shows its status,
  time, duration and a summary: `Condition met → <action result>`,
  `Condition not met · <signal>` (e.g. `exit 1`), or the check failure. Each
  run keeps the tail (up to 8000 characters) of the check's captured output —
  shell stdout+stderr, HTTP body, AI reply or CI status — in an expandable
  **Output** block (the newest run is expanded); runs without output say
  **No output captured**. Open logs refetch whenever the monitor changes.
- Trash icon — delete the monitor and its run history, after confirmation.

While any action on a card is in flight, all of that card's actions are
disabled (with a tooltip saying why) and shown greyed out. Only actions valid
for the monitor's state are offered — for example, a finished one-time monitor
has no **Run now** or **Pause**.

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
