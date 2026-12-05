# Console control

AI consoles (Copilot, Agency, Claude sessions) can drive the IDE. Every
capability is a named hook with its own on/off switch, an optional "ask me
first" approval, and a typed tool in the built-in **AI Project Studio** MCP
server.

## Where to find it

**Settings › Console control**

- **Let consoles control the IDE** turns the whole feature on or off.
- Each capability has **Allowed** and **Ask me first** switches. Changes apply
  at once; new consoles pick up the tool list.
- **Setup questions** holds the answers the IDE types for you when a CLI asks a
  startup question (see below).

## What a console can do

| Tool | What it does | Asks first by default |
| --- | --- | --- |
| `ide_get_context` | The session's folder, feature, branch, pull request and the files it created or edited | |
| `ide_describe_screen` | The active page, open tabs and selected tab | |
| `ide_navigate` | Switch page (workspace, planner, skills, mcp, automations, usage, agents, settings) | |
| `ide_toggle_sidebar` | Show or hide the sidebar | |
| `ide_open_settings` | Open Settings | |
| `ide_open_file` | Open a file beside the console, live: HTML, Markdown, SVG and images render; other files show their source. `popOut: true` opens it in its own window | |
| `ide_reveal_file` | Show a file in the file manager (desktop app) | |
| `ide_open_url` | Open an http(s) link in the browser | |
| `ide_open_session_changes` | Open Changes, Preview, Change graph or Code graph for this session | |
| `ide_notify` | Show a notification | |
| `ide_start_review` | Start a Review Board review of this session's (or a given) feature | yes |
| `ide_create_planner_task` | Add a Planner task | yes |
| `ide_set_theme` | Light, dark or system theme | |
| `ide_set_metasession_pool_size` | Keep 0–32 warm metasessions ready | yes |
| `ide_capabilities` | List the above with their switches | |

A switched-off capability answers the console with how to switch it back on.
If no IDE window is open, or nobody approves in time, the console is told so.

## Files and links in the console

- **Ctrl+Click** (Cmd+Click on macOS) a web link to open it in the browser, or a
  file path (absolute, relative to the session folder, `path:line`) to open it
  beside the console. In a popped-out console window the file opens in a window
  of its own.
- The right panel's **Preview** tab lists **Files from this session** first —
  including files outside the repository, like a deck under the CLI's
  session-state folder. Branch changes the session did not make are folded
  away so they never read as its work.
- An open file re-reads every two seconds and when the session reports an edit;
  an unchanged file keeps its view (a presentation keeps its slide). HTML runs
  its scripts in an isolated, origin-less frame.

## Setup questions

When a CLI starts it may ask to trust the folder, press Enter, or confirm
`[y/N]`. A queued task waits until the CLI is ready, and the console shows
"Answer the CLI setup question". To never get stuck:

- Switch on a suggested answer (all are off by default), or add your own: a
  pattern to look for and the keys to type (`{enter}`, `{up}`, `{down}`,
  `{tab}`, `{esc}` and plain text).
- At most five answers are typed per launch; anything no rule matches still
  waits for you.

## How it works

`backend/src/ide-control/` holds the capability catalog, the config trio
(`ideControl` namespace) and the service. A console's MCP tool posts
`POST /api/ide/commands` with the per-launch control token. The service
validates the arguments and the switches and publishes an `ide.command` event
over the event stream. The IDE window's command host acknowledges it, waits for
approval when required, runs it, and posts the outcome back, which becomes the
tool's result. Every request and outcome is logged.

To add a capability, add an entry to `IDE_CAPABILITIES` and a case to
`ui/src/features/ide-control/ide-command-host.tsx`; the switch, approval and MCP
tool come for free.

## Related

- [Sessions](sessions.md)
- [Automations](automations.md) — the same MCP server also creates monitors
- [MCP servers](mcp-servers.md)
