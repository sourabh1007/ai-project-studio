# Console control

AI consoles (Copilot, Agency and Claude sessions) can drive the IDE through the
built-in **AI Project Studio** MCP server. Every capability has its own on/off
switch, an optional "ask me first" approval, and a typed `ide_<id>` tool.

## Where to find it

**Settings › AI & tools › Console control**

- **Let consoles control the IDE** turns the whole feature on or off.
- Each capability has **Allowed** and **Ask me first** switches. Changes apply
  immediately; new consoles pick up the tool list.
- **Setup questions** holds the answers the IDE types when a CLI asks a startup
  question (see below).

## What a console can do

| Tool | What it does | Asks first by default |
| --- | --- | --- |
| `ide_get_context` | The session's folder, feature, branch, pull request and the files it created or edited | |
| `ide_describe_screen` | The active page, open tabs and selected tab | |
| `ide_navigate` | Switch page (workspace, planner, skills, mcp, automations, usage, agents, settings) | |
| `ide_toggle_sidebar` | Show or hide the sidebar | |
| `ide_open_settings` | Open Settings, optionally at a section | |
| `ide_open_file` | Open a file beside the console as a live view: HTML, Markdown, SVG and images render; other files show source. `popOut: true` opens its own window | |
| `ide_reveal_file` | Show a file or folder in the OS file manager | |
| `ide_open_url` | Open an http(s) link in the default browser | |
| `ide_open_session_changes` | Open this session's Changes, PR preview, Change graph or Code graph | |
| `ide_notify` | Show a notification | |
| `ide_start_review` | Open the Review Board for this session's (or a given) feature and start a review | yes |
| `ide_create_planner_task` | Add a Task Tracker task | yes |
| `ide_set_theme` | Light, dark or system theme | |
| `ide_set_metasession_pool_size` | Keep 0–32 warm metasessions ready | yes |
| `ide_capabilities` | List the capabilities and their switches | |

A switched-off capability tells the console how to switch it back on. If no IDE
window acknowledges within `ideControl.ackTimeoutMs` (5 s), or the command
(including approval) exceeds `ideControl.responseTimeoutMs` (2 min), the
console is told so.

## Files and links in the console

- **Ctrl+Click** (Cmd+Click on macOS) a web link to open it in the browser, or
  a file path (absolute, relative to the session folder, or `path:line`) to open
  it beside the console. In a popped-out console the file opens in its own window.
- The right panel's **Preview** tab lists **Files from this session** first,
  including files outside the repository. Branch changes the session did not
  make are folded away.
- An open file re-reads every two seconds and when the session reports an edit;
  an unchanged file keeps its view. HTML runs in an isolated, origin-less frame.

## Setup questions

A CLI may ask to trust the folder, press Enter, or confirm `[y/N]` on startup.
A queued task waits until the CLI is ready, and the console shows "Answer the
CLI setup question". To avoid getting stuck:

- Enable a suggested answer (all are off by default), or add your own: a
  pattern to match and the keys to type (`{enter}`, `{up}`, `{down}`, `{tab}`,
  `{esc}` and plain text).
- At most five answers are typed per launch; anything no rule matches still
  waits for you.

## How it works

`backend/src/ide-control/` holds the capability catalog (`IDE_CAPABILITIES`),
the config trio (`ideControl` namespace) and the service. A console's MCP tool
calls `POST /api/ide/commands` with the Studio control token. The token is
stored in the app data directory (`studio-control-token`, user-only) and reused
across launches, so CLIs that loaded `mcp-config.json` before an app restart
keep working. The service
validates arguments and switches and publishes an `ide.command` event on the
event stream. The IDE window's command host
(`ui/src/features/ide-control/ide-command-host.tsx`) acknowledges it, waits for
approval when required, runs it, and posts the outcome back as the tool result.
Every request and outcome is logged.

To add a capability, add an entry to `IDE_CAPABILITIES` and a case to the
command host; the switch, approval and MCP tool are generated from the entry.

## Related

- [Sessions](sessions.md)
- [Monitors & Automations](automations.md) — the same MCP server creates monitors
- [MCP servers](mcp-servers.md)
