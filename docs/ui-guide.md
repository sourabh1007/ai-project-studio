# UI guide

The UI is a React + Vite SPA in `ui/`. It talks to the backend over HTTP (REST), Server-Sent Events (live usage/session updates), and a WebSocket (interactive terminal).

> This is the **technical** UI reference (what components are mounted where). For
> user-facing how-tos of each view, see the [feature guides](features/README.md).

## Session administrator permissions and native sign-in

New sessions default to standard OS permissions. On Windows, select **Run as
administrator** in New session, or use **Session permissions** above an existing
terminal. Confirmation requests Windows UAC for a dedicated, embedded PTY host,
not the desktop or backend. Tools spawned by that session inherit administrator
rights. Switching back to standard permissions restarts only that CLI; running
commands are interrupted and unsent input is never replayed.

Elevated sessions show a shield icon beside their name in Explorer, workspace
tabs and split-pane headers. Its tooltip says **Administrator session**. The
indicator follows current permissions, disappears after switching to standard
or losing the administrator host, and does not mark other sessions elevated.
Use the session's **Actions → Reopen as administrator** in Explorer or its tab
actions to reopen the existing session with confirmation and UAC, without
creating another session. Cancel keeps its existing permissions and terminal.

UAC cancellation, denial and timeout leave an existing terminal running. An
authenticated, bounded named pipe carries the terminal's environment, input,
output and resize events; provider credentials are not placed in process arguments.
Elevation requires the same Windows account to preserve its profile and native
credential stores. It is unavailable off Windows or when the entire app is
already elevated. A terminated administrator host requires a new explicit
request; reconnects, recovery and app restarts never silently open UAC. App
restart resets the choice to standard. A cancelled new-session launch retains
its session record, and Retry reuses it rather than creating a duplicate.

New session rechecks the active CLI before creating a record or requesting UAC.
If selection is missing or unavailable, **Choose active CLI** opens the existing
confirmed selector without discarding the prompt or administrator choice.
CLI changes and window focus refresh stale form state; no provider is silently
activated or substituted during launch.
Choosing a CLI from this form does not automatically open another console:
**Open session** retains control of the prompt and requested permissions.

By default, interactive Agency sessions remove the IDE-injected GitHub token and Git helper
overrides while retaining user-supplied values, native Agency credentials,
profile paths and telemetry. Headless credential-source settings are unchanged.
Agency company plugins can require an enterprise managed GitHub account distinct
from the personal account used by Studio. If that account is not saved locally,
complete Agency's native sign-in prompt; passing a personal token cannot grant
company access. Authentication failures and ordinary MCP startup messages are not
classified as temporary provider failures.

## Multiple GitHub accounts

Use **Add account** or **Manage accounts** beside the GitHub identity
in Settings to keep personal and enterprise managed
accounts signed in together. Device sign-in saves another native `gh` account;
it does not sign out the existing accounts. Verify the account shown on GitHub's
browser approval page. Adding an account may change `gh`'s default account,
which remains Studio's account for repository/PR APIs and background work.

Account actions use compact identity rows; saved accounts and connection details
stay collapsed until requested. Long identities retain full accessible labels,
and large organization lists scroll within the account area.

If GitHub CLI reports **failed to move active token in keyring**, Studio checks
whether the new account's token was already saved in the native per-user keyring.
Only after verifying the token and its GitHub identity can it repair the CLI's
active-user metadata and verify the default token lookup. Failed verification
restores the previous selection when possible and reports rollback failures.
It never falls back to plaintext token storage or signs out other accounts.
This native credential-store message is not a measurement of free application RAM.

New session stays minimal: optional prompt, administrator permission and an
informational active-CLI label. It uses that CLI's native/default credentials;
provider and GitHub-account controls are managed in Settings, not this form.
Existing sessions with an explicitly saved account retain it. Its username,
never its token, is persisted with the session and shown in
**Session details**. Each terminal obtains that account's token using
`gh auth token --user`; concurrent sessions never switch `gh`'s default or
overwrite one another's credential environment. The choice survives reconnects,
recovery and permission restarts, including administrator sessions. A failed
UAC attempt retains both the account choice and the original session record.

**CLI/default credentials** preserves the previous provider-native behavior.
An explicit account instead supplies that session's GitHub tools and Git with
its selected token; CLI-specific authentication, billing identity, company SSO
and organization authorization may still require native sign-in. Account
selection does not change Git commit author configuration or grant additional
repository permissions.

Sign-out targets one account, leaving the others saved. Removing or losing an
explicitly selected account prevents its session from launching again; Studio
never substitutes another login. Running processes can retain credentials until
they exit, and native `gh` logout may revoke their token. Sign the same account
back in before reopening its sessions, or create a new session with another
account. Studio does not modify the identity of an already-created session.

## Desktop startup

Development UI rebuilds preserve previous hashed assets so open windows can
still load their lazy panels. If an interface asset is unavailable, the error
boundary offers **Reload app** instead of repeating a cached failed import.
Reload is explicit, not automatic, to protect unsent input.

The Electron shell shows a branded startup window before starting local services.
It uses the 1024px app icon, animated loading indicators, persisted light/dark
appearance, and reduced-motion preferences. The displayed milestones follow
actual startup: desktop settings, local backend readiness, and interface loading;
there is no simulated percentage or artificial delay.

The main window stays hidden until React restores the initial view, its lazy
panels, console connection and visible prompt history, then paints. A
sender-scoped readiness signal replaces the premature HTML-load handoff, so
individual component skeletons stay behind the one animated startup screen.
Provider selection and recoverable loading errors remain actionable rather
than waiting for an impossible successful load.
Startup errors remain visible with an explanation and a close control. Closing
the startup window uses the same cooperative backend shutdown as the main app.
Missing Node.js or an early backend exit is reported immediately rather than
waiting for the readiness timeout. Cold backend initialization has a bounded
120-second readiness budget, separate from the interface's 30-second budget.
`CW_STARTUP_TIMEOUT_MS` explicitly overrides both. Readiness still requires the
spawned child's launch identity and compatible protocol; waiting longer never
replaces a live child or adopts another server on its port.
Startup failures write a bounded
`desktop-startup.log` in the desktop user-data directory; the error shows its
location. Each failed launch replaces that diagnostic file.

If no backend process could be started, the desktop closes normally. If the
backend has already exited without confirming cleanup, **Close app** is available
in a warning dialog. This closes only the desktop; it does not claim cleanup
succeeded, restart the backend, or launch an installer. **Keep open** preserves
the error screen without an ongoing closing animation. A still-running backend
continues to require cooperative cleanup.

Normal close, relaunch and update cleanup show one opaque **Closing AI Project
Studio** screen, with a themed power emblem, a gentle orbit animation, an
indeterminate loading bar and a friendly wrap-up message. It explicitly waits
for shutdown confirmation rather than claiming that cleanup already finished.
The workspace stays mounted beneath it, so disconnected panels do not
flash while services stop. A cancelled or failed close restores the existing
interface. Reduced motion is respected; no fake completion percentage or
artificial shutdown delay is added.

Development launches connect to the existing server rather than spawning a second
backend. Assets and the isolated preload live in `desktop/startup/`; lifecycle
coordination is in `desktop/startup-splash.cjs` and `desktop/main.cjs`.

## What's actually mounted

### Loading and navigation

After its first visit, the workspace stays mounted when another page is open.
Returning from Planner, monitoring or a launch action preserves Explorer
expansion, scroll position and terminals instead of restoring every tab again.
Hidden workspace dialogs release their focus trap and do not cover another page.
Hidden `useAsync` readers pause and revalidate on return without clearing loaded
rows. Feature deletion queue updates do not restart workspace restoration;
successful changes reconcile affected tabs, and tree moves refresh only their
source and destination features.

### Live state and shared reads

The SSE stream feeds one window-wide store (`ui/src/lib/live-store.tsx`).
Events are reduced immediately, but subscribers are notified at most once per
~50 ms batch, so a burst of events causes a single render. `App` only keeps
the stream connected (`useLiveStreamConnection`) and never re-renders for live
events. Read live data through `useLiveSelector(selector, { equal })` and select
the smallest slice you show (use `shallowEqual`/`pickEntries` for derived
objects); `useLiveState`/`useUsageStream` re-render on every batch and are for
popouts only. Components that still accept an explicit `live` prop (tests,
popouts) pass it to `useLiveSelector({ live })` or wrap a subtree in
`LiveStoreProvider`.

The provider bootstrap is shared too: call `loadProviderBootstrap(api)` (or the
`useProviderBootstrap()` hook) instead of `api.getProviderBootstrap()`.
Concurrent callers share one request and results younger than 10 s are reused.
Pass `{ force: true }` after an action (install, selection, retry, auth change)
to fetch current state; CLI selection events update and invalidate the cache.

The eight main pages share the branded orbit animation for initial loading.
Inline and background work use its compact variant with an operation-specific
message. Progress percentages come only from completed/total loading steps,
not estimated time; unknown-duration work stays explicitly indeterminate.
Longer panel loads display elapsed time. Loading indicators count as essential
feedback: with OS reduced motion (for example Windows **Animation effects** off)
or the app's **Reduced** motion, they keep a calm steady rotation and progress
sweep without pulsing, so a working app never looks frozen. Only the app's
**Motion: Off** makes them static, with a note that progress stays live.

Page snapshots are memory-only, scoped to the current API client, limited to
64 entries and expire after one minute. Cached lists and reports render
immediately while a fresh request revalidates them; refresh messages identify
previous results, and errors retain retry controls. MCP snapshots are also
provider-scoped, and configuration mutations remain disabled until a fresh
configuration succeeds. These snapshots are not an offline source of truth
and are never persisted to disk.

Page code is split per view but warmed one view at a time during idle periods
about a second after startup, and immediately when a dock icon is hovered or
focused. A warmed view renders on the first pass when selected, with no loader
flash; a view whose code is still downloading shows the shared branded loader.
Failed warm-ups are silent and retried by real navigation. View switches use a
short opacity-only fade so the WebGL terminal never blurs mid-switch.

A session console shows a decorative branded loader (**Opening console**,
**Launching CLI** or **Re-attaching console**) only while it is connecting and
before the CLI has written any output. It never intercepts input, disappears as
soon as output arrives, and never appears while the CLI is waiting for an answer;
the status line remains the accessible announcement of state and elapsed time.

Console rows keep the layout the CLI drew. xterm's reflow is disabled
(`lib/terminal-reflow.ts`) because CLI TUIs draw fixed-width rows with
right-aligned timestamps and a right-edge bar. Re-wrapping those rows when the
window is resized, maximized or restored would split them, leaving bars in the
middle of the console, or join full-width rows together. Scrollback is clipped
when the console narrows and reappears intact when it widens. Visible rows are
trimmed to the new width because the CLI repaints them after every resize.

Full-screen CLIs (Copilot and Agency run in the alternate screen) draw their own
scrollbar in their last column, so the PTY must always match the visible
console. If it is wider, each CLI row wraps and the scrollbar lands mid-console.
Another console on the same session, such as a pop-out window, can resize the
PTY. Each console therefore re-sends its size when you scroll, type, click, or
return to the window (at most once a second). Scrolling sends it before the
scroll keys, so the CLI redraws at the right width first. The backend ignores a
resize that doesn't change the size, so the re-send causes no redraw.

The dock's account button shows the signed-in GitHub profile picture (from the
login's public GitHub avatar), falling back to initials when the picture cannot
load and to a generic icon with a sign-in cue when signed out. It opens an
**Accounts** dialog with the same GitHub and Azure DevOps controls as Explorer's
**Accounts** footer, whose summary also shows the picture and login. Both share
one identity check per API client, refreshed on focus, on in-app sign-in/out
and once a minute. Microsoft accounts show initials; no profile photo is fetched.

The Explorer header's **Locate active tab in Explorer** icon reveals the active
workspace tab in the tree. It expands the relevant repository, parent features
and nested folders, then scrolls to and highlights the session, feature,
repository or attached agent without switching tabs. Review batches locate their
parent feature. Other branches retain their expansion state; unavailable items
report a short status instead of opening a different item.

The CLI picker sits immediately above the theme icon in the activity bar and
is also available in the command palette. **Ctrl+Shift+L** (Windows/Linux) or
**Cmd+Shift+L** (macOS) opens it even while the embedded terminal is focused;
IME composition, existing dialogs and ordinary text composers retain ownership.
Settings → CLI can change the chord to **Ctrl/Cmd+Shift+Y** or disable it.
Agency appears automatically when the internal-network probe succeeds, and is
hidden otherwise. Network visibility is not authorization: Agency still
enforces its own authentication. Microsoft sign-in alone never exposes it;
Copilot and Claude require no Agency installation or internal credentials.

Each CLI has an initially collapsed **IDE feature readiness** checklist.
Settings groups **Installed** and **Not installed** CLIs with each provider
collapsed initially. Expand a provider for its configuration; installation
instructions and documentation live behind small information buttons.
CLI preferences, switching requirements and other tools are collapsed separately.
The chooser uses separate, padded provider cards and shorter action labels;
Agency is labelled **Microsoft internal only**. Diagnostic details are
collapsed separately. These are Studio readiness states, not a native CLI
capability score.
Amber warnings mean supported features need installation, credentials or other
setup; a pending check is not reported as unsupported. **Studio integration
needed** is an amber application-integration state, not a red unsupported
native feature. A missing Claude installation is setup-required, not unsupported.
The chooser scrolls within the window when lists are expanded or zoomed.
Native-style icons distinguish CLIs, installation status and actions without
relying on color. Cards have a short staggered entrance and checklist expansion
fades in; OS reduced-motion and Studio Reduced/Off settings disable this motion.
The chooser's ready heading uses a terminal icon, not a perpetual loading symbol.
Unavailable AI controls are hidden by default; Settings → CLI →
**Show unavailable IDE features (experimental)** reveals them without claiming
support or starting any work. Attempts can still fail, and backend/native
safety checks remain enforced. Manual planning, PR imports, and configuration
remain available.

CLI readiness also distinguishes interactive from automated execution. Agency
and Claude use native CLI configuration and permissions for agents, summaries
and planners by default; invoking these features can start native MCP servers
or request native sign-in. Text-only tasks still explicitly disable model tools.
Copilot-backed prompt mode includes its mandatory startup approval flag, but
an empty available-tool list and deny-all rule override it for no-tools turns.
The `mcp.headlessPolicies` setting selects `native` or `isolated` for each CLI;
restart after editing. Copilot defaults to isolated mode. Optional isolated
Agency refuses unverifiable zero-MCP startup; isolated Claude requires supported
API/cloud credentials and no conflicting managed MCP configuration.
Claude's native version and sign-in are verified only after it is selected; a
dormant provider is not falsely described as having invalid credentials.
A registered/installed provider is not a promise of every capability.

Startup asks which eligible CLI to use. **Remember me** is opt-in; remembered
legacy choices continue to work. Settings → CLI exposes this preference,
installation commands, executable/argument configuration and default models.
Switching requires confirmation before stopping interactive CLI work. Save
unsent text first. The switch waits for confirmed exit, refuses unsafe
background work, and preserves every provider's sessions and history. In the
current feature it resumes the newest compatible conversation or opens an
empty new session; it never submits another provider's old prompt.

`ui/src/App.tsx` renders eight top-level views (selected from the activity bar):

- **Workspace** (`features/workspace/`) — the IDE shell: explorer sidebar, session tabs, embedded terminal, new-session form, import-session panel, feature dashboard tabs.
- **Planner** (`features/planner/`) — dated tasks/backlog, imports, summaries, exports and workspace launch recovery.
  **AI summary** pre-fills an editable, recommended prompt for the chosen Day, Month or Year
  (a stand-up update, a monthly report or a year-in-review, each with fixed Markdown sections).
  Switching scope swaps the prompt unless you edited it; **Reset to the recommended prompt**
  restores it. The defaults live in the backend `plannerSummary.defaultGuidance` config
  (`GET /api/planner/summary/guidance`). The backend sends each task's status, date,
  priority, title, PR link and clipped notes, with done/open totals worked out in code, and
  tells the model to use only those tasks.
- **Skills** (`features/skills/`) — manage/tag reusable instruction skills.
- **Automations** (`features/automations/`) — monitor and manage background monitors and tracked subagents.
- **MCP Servers** (`features/mcp/`) — manage Model Context Protocol servers and their tools per provider.
- **Usage** (`features/usage/`) — workspace/IDE metasession analytics and retained usage.
- **Agents** (`features/agents/`) — Review Board, New Task and Bug Bash prompts/configuration/usage.
- **Settings** (`features/settings/`) — app configuration.

> **Not mounted (legacy/dead):** `features/feature-board/`, `features/feature-detail`, and `features/session-panel/` are not reachable from `App.tsx`. Treat them as historical; don't rely on them for current behavior.

## Feature areas (`ui/src/features`)

### Planner import filters

Import tasks supports ADO work items/PRs and GitHub issues/PRs. Both PR sources
offer **My PRs**, **Assigned to me**, **All PRs**, and **Team**, matching Open
Pull Request. My/assigned/all scopes use the existing provider query; Team
refines the returned all-PR list using the same saved roster and review-age
ordering as Open Pull Request. GitHub issues offer my/assigned/all server scopes.
Each source keeps its saved scope separately.

ADO work-item assignment, state, area, iteration and tag filters are sent together
on **Apply filters** (or Enter), not on each keystroke. Area/iteration include
children; a blank state excludes completed states. Work items belong to the
repository's ADO project, not only that repository. Applied facets are saved.
**Reset filters** restores assigned-to-me work items or all open PRs/issues;
it does not erase the shared team roster.

Every source also has an explicitly labeled **Search loaded …** field, applied
on submit. Search and Team are local refinements, not repository-wide searches:
providers may cap returned lists. The dialog explains this and shows
shown/loaded counts; narrow server scopes/facets to retrieve a different set.
Changing sources/repositories clears local search and selection. No unsupported
provider search parameters or implicit searches over truncated lists are used.

### Usage time frames

**Day**, **Week**, **Month**, and **Year** select the current UTC calendar
period, not just chart grouping. Weeks start Monday. Cards, model/provider/MCP
breakdowns, the activity calendar, skill activity, and operation insights share
the displayed date window in both Workspace and IDE scopes. Shorter periods
use daily buckets; Year uses monthly buckets. Date ranges have an exclusive end.
While refreshing, the previous snapshot keeps its original window label;
failed or late requests cannot relabel or replace it with another period.

KPI numbers ease to new measured totals over 400 ms. Reduced/off motion updates
immediately, screen readers receive the exact final value, and unavailable
billing is never displayed as a zero. The bounded metasession feed filters by
usage-capture time, not operation-start time, and is not a complete usage ledger.

### Prompt usage

Each editable and read-only entry in **Settings > Prompts & Commands** has a
small Usage icon. It opens **Usage** with that prompt selected. **Prompt usage**
uses the displayed UTC time frame and covers IDE template requests plus
workspace skill context independently of the Workspace/IDE accounting tabs.
Opening, editing or saving a template does not record a use or start AI.

New task-plan, summary, repository-analysis and settings-assistant requests
persist stable template identities with their operations, including failed
attempts. Skill context records **prepared** separately from successfully
**injected** instructions/removals; neither claims model invocation. Custom
skill removal text does not count as use of the default removal template.
No prompt text is added to the attribution ledger, and earlier requests remain
unattributed rather than being presented as zero usage.

The view charts events by day and reported tokens/AIC by request, showing
unknown metering as gaps. A request using multiple templates is counted once
in **All attributed prompts**; its per-template metrics represent shared
participation, not additive spend. Reused warm sessions use immutable
request-response metering, never whole-session totals; unavailable per-request
billing stays unavailable. Dedicated cold operations may receive late captured
usage. The latest matching events are bounded by `metaOperations.maxPageSize`;
truncation and reported/total counts make partial charts explicit. **Refresh
prompt usage** rereads the ledger without starting any operation. Unified
Usage totals remain the accounting authority.

### Monitor check outcomes

**Watching** means the monitor remains scheduled, not that its latest check
succeeded or the watched task finished. A failed check leaves its condition
unknown; the card distinguishes that failure from the next scheduled retry.
Timeouts show a readable duration and preserve unconfirmed CLI-shutdown warnings.
Missing provider diagnostics are explicitly unavailable, not guessed to be an
authentication or task failure. Raw errors remain under **Technical details**.
Logs distinguish **Checked** (including a negative verdict/no action) from
**Action completed**, **Check failed**, and **Action failed**, without repeating
“Checked” prefixes. Opening logs never runs a check.

### Session names

**Rename** prefills and selects the current displayed title, including generated
titles. Names are limited to 120 characters; Enter saves and Escape cancels.
Persisted names remain authoritative after refresh/reload even when an older
live session snapshot still contains the generated name. Runtime status and
other live fields continue updating.

### Skill and MCP telemetry

**Usage** and feature dashboards show skill activity separately from MCP servers.
The skill table filters **Repository**, **IDE**, **CLI**, and **Not identified**
sources and keeps same-named skills from different repositories/providers
separate. Repository worktree copies share their repository-relative skill
identity. CLI and repository invocations come from explicit `skill.invoked`
events, not guesses based on prompts, file reads, or available skill lists.
Historical and live events share the existing bounded provider-log reader;
durable event identities prevent replay double-counting.

IDE library skills record **Context prepared** at development bootstrap and
**Context injected** only after a successful live-terminal injection. These
are guidance-delivery activities, not proof of model execution, and are never
merged into CLI invocation counts. Merely tagging a skill does not count as
an invocation. Historical IDE applications before telemetry was enabled are
not reconstructed from today's attachments.

Each skill shows uses, distinct sessions, last activity, and tokens/AIC only
when explicitly attributed to that skill. Unknown usage is **Not reported**;
measured zero stays zero, and incomplete metric coverage is marked **partial**.
Session/turn totals are never allocated between skills or MCP servers.
MCP tables and rankings no longer show model-token metrics.

Skill snapshots cover the latest `skillUsage.maxEvents` events in the selected
workspace, IDE-metasession, or feature scope (5,000 by default, capped at 10,000).
In Usage, the selected calendar window filters events before aggregation and
limiting. Standalone feature dashboards retain their independent recent-event
window. A notice identifies truncated history; older events remain persisted.
**Refresh skills** reloads the snapshot.
Payloads and skill contents are not persisted by this telemetry.

### Session checkout and startup

New non-PR sessions use the repository's existing checkout on its default branch.
Sessions under a feature with one planned New Task reuse that task's worktree;
PR sessions reuse the feature's existing PR checkout. Normal session startup does
not clone, fetch, add a worktree, generate a session branch or detach HEAD.
Multiple sessions share the same working directory: branch changes, commits
and edits are visible to all of them. Branch selection is serialized per
checkout to avoid concurrent index locks. Git refuses a switch that would
overwrite local edits; the app never resets or stashes them. Existing managed
checkouts always keep their current branch and files, without a replacement
confirmation. A deleted checkout is restored automatically from its last
registered Git HEAD (including detached commits), or its recorded branch if
that metadata is unavailable. If neither is available locally, recovery fetches
the recorded ref, falling back to remote `master`, and creates a worktree at
the original location. Recovery uses detached HEAD so it cannot move a branch
used by another checkout. Deleted uncommitted files cannot be reconstructed.
Locks, permissions and fetch failures are reported; no checkout is discarded
or unlocked automatically. The primary clone is never replaced. See [New Task](features/new-task.md#where-the-work-lives)
for recovery behavior. When several task checkouts exist, the terminal asks
which branch/path to use and remembers the selection for that session. Cancel
leaves the session unbound. Cross-feature moves offer a destination worktree
picker and clear the previous binding without deleting its checkout.

Reconnecting to a running terminal does not switch branches. Previously
started shared sessions retain the checkout's current branch when reopened.
Existing recorded per-session copies are preserved, not deleted or migrated.
The Worktrees manager continues to expose legacy copies for cleanup.

In **Settings → Worktrees**, removals run independently (up to three at once),
with queued, deleting and retryable error feedback on each row. Other rows and
the rest of the app stay usable while Git and filesystem cleanup run
asynchronously. Refresh preserves pending rows and does not resurrect completed
removals from an older response. The backend also bounds and deduplicates
removals, refuses busy or primary checkouts, and never bypasses a linked
worktree's Git removal failure by forcibly deleting its files.

Startup shows real checkout progress, a spinner and elapsed time.
Reconnecting views join the same preparation job rather than duplicating it.
Disconnecting a view stops its terminal launch wait but lets shared preparation
finish. Failures display the actual reason and offer **Reconnect**, without
replaying input. A `master` recovery fallback is explicitly shown in startup progress.

`sessionWorktree.gitTimeoutMs` defaults to 20,000 ms for metadata commands;
`checkoutTimeoutMs` is 600,000 ms for switching branches in large checkouts, with
`checkoutWorkers` set to 2. `terminal.launchTimeoutMs` limits an individual
launch wait to 660,000 ms. A WebSocket not acknowledged within 30 seconds offers
retry instead of showing an indefinite connection spinner.

Optional repository-context refresh does not hold CLI startup indefinitely.
`repositoryContext.launchContextWaitMs` defaults to 250 ms; a slower refresh
continues in the background and the session starts without that optional
context. Delays and failures are logged. This budget does not bypass checkout
readiness or provider authentication.

### Prompt and task editing

**New session** accepts an optional initial prompt. Ctrl+Enter on Windows/Linux
or Cmd+Enter on macOS opens the session; confirming an IME candidate does not
submit. An empty prompt is omitted. The backend sends a saved initial prompt
only on the first terminal launch, not when reopening or recovering a session.
Creation errors preserve the prompt. Cancel is disabled during creation;
Escape cancels only an empty, idle form.

If a new primary/shared-checkout session cannot switch branches and Git
confirms unresolved index entries, it opens the existing checkout instead.
The launch message explains that conflicts remain unresolved; no files or
index entries are reset, discarded or automatically resolved. Managed
task/PR checkouts are never redirected to a different branch.

Planner title/notes and New Task problem/context drafts survive view switches.
A late server response does not overwrite dirty or restored text, and a
successful save clears only the version that was saved. If local draft backup
is blocked or full, a warning asks the user to save or copy the text before
leaving. This warning is separate from backend save failures.

Planner's radar icon glows when auto tracking is enabled and pulses only
while processing recorded work (without animation under reduced motion).
Click it for a compact status panel with running/queued counts, the configured
check interval, workspace and repository names, enqueue/start times, and the
active phase (reading recorded activity or analyzing evidence). Evidence and
session counts appear only after a source snapshot has been read; these are
records considered, not a percent-complete estimate. The bounded queue holds
up to 16 waiting workspaces plus the active pass. Discovery can reorder work;
the list is not a promise of strict FIFO processing.

The last pass shows whether tasks were refreshed, evidence was unchanged or
absent, the workspace disappeared, a pass was cancelled, or a retry is waiting.
Retry times are earliest eligibility, not a guaranteed start; rediscovery or
new activity schedules another check. Queue entries are retained while paused.
Polling failures hide stale active/queue details and label the last result as
last-known. The collapsible explanation retains the credit/evidence caveats.
Errors and the last successful update are shown in local time. No update this launch can mean there
is no new evidence; an unchanged timestamp alone does not indicate failure.
Updates reflect successful tracking passes, not independently verified task
completion. Status refreshes every 15 seconds while the window is visible.

Use **Export > Tracked work by period...** to download generated tracked tasks
for a selected day, Monday-Sunday week, or calendar year as Markdown, JSON, or
CSV, without another AI request. The reference date selects the period, using
assigned Planner dates across all repositories. Open and completed tasks are
included; backlogged and deleted tasks are excluded. Notes and current status
are exported, but raw transcripts and tracking evidence are not. Reported
completion is not independently verified. Ordinary day exports remain available.

Planner suggestions support arrow keys, Enter and Escape. IME composition does
not add or rename a task, repeated submission is guarded, and failed mutations
leave edits available with an error. Deleting a planner entry asks for
confirmation; linked workspace features and sessions remain intact. A temporary
reopen failure does not silently launch another task. An uncertain create
outcome is surfaced for reconciliation rather than blindly duplicated.
Launch ownership and reconciliation state survive switching views within the
same app window. Returning to Planner shows an existing launch instead of
starting another, and a launch started by a departed view does not steal focus.
Opaque operation keys also survive a full window reload, so retrying the same
unresolved create can recover the original resource instead of duplicating it.
Keys contain no prompt text. Unresolved intents are retained rather than
silently expired; reaching the bounded local capacity blocks new intents with
an explicit error. Damaged retry storage also blocks new creates and preserves
its original bytes: check the workspace for earlier operations before recovery,
instead of silently losing their retry identities.
If local cleanup fails after a confirmed create, the resource
still opens and a dismissible warning remains visible across view changes.

New Task supports Ctrl/Cmd+Enter to plan. Active-run fields remain readable and
selectable. Cancel waits for server confirmation before detaching the live
stream, so a failed cancel cannot make a running task appear idle. **New
session** opens the created session in a workspace tab and carries the saved
task problem/context as its initial prompt. Activity, diff and planner summary
dialogs use the shared Escape, focus-trap and focus-return behavior.

### Prompt history

The session's Prompt history pane includes a search box that instantly filters
the full prompt and response text, ignoring case and surrounding whitespace.
The docked pane and full-screen history share the same query and show matching
and total counts. **Clear search** restores the full list. Live polling keeps
the active filter applied as new prompts and responses arrive; changing sessions
clears the query. Loading, empty history, failed requests, and no search matches
remain distinct states.

Both history views list the newest prompt first, including live turns.
In a prompt's detail dialog, **Full screen** beside the response's copy/download
controls expands only the response to a screen-sized reader. **Restore** returns
to the prompt-and-response view; Escape or Close dismisses the dialog. Live
response updates and copy/Markdown/HTML exports remain available while expanded.

History requests are cancellable and time-bounded. A failed refresh retains the
last loaded turns with a stale-data notice and **Retry**; an unavailable CLI
store is an error, not an empty history. Polling pauses while the window is
hidden and resumes on visibility or network recovery. Session changes cancel
the previous request and clear its search and selected detail.
Failed live-log reads also return an unavailable error rather than replacing
a newer live turn with SQLite history that may be one turn behind.

### Reviewing a session's changes

The right pane's header is a tab bar: **Preview**, **Change graph**,
**Code graph** and **Prompt history**, each with its own panel and a one-line
description of what it shows under the tabs. Collapsed, the pane's edge shows one vertical tab per
view; clicking one opens the pane on that view. Preview reads the checkout
the session's console was actually started in; when the console is not running
it falls back to the session's bound worktree, then its feature's checkout.

**Code graph** is shown for PR consoles (their feature runs in the PR worktree)
and, for other consoles, once the console asks for it (`ide_open_session_changes`
with `view: code-graph`; remembered per session). See
[features/console-control.md](features/console-control.md).

**Preview** (`preview-panel.tsx`) first lists **Files from this session**: every
file the session created or edited, inside its folder or not (a deck under the
CLI's session-state folder), tagged *preview* when it renders and *outside
folder*. Clicking one opens a live **file tab** beside the console
(`session-file-view.tsx`, kind `file`): rendered (HTML runs its scripts in an
isolated frame), or its source, re-read every two seconds and on each reported
edit, with pop-out to its own window (also from a popped-out console). Below it,
Preview shows the pull request the session's
branch would open right now: the branch against its target (the remote's
default branch, else `main`/`master`) from their merge base, with the commits
since the target and every changed file, including edits not committed yet
(marked with a hollow dot). Files are shown as a folder tree like a pull
request's Files view: collapsible folders, single-folder chains merged into one
row (`Core/Diagnostics`), file type badges and +/− counts. It refreshes as soon
as the session reports a file edit (bursts coalesce) and every few seconds while
visible. Rows the session just added or changed slide in with a fading
highlight, the +/− totals pulse when they change, and a pulsing **Live** marker
shows for ten seconds after the last edit (motion settings turn the animations
off). Without a target branch it shows changes since the last commit.

Opening a file, or the PR icon, opens the read-only **PR preview**
(`preview-view.tsx`) side by side with the session's console, reopening the
console tab if it was closed. The console stays the active pane, selecting the
PR preview tab shows the same side-by-side layout, and clicking files in the
right panel switches the diff beside the console. The open diff reloads on each
refresh. In fullscreen it opens as a regular tab.

The PR preview is a full-width diff of the file selected in the right panel (it
has no file list of its own). For a file with edits not committed yet, a **PR
diff | Review edits** switch shows the uncommitted edits with **Accept**,
**Revert** and **Unstage** per hunk and per file (the same stale-change
protection and undo as the Changes review). The tab also shows **Undo** for the
latest revert and a commit box that commits only accepted changes. The PR diff
opens **side by side** by default (its layout is remembered separately from the
edit review's), with a narrow gutter and a divider so both sides fit beside the
console. Word documents (`.docx`) show their extracted text as a diff against
the PR's base (labelled "document" in the file tree); Markdown and other text
documents show a normal line diff.

The PR preview header is one compact row; its hint is in the tooltip. Markdown,
HTML, SVG and image files add a **Preview** mode that renders the file as it is
now: Markdown as formatted text, HTML in a sandboxed frame that runs no scripts,
SVG and images inline (`lib/file-preview.ts`, backend
`GET /sessions/:id/changes/preview/content`). **A−**, **A+** and the percentage
(reset) change the preview's text size, which is remembered. The commit box is
hidden by default; the **Commit** button in the header shows it (with the
number of accepted files). The full-screen button opens the console and the PR
preview side by side in full screen; in full screen, **Show side by side /
Show one tab** switches between the split and a single tab.

When none of the branch's changes came from this session they are folded into
**Branch changes not made by this session**.
 **Tests** switch in Preview, Change graph and Code graph (one shared,
remembered setting, `tests-toggle.tsx`) hides test files and test projects; the
totals are recounted without them and the switch shows how many are hidden.
Files are classified by the same path rules as the PR review's change graph.

**Change graph** lists the session's changed files as blocks grouped by
project, with the links found between them (type references and callers).
The diagram icon opens the diagram beside the console (`session-graphs-view.tsx`,
reusing the PR review's change-graph renderer). Clicking a block, in the right
panel or in the diagram, loads that file as a page in the same tab, like the PR
preview, not as a popup: concise AI bullets on what the file does and what
changed (generated on first click and cached until its diff changes), its
focused diagram and its diff. **← Change graph** returns to the diagram.

**Code graph** shows the reach of the change itself, not of the changed files:
the projects containing changed files, then only the projects whose code uses
the changed code. The changed code is worked out from the diff
(`change-symbols.ts`): types declared on changed lines, and the non-private
methods, properties and fields whose declaration or body changed, each with its
type (edits inside private members stay inside their type and reach no other
project). Uses are found with `git grep` (`usage-finder.ts`): a file counts
when it mentions a changed member together with its type, or a changed type.
Dependent projects are followed through `ProjectReference`s (up to eight
levels and 60 projects, with the rest counted), including references written
with MSBuild properties. Each project row shows which changed code it uses and
in how many files. Clicking a project opens the diagram beside the console with
the path from the change highlighted and a side panel of facts (changed files,
or the changed code it uses and how the change reaches it) and AI bullets on
its impact, risks and what to check, limited to this change.

The standalone **Changes** review (`changes-panel.tsx`, `changes-view.tsx`) is no
longer shown in the right pane; its review runs inside the PR preview. It lists
the uncommitted changes in the session's checkout (`ui/src/features/workspace/changes-panel.tsx`).
It works the same for Azure DevOps, GitHub and local repositories.

- **Scope:** **This session** shows the files the CLI reported creating or
  editing. **All in checkout** shows everything. New files elsewhere in the
  checkout appear only when **Include every new file in the checkout** is on,
  because scanning a large repository is slow.
- **Sections:** **Changes** holds unaccepted (unstaged) work and **Accepted**
  holds staged work. A partly accepted file appears in both.
- **Actions:** each row's **Accept** stages the file, **Revert** discards its
  unaccepted changes, and **Unstage** un-accepts it. **Accept all** and
  **Revert…** (with confirmation) apply to the listed pending files.
- **Undo:** every revert keeps the previous content so **Undo** can restore it.
  Undo is refused if the file changed again afterwards.
- **Branch:** the header shows the branch and ahead/behind counts. When the
  branch is pushed, it also links to the branch compare in Azure DevOps or
  GitHub.
- **Commit:** the commit box commits only accepted changes (Ctrl+Enter).

Opening a file, or the review icon, opens the session's **Changes** tab
(`changes-view.tsx`). It shows the file list and a side-by-side or inline diff
rendered by `react-diff-view`, loaded only when the tab first opens.

- **Hunks:** each pending hunk has **Accept** and **Revert**, and each accepted
  hunk has **Unstage**. Whole-file actions are in the toolbar.
- **Word highlighting:** changed words are highlighted, which helps prose
  documents such as Markdown. It is skipped for very large diffs.
- **Whole-file only:** new, deleted, binary and type-changed files support
  whole-file actions only. Conflicts and submodules are view-only.
- **Office documents:** `.docx` files show a read-only diff of their extracted
  text.
- **Stale actions:** the CLI may still be editing, so if the file changed since
  it was shown, the action is rejected and the diff refreshes instead of
  applying a stale change.
- **Refresh:** both views refresh every 5 seconds while visible and back off
  after errors.

### Explorer feature hierarchy

**New feature** in a subcategory's Add menu places only the new feature inside
that folder. Existing subcategories keep their owning feature, including nested
folders and after reloads; creating a feature does not move those records.

Recursive feature rows use stable feature-ID keys, not list positions. Inserting
or reordering siblings must not transfer loaded folders or persisted expansion
state between features, even when a new feature's folder request is slow or fails.

### Session diagnostics

Explorer usage badges use one background workspace snapshot, not one request
per collapsed feature. Features include nested features and subcategories;
subcategory totals also include features placed inside them. Badges keep tokens
available when charges are unknown: measured zero is `0`, partial charges are a
`>=` lower bound, and unavailable or not-yet-recorded charges are `n/a`.
Click a badge for input/output/reasoning tokens, charge reliability, missing
usage counts and reported USD estimates. Deleted sessions remain in feature
totals and appear as retained usage in the feature dashboard.

Explorer usage controls show only the shared usage icon, leaving room for item
names at every sidebar width. Hover for exact credits/tokens and billing status,
or activate the keyboard-accessible button to open full details. Icon-only
presentation never changes accounting.

Summary invalidations are throttled to one request per second, including
meta usage, stream reconnects and hierarchy changes. Failed refreshes keep the
last snapshot with an explicit stale notice and **Retry usage**. Snapshot queries
and hierarchy folding run in a bounded, cancellable worker; prompt-history
log scanning uses a separate bounded worker pool. History scanning is limited
by `copilotHistory.livePromptMaxScanBytes` (16 MiB by default).

Terminal replay retains viewport boundaries instead of interpreting all
cursor-addressed output at the latest width. `terminal.maxReplayGeometryBoundaries`
defaults to 128; older replay segments are trimmed when this limit is reached.
Clipboard failures are visible, and a delayed native write cannot overwrite a
newer copy or restore text after a clear. Native Windows/Mac clipboard and
renderer qualification still requires the installed-desktop regression checks.

Input stays in the **native console**; there is no separate prompt editor or
second draft/history store. There is no bottom input toolbar. A small
**Clear input line** icon sits at the bottom-right in a reserved gutter outside
the terminal text grid, without consuming console height. It sends Ctrl+A then Ctrl+K
to clear the current input line, including when its cursor is in the middle.
Use it at the CLI prompt; it does not send Enter or Ctrl+C, clear output, or
delete history. Multiline input remains owned by the CLI. History remains in
the existing **Prompt history** pane and the CLI's native recall shortcuts.
Multiple prompts can be submitted while a reply is running. History retains
each recent live prompt until the CLI store catches up, associates replies by
native originating-message IDs rather than arrival order, and labels waiting
prompts as **Queued**. Turn completion and duration stay with the corresponding
answer even when later prompts were entered first. Open response dialogs keep
following the same prompt as it streams and is persisted.
The normal connected-status row is hidden; startup, failures, lost heartbeat
and unacknowledged input remain visible. **Tab actions > Session details** and
**Terminal diagnostics** open details only when requested.
Clicking terminal output follows the native CLI's mouse behavior; **Alt+click**
uses xterm's cursor-movement fallback at the live viewport. Dragging still
selects text. This is terminal navigation, not a free-form document editor:
mouse-tracking CLIs, menus and multiline input can interpret movement differently.

**Tab actions > Fullscreen tab** fills the screen with the workspace without
restarting the CLI or changing the saved panel layout. Both side panels are
completely hidden on entry. The fullscreen tab strip has **Show explorer**,
**Show prompt history**, and **Exit fullscreen** controls; panels can be opened
and closed without leaving fullscreen. Escape also exits. Exiting restores the
normal panel and split-pane layout. Dialogs and tooltips stay inside fullscreen.

Session text pastes larger than 4 KiB of UTF-8 are saved as retained text files
instead of flooding the CLI composer. Both keyboard and right-click paste use
this path. Only a short file reference is inserted; the app never submits it
automatically. While saving, terminal typing is explicitly paused, but terminal
protocol replies and the rest of the IDE remain responsive. Escape, Ctrl/Cmd+C
or **Cancel text paste** cancels the pending paste without interrupting the CLI.
Focus/session changes, reconnects and a 15-second deadline also cancel it.
Failed or uncertain delivery never falls back to the full text or replays input.

The maximum paste is 4 MiB of UTF-8; larger content is rejected with instructions
to save and reference a file yourself. Storage is bounded to 64 files / 64 MiB by
default, configurable downward in `textAttachments`. **Settings > Diagnostics >
Retained pasted text** lists retained files and offers confirmed per-file deletion.
There is no automatic expiry: deleting a file can break active, past or resumed
prompts that reference it. Refresh the list after an uncertain deletion before
retrying. The provider may still request permission to read an app-managed file;
the IDE does not bypass the CLI's file-access policy.

**Settings → Appearance → Clarity** is an opt-in surface treatment with stronger
light/dark contrast, distinct panel headers, visible selection and keyboard-focus
indicators, and separated history rows. It does not change fonts, text sizes,
line heights, or the user's density and terminal preferences.

Settings tabs list editable settings first (**Tools & CLIs**, **Prompts &
Commands**, **Metasession**, **Console control**, **Workspace context**, **Configuration**), then
**Appearance**, then informational pages (**Network**, **System**). Settings
opens on the first tab; worktree and capacity links still jump to their pages.

Appearance is a compact form grouped into **Look & colors**, **Typography**,
**Layout & motion**, **Console** and **Planner quick-add**, followed by a
**Live preview** of a miniature IDE (live tokens: colors, fonts, weight,
density, radius) and a console (resolved scheme, terminal font, weight, size,
line spacing and all 16 ANSI colors). Simple choices use native selects; font
and scheme choices use dropdowns whose options render their own sample or
swatches, with grouped, keyboard-navigable listbox options.

- **IDE color scheme**: Studio default, Nord, Dracula, Solarized, Gruvbox,
  Tokyo Night, Matrix and Cyberpunk, each with light and dark variants. Schemes
  recolor surfaces, text, status colors and the status bar via `data-palette`
  (applied before first paint) and are declared after the appearance blocks, so
  Clarity/Futuristic keep only their non-color treatments. Light schemes keep
  the main canvas white and tint the chrome. Every text, status and accent preset
  pair in every scheme is contrast-tested at 4.5:1; custom accents still adapt
  only against the default panel.
- **Interface font** (17 choices grouped as system & modern sans, reading &
  accessibility, techie & sci-fi, and monospace) with an **Interface weight**
  of Light, Regular or Medium, plus a separate **Code font** for code blocks,
  diffs, paths and inline code.
- **Console color scheme**: **Match IDE** (default; follows the IDE scheme and
  theme, falling back to the Studio palettes) or Dracula, Monokai, Nord, One Dark,
  Tokyo Night, Catppuccin, Solarized, Gruvbox, GitHub light, Matrix, Amber CRT
  and Cyberpunk neon. The viewport padding uses the scheme background, and the
  text-color override still recolors only default (uncolored) output.
- **Terminal font** (22 monospace choices grouped as classic, modern coding,
  techie & wide, and retro & pixel) with **Terminal weight** Light to Bold;
  pixel faces are scaled to a comparable cell size. **Line spacing** is Tight,
  Default or Relaxed.

All non-system fonts are bundled (`ui/src/styles/fonts.css`), so they render
the same offline. A face downloads only when text uses it; the terminal requests
the chosen face and weight explicitly and refits once it loads. Consolas,
Cascadia, Lucida Console, Segoe UI and Georgia remain system fonts with
fallbacks.

On Windows, ConPTY wraps each repaint in hide/show-cursor sequences and can
split a CLI's spinner redraw across frames. The console applies a CLI's cursor
hide immediately but defers its show until repaints pause (about 60 ms), so the
caret is drawn only where the CLI settles it instead of flickering between the
spinner and the input line. Cursor positioning is never altered.

The explorer, side-by-side editor split, and prompt history have persistent resize
handles. Drag with a mouse or touch, or focus a handle and use Left/Right
(Shift for larger steps), Home/End for limits, and Enter to reset. Double-click
also resets. Narrow editor containers stack split panes vertically.
Session tabs expose **Session details** for recorded provider/model, status,
timestamps and exit code; unknown values remain unavailable rather than guessed.
Prompt dialogs offer **Recorded turn details** for timestamps and duration.
Terminal display-scale changes refit and repaint the glyph atlas even when the
container's CSS dimensions are unchanged.

Workspace tabs use Left/Right, Home/End and Delete with roving keyboard focus;
their action menus support Up/Down, Home/End and Escape. Tab controls use shared
SVG icons. Navigation and tab-action tooltips appear on keyboard focus as well
as hover, can be dismissed with Escape, and stay within the viewport.
The command palette exposes its search, result list and active option to
screen readers.

Motion is one shared system: tokens in `design-tokens.css` (dialog 250 ms in /
200 ms out, popups 180/150 ms, dropdowns 160 ms, tooltips 120 ms, toasts
250/200 ms, press 120 ms, hover 150 ms, side panels 250 ms) and a single
interaction layer, `ui/src/styles/motion.css`, loaded after `app.css`.
Entrances decelerate in and exits are shorter; only opacity and transform
animate. Dialogs fade, rise about 10 px and scale from 0.96 while the dimmed,
blurred backdrop fades on its own; they leave by fading and settling to 0.98.
Every `Modal` animates out, even when its caller closes it by unmounting: an
inert, non-interactive snapshot plays the exit and removes itself. Menus grow
from their trigger corner, the tab context menu from the pointer, dropdowns
unfold from their control, and tooltips fade and slide 4 px toward their
anchor; all of them fade out too. Buttons ease their colors on hover and
compress slightly while pressed; inputs ease in a soft focus halo; cards only
firm up their edge on hover. Transitions (not keyframes) drive both
directions, so a rapidly reopened surface reverses smoothly from where it is.
Floating surfaces use the `--radius-overlay`/`--radius-popover` corners and
layered `--shadow-popover`, and follow the corner-radius preference.
Explorer/history sliding (220 ms) and expandable detail sections follow the
same policy. Closing content stays mounted for the transition; closed panel
content is inert, and dialogs retain focus ownership until dismissal completes.
Terminal fitting is debounced until the layout settles. Both the operating
system's reduced-motion preference and the app's Reduced/Off options disable
sliding, pulsing and chart animations and make exits immediate; loading
indicators keep only a calm rotation unless Motion is Off. Narrow windows present the explorer and history as overlaid panels
rather than squeezing the terminal. Copying a recorded response announces
success; clipboard failures raise an error notification.

**Notifications** (`lib/toasts.ts` + `components/toaster.tsx`): any code calls
`notify({ kind, title, message?, action?, critical? })`. Toasts float up into
the bottom-right corner (or top-right, set under **Layout & motion ›
Notifications**) and disappear on their own: success 3 s, info 4 s, warning
5 s, error 6 s. Critical or actionable errors stay until dismissed. A thin bar
shows the remaining time; hovering, keyboard focus inside the toast, or a
hidden window pauses it, and the countdown resumes from where it stopped.
Identical notifications merge into one with a count and a fresh duration; at
most four show at once, the oldest auto-dismissing one leaving to make room.
Toasts leave with a fade and a gentle rise, the stack closes the gap smoothly,
and they are removed only after the exit finishes. Escape or the close button
dismisses one. A compact bar above the stack moves and tucks it away: drag its
grip (or focus it and use the arrow keys, Shift for bigger steps, Home to reset)
to place the stack anywhere inside the window, use the reset button to return it
to its corner, or collapse it to just a count (timers keep running). Position and
collapsed state persist. Only the toast cards and that bar take clicks — the rest
of the region never blocks the UI behind it. Current producers: server failures (HTTP 5xx) of user-initiated
changes (reads and validation errors stay in the status bar and forms),
clipboard failures, background clones, added repositories and posted review
comments.

Other indeterminate bars (top loading strip, update banner) use a static
striped treatment with reduced motion, not a frozen percentage. Normal
loading-bar movement uses transforms rather than animating layout properties.

The shared desktop style uses compact Segoe UI/system text, flat neutral
light/dark surfaces, thin gray pane boundaries, and blue focus accents. Explorer
and Review Board use a subtle neutral selection with a leading accent indicator;
cards and controls have restrained corners without hover movement or glow.
The base type scale is 12px body/tree text, 11px metadata, 14px section headings,
and 18px page titles, with 28px controls and 24px compact actions. Dialogs retain
a soft shadow. Explicit font, size, density, radius, accent and motion preferences
still apply; session text retains its separately configurable monospace font.
Shared token aliases keep hover surfaces, muted text and control corners
consistent across views. Planner and composer controls honor the configured
corner radius, while semantic pills and avatars remain round. Default-palette
contrast, undefined CSS variables, keyboard-focus styling and motion fallbacks
have regression checks; arbitrary custom accent colors still require their
own contrast assessment.

Desktop appearance choices are saved atomically in `appearance.json` under the
Electron user-data directory, independent of the backend's changing localhost
port. Theme mode (including **System**) and every appearance/terminal option
survive relaunches and synchronize across open windows. Existing settings in the
current origin migrate when first read. Browser-only use retains origin-local
storage. A write failure is visible in Appearance instead of claiming it saved.

The terminal status row distinguishes its connection from the CLI's own
**Working/Thinking** display. **Session diagnostics** shows backend heartbeat
age, time since terminal output, and whether input was acknowledged as written
to the PTY. An acknowledged write is not confirmation that the command finished.

Health probes run over the existing socket every five seconds without launching
AI work or writing to the CLI. A missing reply for 20 seconds or an input-write
acknowledgement missing for 10 seconds opens diagnostics automatically. After
30 seconds without output, the row reports the quiet interval; an idle terminal
is not labelled failed. Background windows pause probes and resume checks
without interpreting sleep as backend failure.

Native CLI connections do not expose structured provider/tool progress here.
The panel states that limitation: a spinner/redraw or healthy heartbeat is not
proof of model progress, and silence alone cannot identify the cause.
**Send Esc to CLI** requests an interrupt when the connection is responsive.
**Reconnect terminal** reattaches to the existing live CLI (or uses normal
startup if it has exited); it never replays a prompt. Resource shortages are
reported only through measured App resources, not inferred from a slow response.

### Bulk review completion

The PR picker hands checkout work to a background queue and closes immediately.
Persistent **PR imports** status in the explorer shows queued, running, completed,
failed and unconfirmed results without disabling the workspace. The import
card stays at the bottom of the left panel, outside the scrolling tree,
with blue active, green successful, red failed and amber unconfirmed states.
An accented icon and count badge make ongoing imports easy to spot. The thicker
bar shows genuinely finished imports; a separate activity sweep runs only while
an import is working, including before the first completion. Failed imports
stay prominent even when other imports continue. Studio and system reduced-motion
settings replace the animation with a static activity highlight.
Closing the
picker, collapsing the tree or switching tabs does not stop checkout. Concurrent
requests for the same repository/PR join the existing backend operation.
Only queued work can be cancelled. A lost progress connection is unconfirmed,
not proof that checkout failed; **Check again** reconciles it rather than
blindly starting a duplicate checkout. Completed imports expose **Open** actions
instead of changing the user's active tab.

Bulk parent creation carries a stable operation key across retries and reloads.
Gateway/server failures remain unconfirmed; a stale reconciliation read cannot
create a second parent. Reset invalidates pending callbacks before they can
start more group creation or checkouts, but cannot undo requests already sent.

**Open Pull Request** behaves the same on a repository, feature or folder
(group) row: it imports a reviewable PR feature (checkout, worktree and queued
review) at that place. A folder import places the PR, or the bulk parent of a
multi-PR import, inside the folder; bulk PRs nest under that parent. Link-only
PR groups are created only when no repository is available.

Single and bulk PR imports enqueue analysis as each checkout finishes. The shared run store
owns the bounded queue (three PRs across batches), rather than a mounted
tracker component, so closing or switching tabs does not strand pending PRs.
Import review intent is saved with the PR in the backend database, rather than
browser storage tied to a changing localhost port. On app startup, unfinished
imports rejoin the bounded queue; completed, failed, or explicitly reset queue
entries are settled rather than silently rerun. Shutdown-interrupted legacy
change graphs are recovered as unfinished imports. A graph cancelled by shutdown
is rebuilt once before analysis; repeated failures retain their actual cause.
Manual full reviews and retry actions also check change evidence first.
Whole-stream errors apply only to actual perspectives, and the UI does not
claim retries were exhausted when analysis never started.
Saved perspective failures restore their error banner and explicit retry action
after reopening a review; merely opening it never retries a failed model request.
Related workspace tabs are grouped into **Reviews** and **Review batches**.
Expand a group to reveal its members; active and split tabs remain visible
when collapsed, and keyboard navigation reveals hidden siblings.
The tracker shows live elapsed time, final batch wall time and per-PR review
duration; individual Review Board summaries show the latest full attempt time.
The tracker can be opened from import status and updates as more imports finish;
each row shows evidence preparation or active perspective activity. Individual
perspectives show actual analysis duration, excluding queue wait; evidence
preparation has its own clock. Section retries reset only the relevant timer.

Review Board summaries name the changed projects. Expand **Project details**
for paths, languages and other detected context; click **files changed** for the
changed-file/diff browser. Files without text diffs remain listed, and failed
file loading has a retry action.

A PR feature's dashboard links directly to the pull request and shows its
source/target branches, author, reviewed commit and changed-file count.
**Checkout details** reveals the local path and import time. Older imports
without saved branch/author metadata use the matching remote PR when available;
lookup failures retain the link and offer a retry rather than guessing values.

Finding cards use **Leave a comment** to open an editable confirmation dialog.
Nothing is posted until **Leave comment** is clicked. The dialog
shows the PR, the file and new/right-side line, and a code preview. Comment
cards show the file, **Line N** and symbol; a softer line chip means the board
matched the line from the code the comment cites (the reviewer did not report
one). Lines the reviewer reported are used as-is; when a finding cites several,
choose one.
Older `file:line` references require confirmation of the diff side. When the
reviewer named a file but no line, the dialog suggests that file's changed lines
that mention the comment's code identifiers (best match preselected; otherwise
pick from the file's added lines). **Post as a general PR comment instead**
switches to an unanchored conversation comment; that is the only option, with no
extra opt-in, when the finding points at no captured file.
Posting checks the captured diff and reviewed commit against the stored review
and the live PR head. Stale findings must be reviewed again.

Only a successful post at the expected location resolves the local finding;
the remote PR thread stays open. Posting shows a spinner and blocks duplicate
submissions. Failures retain the edited draft and leave the finding open.
Before manually retrying a failed request, check the PR for a comment that may
have been accepted despite a lost response; posting is never automatically retried.

The bulk tracker counts successful perspective results, not merely finished
requests. Skipped perspectives are shown separately; partial failures and
interrupted streams never produce a full green Completed state. **Retry** is
available for failed/incomplete rows. Bulk review waits for the PR change graph
before discovering perspectives and starting analysis.

Opening another Review Board tab preserves results from the shared live run
when the commit, evidence revision and perspective set are unchanged. A new
revision clears obsolete results and progress together, so a blank board cannot
retain an old completed counter. Opening a board or bulk tracker only reads
existing state; it does not schedule another review. Import and startup recovery
own automatic scheduling. **Retry incomplete** reruns only unfinished sections;
**Reset** is the explicit way to prepare a new full review.

After every perspective completes successfully, the main action becomes a green
**Approve PR** button. It is disabled while the reviewed identity is unverified
or blocking findings remain. Confirmation submits a real approval to the Git
provider for the displayed commit; it does not restart analysis. Provider errors
stay visible without discarding completed results. The per-perspective review
marks and **Mark PR reviewed** remain local sign-off, not remote approval.

### Deleting Explorer items

Confirming feature deletion closes the dialog and queues bounded background work.
The app-wide **Feature deletions** panel shows queued/running progress, completion
or an actionable failure, even after switching views or collapsing the Explorer.
Stopping owned work is retried for up to 30 seconds; ambiguous connection failures
are not automatically retried. Check the feature before confirming another
delete after a failure. The queue lives for the current app window, not across reloads.

Successful deletion closes the matching editor views and reconciles active and
split panes. Deleting a feature also closes descendant feature, session, agent
and bulk-tracker views and cancels their queued/running reviews. Detaching an
agent closes its matching attachment view. Failed deletions leave views intact.
Unrelated views remain open, including surviving orphaned features/sessions
after repository removal and sessions retained after ungrouping. Open bulk
trackers reconcile their PR membership when features are added, moved or deleted.

Worktree cleanup remains asynchronous. Settings refreshes its inventory every
three seconds and on window focus, including removals started by feature
deletion. Rows show queued/deleting state or the actual failure with **Retry
removal**. Shared PR checkouts are removed once, not once per session. Failed
cleanup retains the review location for recovery and is logged rather than
silently discarded. Leftover PR/task folders remain visible even if Git has
already unregistered them.

### Repository dashboard background work

Repository scans share a two-command Git limit and a 15-second deadline per
command. AI summaries share a separate one-at-a-time limit across dashboards,
leaving other app operations outside these queues. Configure these limits with
`repoInsights.gitConcurrency`, `repoInsights.gitTimeoutMs`, and
`repoInsights.enrichment.maxConcurrency`.

**Cancel** stops a scan and keeps results already displayed. Closing the tab or
switching its repository also cancels the request, including running Git work;
late results cannot overwrite a newer scan. Duplicate active scans of the same
repository are rejected. A provider whose termination is unconfirmed pauses
further dashboard AI analysis until the app restarts, rather than spawning
overlapping retries. Structural scanning remains available.

| Area | Purpose | Mounted? |
| --- | --- | --- |
| `workspace/` | IDE shell: `workspace-view.tsx`, `explorer.tsx`, repository-context status/viewer, `new-session-form.tsx`, `import-session-panel.tsx`. | ✅ |
| `feature-dashboard/` | Feature analytics: charts, `feature-tasks-panel.tsx`, `pr-review-panel.tsx`, `work-summary.tsx`. | ✅ (within workspace) |
| `skills/` | `skills-manager.tsx`, `skill-tagger.tsx`, `skill-chips.tsx`, `skill-kind.tsx`. | ✅ |
| `automations/` | Automations page: categorized monitor/subagent lists, prompt-based creation, lifecycle controls, run history, and planned-steps detail. | ✅ |
| `mcp/` | `mcp-manager.tsx`, `mcp-server-form.tsx` — categorized MCP configuration, capability-aware management and explicit tool inspection. | ✅ |
| `review-board-page/` | Mounted PR review summary, perspectives, sign-off and approval. | ✅ (within workspace) |
| `pr-review-page/` | Shared change-graph/diff/comment components; the old page is not the mounted Review Board. | shared components only |
| `planner/` | Dated tasks/backlog, imports, summaries, exports and recoverable launches. | ✅ |
| `agents/` | Catalog/configuration for the three attachable feature agents. | ✅ |
| `new-task-page/`, `bug-bash-page/` | Agent-specific workspace tabs. | ✅ (within workspace) |
| `usage/` | Top-level Workspace/IDE metasession usage view. | ✅ |
| `repo-insights/` | Repository dashboard analysis and enrichment. | ✅ (within workspace) |
| `shared-context/` | Scoped context editing/status panels, separate from skill definitions. | ✅ (within workspace) |
| `settings/` | `settings-view.tsx`. | ✅ |
| `usage-dashboard/` | Charts/rollups for usage & credits by model/provider/day. | ✅ (within workspace) |
| `live-credit-meter/` | Live per-session credits/tokens meter. | ✅ (within workspace) |
| `feature-summary/` | Generate/show AI feature summaries. | partial |
| `feature-board/`, `session-panel/` | Legacy list/detail views. | ❌ |

## Shared folders

The left icon dock magnifies the hovered/focused icon and its neighbors without
shifting the layout. Reduced-motion preferences disable magnification. Use the
bottom-left **Hide icon dock / Show icon dock** button or **Toggle Icon Dock** in
the command palette to change its visibility; the choice survives restart and
does not collapse the Explorer. Global activity/error text appears only in the
bottom status bar; the top progress/loading strip is not mounted.

Settings metasession pools retain colored session-ID chips and served counts.
The compact dashboard stays visible for every provider, even when warming is off
or unavailable. Agency's on-demand IDE sessions use the real active-session
inventory and open read-only live details; outlined slots are saved capacity,
not fabricated running sessions. Availability comes from the selected provider
and running backend, not the warm checkbox. Saving unsupported capacity retains
the target without claiming it was applied live or switching the CLI.
Click a chip for conversation details, completed-turn token charts and an
availability graph based on observed idle/busy/warming states. Availability is
not CPU, memory or inferred failure health; opening the popup starts no AI work.

**Metasession health and recovery** sits at the top of Settings › Metasession:

- **Banner:** shows whether metasessions are healthy, recovering, struggling or need your help. It includes the last error in one line, without CLI noise, and one-click fixes:
  - **Sign in to GitHub**: the existing device flow, then re-verify.
  - **Sign in to the CLI**: steps to run `agency copilot` (or `copilot`) and `/login`, then re-verify.
  - **Retry now**, and **Restart sessions**.
  - When healthy: **Verify now** and **Restart sessions**.
- **Credential** chooses what metasessions sign in with:
  - **Automatic** uses what works and remembers it.
  - **IDE GitHub sign-in (gh token)**.
  - **The CLI's own sign-in**.
- **Recent incidents** lists what failed, what recovery tried for each source, and how it ended.
- **Lanes:** every CLI process is grouped by who owns it, with a coloured frame, a tag and a one-line purpose:
  - **IDE pool** (teal, `IDE`): reserved sessions for IDE background jobs such as summaries, tracking and health checks. Agents never use them.
  - **Agent pool** (violet, `AGENT`): sessions used by Review Board, Bug Bash and New Task. The configured size is a maximum. When memory, CPU or process slots are short, the lane says how many sessions are running, why no more can start, and what to do (free memory, raise `maxWarmProcesses` or lower the limit). Held-back slots read **Held back: not enough resources**.
  - **Other CLI** (slate, `CLI`): counts of interactive terminals and one-shot CLI runs.
  - Each session chip shows its lane tag, a state dot (green idle, blue busy, amber starting) and what it is doing now (for example **Review Board · security** or **Session summary**). **Paused while recovery verifies sessions** appears while new work is held.
  - Replaced-session notices disappear two minutes after the event.
- **Limits:** **Agent pool maximum**, **IDE pool sessions** (0 to 4; 0 makes IDE jobs share the agent pool) and **Memory per session (MB)** apply live on save. Creating an IDE pool where none was running needs a restart, and the confirmation says so. The status-bar model popover shows the IDE pool (live / reserved) next to the agent pool (live / max).
  - Click a session for details. The detail popup also offers **Recycle session** (after its turn when busy) and **Stop turn** (cancels the running turn and replaces the session).
- **Capacity over time:** stacks busy, idle and warming sessions, with the queue as a dashed line.
- **Usage by service:** animated bars for turns, tokens or credits per IDE service (Review board, PR review, Repo insights, …) over 24 h, 7 days or 30 days, with warm/cold/failed counts and average duration.

The same health is shared app-wide by one poll every 15 s:

- When metasessions need you, a sticky notification appears with **Fix**, which opens this page, and a "recovered" notification follows when they heal.
- The status-bar AI model indicator shows a pulsing dot (red: needs you, blue: recovering, amber: struggling) with the message as its tooltip.
- The Review Board shows the banner, with the same fixes, above the board.

The bottom **N active** button lists running workspace sessions plus IDE-owned
metasession instances, including warm capacity and cold runs. Warm operation
bookkeeping records are not counted twice. **Idle** means available, not
processing; **Warming** and **Stopping** are explicitly distinguished from busy
work. Unknown/offline inventories are not reported as zero.

Click a workspace session to select its existing terminal tab. Click an IDE
metasession for a read-only live debug window: project/feature, supplied task
label and purpose, provider/model, operation status, recent activity, bounded
output and errors. Idle instances explicitly say when no activity is available.
The window never launches a new AI turn, attaches an interactive terminal, or
sends input to a service-owned session. Prompts and tool arguments are omitted;
recognizable credentials in diagnostic text are redacted.

One polling cadence reads `/active-sessions`; only the selected debugger also
reads `/active-sessions/:id/debug`. Existing session-stream revisions refresh
the inventory without another SSE connection. Polling pauses in hidden windows
and rejects late responses after switching sessions. Metadata comes from current
instances and observed operation writes, not repeated historical transcript
scans. The backend `activeSessions` config owns `pollMs` (3,000),
`maxOperations` (512), `maxActivityLines` (60), and `maxTextCharacters` (12,000).

The bottom **App resource usage** button uses a compact gauge icon. Its small
usage bar reflects the higher of app CPU share and app RAM share; amber marks
measured host pressure. The tooltip distinguishes app CPU/RAM from host CPU/free memory.
Click it to open live app totals and a sortable/filterable process table with
roles, PIDs, parent PIDs, start times, CPU and working-set memory. Backend,
desktop/UI and child CLI processes are shown separately. Summed working sets
may count shared pages more than once; independently launched provider
processes outside this app's process tree are not attributed to it.
The themed dialog groups host CPU/RAM and drive capacity under **System**, then
app totals, **Processes**, and **App storage** under **App**. Process rows use
stable PID order by default, with optional CPU/RAM sorting. Their **Shared
storage** link leads to app storage; per-PID disk allocation is not fabricated.
Logs, cache and worktree actions and confirmations stay inside their category.

The same panel shows disk capacity/free space and scoped storage categories for
worktrees, app files, provider data, caches and logs. Expand a category to inspect
its paths and any scan errors. Unknown measurements are not rendered as zero;
partial storage totals and stale process readings are available in measurement details.
Routine refreshes use the small animated header icon rather than replacing content
with stale/loading messages; the table, scroll position and expanded details stay stable.
Storage is scanned asynchronously, less frequently than processes. One
coalesced UI read loop retrieves cached snapshots every ten seconds, or every
one second with details open, and pauses while the window is hidden.

**Clean logs** requires confirmation showing eligible locations, then reports
asynchronous progress and protected/busy files skipped. Log path sizes and app
storage totals decrease as deletions are confirmed. A bounded logs-only scan
remeasures remaining files before completion, including protected logs that
have grown; it does not wait for a new worktree/provider scan. Measurement
failures are shown explicitly rather than leaving stale successful sizes.
**Clear Electron HTTP
cache** uses Chromium's cache API and preserves cookies, sign-in, local storage
and session history. Other active/provider caches are measured but not deleted.
Cleanup does not delete worktrees, active logs, credentials or databases.
**Manage worktrees** opens Settings → System and expands the
existing Worktree list. Individual removal requests show their own progress
and failures so other rows remain actionable.

**Settings → Background jobs** groups system maintenance, usage collectors,
planner trackers, metasessions, automations and analysis workers, with live
status and active/queued counts. Green is running/healthy idle, red is a reported
failure, and unknown/disconnected status is not shown as healthy. Supported jobs
offer run/retry and pause/resume; pausing never cancels an active session or login.
Automatic maintenance releases unused graph caches and spare idle CLI workers;
it restores warm capacity on demand and preserves manual pool-size changes.
Closed Studio daily logs expire before the current UTC day. Active files,
credentials, conversations, usage records and provider-owned data are protected.

Host pressure still reuses the existing health probe. A measured threshold,
not a request timeout or full worker queue, determines pressure. Missing,
expired or unreachable measurements produce an unknown indicator. The tooltip
also includes active/queued CPU work and limits when available.

The backend `resourcePressure` configuration samples every `sampleIntervalMs`
(default 2,000 ms), expires measurements after `staleAfterMs` (30,000 ms), and
uses `highCpuPercent` (90), `lowFreeMemoryPercent` (10), and
`highEventLoopDelayMs` (250) thresholds. The sampler is an OS/performance adapter;
the health endpoint only reads its cached measurements. CPU is utilization
across all logical processors over a sampling window, not process CPU or load
average. Lag is the maximum observed within that window, not a diagnosis of its cause.

Requests pending for ten seconds add **Delayed** and elapsed time to the
existing bottom activity indicator. Elapsed time tracks the oldest outstanding
request, not completion progress. Cancelled requests leave the activity store
without reporting a failure. Wait for recovery or retry failed reads; check
whether a save/action completed before repeating it. Existing view loaders and
timeouts remain in place.

| Folder | Contents |
| --- | --- |
| `app/` | API context / shared API client wiring (`api-context.ts`). |
| `components/` | Reusable primitives: `ui.tsx`, `icons.tsx`, `terminal-view.tsx`, `model-picker.tsx`, `provider-picker.tsx`. |
| `hooks/` | Data + live-stream hooks: `use-usage-stream.ts`, `use-workspace-stats.ts`, `use-ide-usage.ts`, `use-async.ts`. |
| `lib/` | API client + helpers: `api.ts`, `stream.ts`, `types.ts`, `format.ts`. Tested; UI coverage gate targets `lib/`. |
| `styles/` | `design-tokens.css`, `app.css`. Use existing CSS variables/tokens; avoid undefined vars. |

## Repository context UX

The left Explorer uses compact, single-line rows with a consistent indentation
step and parent/child guides in both themes. Folder, pull-request, terminal and
agent icons identify node types. Hover a session for its status, model, credits
and active time; focus or hover its row to reveal the usage action. The session
chevron expands changed files (loaded on demand) and attached skills. Agents are
ordinary child rows, not a separate card. Account sign-in/out controls are under
the collapsed **Accounts** disclosure. These density and palette rules are
scoped to the Explorer, leaving the editor and other views unchanged.

Each saved repository row in the Explorer shows a live context badge:

| Backend status | UI label | Behavior |
| --- | --- | --- |
| `pending` | Pending | Context refresh is pending; session creation remains available. |
| `generating` | Analyzing | Analysis runs in the background without blocking session creation. |
| `ready` | Ready | Sessions are enabled. |
| `stale` | Refreshing | The checkout changed; context refresh runs without blocking session creation. |
| `failed` | Failed | The context viewer offers **Retry**; session creation remains available. |

Click the badge, or choose **View context** from repository actions, to open `workspace/repository-context.tsx`. The viewer shows source revision, generated/updated timestamps, lifecycle state, failure details, and the generated summary. While analysis is in flight it shows an animated "Analyzing repository" banner (`role="status"`) plus a step checklist (`collect-evidence` → `analyze` → `persist`) that marks each step running/ok/failed/skipped in real time, so it is clear what the app is doing and exactly which step failed. If a later attempt fails, the last successful summary remains visible with an explicit warning. **Refresh** starts a background generation request; while the request is being accepted the button is disabled and inline API errors are shown. A failed state changes the action label to **Retry**.

The Explorer initially fetches `GET /repos/:id/context` for every repository. It then consumes `repository.context.updated` from the shared SSE stream and keeps the newest record by `updatedAt`, so pending/analyzing/stale/ready/failed transitions appear without polling. Adding a repository triggers generation on the backend; manual refresh uses `POST /repos/:id/context/refresh`.

The new-session `+` button does not wait for optional repository analysis.
The repository page exposes analysis progress and failures. At launch the
backend attempts to refresh context within `repositoryContext.launchContextWaitMs`;
if it is not ready in time, startup continues without that optional context.
Checkout preparation and its error handling remain separate.

When a development session launches, the UI does not assemble context itself. The backend supplies a fresh bootstrap containing repository context, feature details, prior completed development-session summaries, and effective skills. Repository-analysis runs are hidden from Explorer/session SSE, while their usage appears in the existing **IDE AI** accounting view.

## Workspace continuity, focus, and analytics

Workspace tab order and the active tab survive top-level navigation and restart;
deleted entities are pruned. Settings retain dirty namespace drafts across
navigation and unrelated saves, with explicit conflict/discard handling.
Schema controls have stable scoped labels, descriptions, and error associations.

Dialogs retain intentional initial focus and trap keyboard navigation. Focus is
restored only to a still-valid owner; replacing or disconnecting a terminal
invalidates its captured focus token even when its DOM textarea is unchanged.
Terminal autofocus does not override an open dialog or another explicit target.
Disabled fieldsets and hidden/inert ancestors are excluded from focus targets.
App and OS reduced-motion preferences suppress decorative motion.

Terminal pane fitting is deferred while selection, dragging, or replay rendering
owns the viewport. Clearing selection or releasing a drag applies the latest
pending size without requiring another resize event; window blur releases a
lost drag. Replay completion uses actual xterm write callbacks, not a guessed
delay. The exit footer provides a finite rendering fence for both live exits
and replayed closed sessions, while input remains governed by backend readiness.
Deferred interaction timers retain only active handles.

Feature analytics load a **manual snapshot**, showing the last successful load
time and a **Refresh usage** action. A failed refresh retains the same feature's
previous snapshot with an error; switching features cannot display the old
feature's data or accept its stale response. This dashboard does not open an
additional usage stream or rescan live history on each render. Live session
meters and other SSE-backed surfaces remain separate.

## PR review UX

Engineering Review sign-off is bound to the authoritative board's repository,
PR, reviewed commit and evidence revision. Navigation/focus return revalidates
that identity without starting another AI review. A failed refresh temporarily
blocks certification but preserves decisions; retrying the same identity restores
them. A changed identity archives prior approvals and clears current sign-off;
a missing identity blocks certification without discarding decisions. Legacy
identity-free approvals cannot certify new code.

The current PR surface is **Review Board**
(`features/review-board-page/review-board-page.tsx`), opened as a workspace tab.
It combines PR/project summary, captured changed-file diffs and change graph,
evidence-grounded perspectives, findings, local reviewed marks, comments and
provider-backed approval. Legacy PR-summary/Core Analysis/0–100-score panels
are not the mounted workflow. Secondary actions (console beside review, run
details, the More menu, cancel, reset, perspective chat, and per-comment
comment/disposition/reopen) are compact icon buttons with tooltips and
accessible names; the primary Start/Retry review, Approve PR and sign-off
actions stay labelled. Opening a board reads existing state; import and
startup recovery schedule automatic analysis. **Retry incomplete** resumes the
saved context, model and perspective selection with a fresh execution deadline,
keeps successful perspectives, and recomputes Final Decision. **New review**
captures fresh context after confirmation; cancelled/interrupted runs need a
new review. Preparation shows an indeterminate progress bar through checkout
refresh, graph rebuild, context collection, and authoritative board reload;
old failed-perspective counts are not shown as current review progress.
During analysis, an animated bar shows finished checks separately from active
checks; failed and skipped checks count as finished, not successful. Available
findings stream into the board, and coalesced read-only snapshots refresh saved
problem/solution explanations and diagrams every two seconds without restarting
AI or resetting active progress, timings or human decisions. Slower snapshots
cannot erase newer streamed findings or replace results from a different captured
run, commit or graph. Pending explanations show waiting text rather than asking
for a retry while the review is still running. Reduced-motion settings retain a
static activity highlight and the real finished count.
Generated fields request 1–2 short sentences and small grounded ASCII diagrams.
The overview keeps two-line problem/solution summaries and concise finding
cards. Open a finding title for its full concern, fix and evidence; its file
location opens the diff. **More tools** holds skills and decision history.
Repo/IDE provenance appears inside **Review skills**, distinguishing captured
guidance from finding citations; shared context stays separate and unavailable
references do not count as delivered guidance or executed tools.
Problem and Solution explain different behavior, not the same review inventory.
**Read explanation** contains the behavioral narrative, examples and recorded ASCII
diagrams (or a labeled conceptual before/after illustration). **View changes**
opens the actual file diffs with direct inline commenting, without repeating that
explanation. Click the reviewed commit to browse the repository at that exact SHA.
Only two cited guidance chips appear inline; other references remain in Details.
Longer legacy prose
is preserved under **Original review text**. New reviews request these separate
examples; saved reviews do not generate missing examples merely by being opened.

**Filters** slides open in place above review comments, without a modal or backdrop.
File, severity and status are immediately available; **More filters and review
insights** keeps perspective, skill, requirement and the analysis matrix out of
the way until needed. Collapsing preserves selections; **Clear filters** resets
them. The animation respects reduced-motion preferences.

**Open console beside review** creates a standard-permission session with the
selected CLI and a bounded reference snapshot of this board. The provider-agnostic
`get_review_board` Studio MCP tool reads current saved review context for subsequent
questions. It never silently posts comments, changes findings or reruns a review.
Perspective chat remains under Details; there is no floating agent launcher.
The Skills view groups 14 editable Cosmos DB review checklists separately.
Relevant defaults join feature-tagged instructions for Cosmos reviews; explicit
review skill selections override them. Repository skills are selected by
applicable paths, meaningful metadata or explicit references, not inventory size.
**Analyze current** never silently fetches a different commit. If the remote
head changed, **Take latest & retry** explicitly refreshes evidence, preserves
the selected review options, and starts a fresh review after preparation.
Previous results stay visible until the replacement context is ready.
Review failures, actionable criteria gaps and publication recovery
share one status panel. Per-check evidence-gap summaries are available only in
**Details**, without a duplicate overview grid. Collection notes alone do not raise an attention banner;
they remain under technical run information in **Details**.
A stale-commit error promotes **Take latest & retry**
and hides the inappropriate saved-context retry action. Technical diagnostics
and context notes remain expandable without starting AI. Problem and solution
summaries use aligned cards that stack on narrow windows; saved findings are
explicitly labelled as non-certifying while the review is incomplete.
Navigation never retries AI. Failure summaries stay concise, with
native diagnostics under **Technical details**. Missing stream results remain
visible through same-run refreshes until an authoritative result replaces them.
Engine-exit wrappers retain the preceding native diagnostic instead of hiding
the startup cause. On Windows, Agency prioritizes an installed native
`copilot.exe` in its child PATH, avoiding npm command scripts and the forwarding
VS Code shim; it does not change the user's PATH or bypass native authentication,
MCP policy, or permissions. Studio does not impose a review prompt character
budget or compact captured context to fit an IDE-selected context window.
The selected provider owns context-window handling and any resulting errors.
Collection remains bounded by file/count, command-output and timeout safety
limits; missing or oversized sources are reported rather than silently treated
as reviewed. These collection diagnostics are separate from provider failures.
Text-only Copilot/Agency turns use an empty `--available-tools` allowlist;
tool approval does not expose filtered-out tools. A wildcard `--deny-tool '*'`
is not a valid native permission rule and is not passed.
Failed/missing perspectives cannot certify Final Decision or unlock approval.
Captured skills, requirements, discussion, evidence and final synthesis are
passed without additional prompt-budget truncation. Legacy context-character
settings are ignored. Existing saved reviews retain their original evidence
and warnings; **New review** is required to collect a fresh snapshot.

PR import checks existing checkout metadata and local changes before reusing a
directory. An orphaned folder is not a Git worktree just because it exists.
When it cannot be safely reused, import preserves it and creates a separate,
review-only worktree at the fetched PR commit, without resetting existing
branches. A clean recovery checkout is reused only for the same commit and
expected branch; edited or stale checkouts remain untouched. Recovery attempts
are bounded. If the primary repository itself is missing or invalid, import
explains which local path must be restored or corrected in Settings.
See [PR reviews](features/pr-reviews.md) for evidence identity, approval and
sign-off semantics.

**Review agent** opens a dedicated, whole-review chat instead of the full
diagnostics view. In **Details**, **Ask about this perspective** opens a chat
scoped to the selected perspective. Neither action starts AI until a message
is sent. **Run information** contains timing, cost, context and diagnostics;
**Assessment evidence** contains detailed checks and rationale. Both start
collapsed, while findings, failure states, evidence gaps and sign-off controls
remain visible.

Review Board uses named actions such as **Read explanation**, **View changes** and
clickable finding titles instead of repeated information icons. Context and explanations
render safe Markdown with section headings, lists and code, within a scrollable
dialog whose actions stay accessible. Explanations lead with the concern and
fix; provenance, original observations and raw captured evidence remain available
in expandable sections. Problem/solution explanations use plain English and,
for new reviews, grounded ASCII before/after diagrams whenever the captured
code supports them. Unsupported diagrams are omitted rather than invented.
Acceptance criteria and their source evidence stay in a collapsed disclosure;
generated import counts/reference IDs are not business requirements.
**Edit acceptance criteria** and named **Inspect** actions address actual gaps
without changing approval eligibility. **Review decision** reveals the existing reasoned
disposition workflow without treating a suggested fix as verified.

Opening a PR review as its own editor tab renders the full **PR review page** (`pr-review-page/pr-review-page.tsx`), which adds the per-file **change graph** (`change-graph.tsx`). The graph is a static reference graph of PR-modified functions and their connections; it supports **zoom, pan, internal scroll for large graphs, and full-screen**, plus a **show/hide callers** toggle. Selecting a node opens a detail popup with that file's **code diff** and inline **PR comments** (`pr-comments.tsx`). The page exposes **Approve** (casts the signed-in reviewer approval on GitHub or Azure DevOps), **Re-run all**, and per-step **Retry** controls; re-running re-collects diffs, so reviews generated before a diff-collection fix repopulate their per-file diffs.

## MCP server management UX

The **MCP Servers** view (`features/mcp/mcp-manager.tsx`) separates **Agency**,
**Copilot CLI**, **Claude Code**, and **This app** in the **Category** selector.
Categories are independent of which AI providers are enabled for new sessions.
Within each category, cards are grouped into **App MCP servers**, **Agency
built-in MCP servers**, and **Custom MCP servers**. Tags describe the server's
actual provider, not the configuration file that references it: the Studio
bridge is tagged **This app**, including inherited Agency/Copilot registrations.
Cards identify their configuration source and scope separately. Source notices explain
which inventory is included; file-derived entries are not presented as a
complete inventory of a running CLI's plugins, built-ins, managed policy or
session-only overrides.

The Agency category also lists its available, documented built-in MCP servers
as concise cards under **Agency built-in MCP servers**. Built-in cards show
the server name and description, with four actions: **Enable/Disable**,
**Tools**, **Auth/Reauth** and **Configure**;
they omit repeated provider badges, raw source commands and capability tables.
These catalog entries come from
the installed CLI's advertised offerings, not fabricated configuration entries.
Unconfigured entries offer **Configure**, separate from the configured-entry
count. Resolved and global declarations of the same built-in are combined
into one card. Different declarations retain their provenance and are protected
from ambiguous edits. **Configure** opens a concise form for server-specific arguments, shows
the native command, and executes `agency config set --global --mcp "<spec>"`
from the IDE when the user confirms. Setup verifies persisted global
configuration before refreshing the list or claiming success. Configure is
separate from tool inspection and authentication. Saving alone does
not start the MCP server, complete authentication, or restart existing sessions.
Errors retain the argument draft; duplicate submissions are blocked while
the operation runs, and mutations are never automatically retried.
Editing a scoped global built-in shows its current saved settings and warns
that native reconfiguration replaces its options and may re-enable it.
The user must supply all desired arguments; existing settings are not
silently converted into guessed command-line flags.
The options picker suggests flags and values from cached installed-CLI help,
with background cache refresh rather than repeated help calls on every click.
Users enter server options, not a second `agency` command. The preview includes
the fixed command and server name once; pasted full commands are rejected with
a short correction.
The filter searches names, descriptions and source
labels. Configuration notes are deduplicated and collapsed so the server list
remains the primary content.

**Supported operations and limitations** lists the capabilities of each
category and entry. Add/edit, confirmed removal and server enablement
are available only when that source supports them. Unsupported controls
remain disabled with a reason and native-CLI guidance where applicable.
Configuration editors preserve provider-specific JSON fields and variable
references instead of imposing Copilot's schema on other CLIs.

Configuration listing, category changes and reopening the manager never start
native MCP processes or authentication flows. Last observations remain visible
without silently rechecking them. Only the app-owned bridge has an automatic
connection check; it needs no external sign-in.
The Agency category is available only while its Microsoft-internal opt-in is
enabled in Settings; direct API access follows the same eligibility check.
**Check connection** and **Tools** explicitly request independent inspection;
native server startup may invoke Agency's normal sign-in flow. There is no
universal separate Agency MCP login command, and tool listing is not guaranteed
to be authentication-free.
A successful probe does not prove that a running CLI is connected, and it does
not reconnect that CLI. App-owned tool definitions are separate from external
server connection state. Changes apply to future sessions unless a supported
operation explicitly reports otherwise; the manager does not inject restart
commands into active conversations. Native MCP authentication and reconnect
flows remain in the appropriate CLI when this app cannot safely control them.
The tool inventory is read-only: names and descriptions, with refresh/retry,
but no enablement checkboxes, restart actions or capability editor. Authentication
is not inferred from a timeout or from successful configuration. A reported
sign-in requirement can expose a supported authentication action; opening a
sign-in page does not mark the server authenticated. Recheck to observe the result.
Successful tool discovery without a sign-in challenge does not prove that every
tool has permission to run.
Tool loading shows an animated spinner and the current operation, plus the
actual launch command when safe preview metadata is available. It does not
invent arguments from the card name or conceal failures behind a skeleton.
**Auth** opens an explicit check for supported, enabled connections. Every card
also shows a sign-in status line (dot, label, check age and a **Check**,
**Check again** or **Fix sign-in** action) so state is never conveyed by colour
alone:

| State | Key | Label |
| --- | --- | --- |
| Signed in and listed tools within 24 h | green with ✓ | **Connected · N tools** |
| Server rejected the credential (HTTP 401/403) | red with ! (**Reauth**) | **Sign-in rejected** |
| Observed expiry | red with ! (**Reauth**) | **Sign-in expired** |
| Observed sign-in requirement | red with ! | **Sign-in required** |
| Last success older than 24 h | neutral | **Last connected …** |
| Disabled, catalog-only or not checkable from the IDE | disabled | **Disabled** / **Not configured** / **Manual sign-in** |

Unknown connections do not trigger background checks on page open. Enabling or
configuring a server checks its sign-in once. Concurrent checks of the same
server share one probe. Timeouts are unknown/error states, not evidence of
token expiry, and a green key still notes that individual tools may require
additional permissions when called.
The app-owned connection needs no separate sign-in.

Native MCP children inherit the IDE's Azure DevOps credential environment, but
never `SYSTEM_ACCESSTOKEN`. Agency forwards that pipeline variable upstream, so
an IDE token there causes servers such as bluebird to reject the request with a
401. The backend scrubs it from its own environment and from probe processes.

Enabling, disabling or configuring a built-in changes the global configuration
for new sessions immediately, without recycling warm metasession pools. When
sessions of that provider are already running, the page shows **N running
sessions still use the previous MCP configuration** with **Restart running
sessions** (after confirmation; restarts two at a time and reports failures) or
**Later**.

**Connect and authenticate**, or **Continue Agency sign-in** for an observed
challenge, starts an asynchronous connection attempt, retaining the native
process while it initializes and lists tools. The IDE polls progress and shows
reported browser links/device codes only while that job is pending and
unexpired. Closing the view requests cancellation, including when the start
response arrives late; there are no automatic authentication retries. The
default deadline is 120 seconds. A completed job updates tool inventory rather
than asserting permanent or universal authorization.
If tools arrive while a native sign-in challenge is still pending, the probe
cannot establish completed sign-in or reusable credentials. This interrupted
observation survives app restarts, disables continuation of that unsupported
flow, and directs the user to complete service sign-in in the native CLI.
An explicit tools check can observe a changed native authentication state.

IDE GitHub and Azure credentials are refreshed without interpreting helper
timeouts or unavailable keyrings as a confirmed logout. Sign-out blocks new
credential checks and publication, drains existing checks before erasing the
native credential, and discards results from older account generations.
Account status checks report unavailable storage/network helpers as errors,
preserving the last known account instead of demanding another sign-in. The
account controls expose retry and sign-out failures explicitly. A successful
status check silently refreshes the credential snapshot before acknowledging
the account, so a login completed outside the IDE reaches newly launched
sessions and supported stdio MCP servers without waiting for the warm interval.
Running processes retain their original environment and may need an explicit
restart; this does not interrupt or replay an active conversation.
These safeguards do not make a GitHub or Azure DevOps token interchangeable
with another MCP's audience, tenant, permissions or native credential cache.

**Accounts > Azure DevOps** supports multiple hosted organizations using the
same Microsoft account. **Add organization** accepts a bare organization or
an HTTPS repository URL; modern and legacy URL aliases deduplicate to one
organization entry. Existing saved sign-in settings migrate without replacing
the default organization. On first migration, Azure repositories already in
the workspace also contribute organization targets. Each entry checks native
credentials silently and sequentially, shows its own account/status/error, and
offers explicit sign-in. A failed check for one organization does not mark
another connected organization signed out or hide Microsoft-only providers.
Explicit sign-in completes Git Credential Manager's native `get` / `store`
handshake to remember the organization-to-account binding, then verifies a
silent lookup before reporting success. This lets later checks select the
cached account without reopening the browser; a save or confirmation failure
is reported rather than briefly claiming a persistent sign-in.
Saved targets and remembered display names are local UI preferences, not stored
tokens or proof of current authorization.

**Forget** removes only that entry from the list; it does not erase shared
Microsoft credentials. **Sign out saved organizations** requires confirmation
when multiple entries exist and erases their native credential targets. Native
Microsoft credentials can be shared across organizations, so this is not an
isolated per-organization logout and may affect other Azure DevOps access on the
device. Different simultaneous Microsoft identities are not selected here.

The Azure repository picker offers a **Signed-in organization** dropdown from
saved Accounts targets, silently checking each target in sequence. Selecting an
organization immediately loads its `project/repository` list. The search box
matches either project or repository names, case-insensitively; switching
organizations clears the old search and ignores late responses from the previous
target. **Refresh** rechecks saved sign-ins without launching authentication.
Unavailable checks keep last-confirmed entries with a warning instead of falsely
signing them out. Confirmed signed-out targets are excluded from the dropdown.

The repository picker also accepts an Azure DevOps organization or a full repository
URL, including legacy `organization.visualstudio.com` links. A repository URL
uses a direct project/repository lookup instead of requiring organization-wide
repository enumeration. The picker displays the parsed organization, project
and repository separately. Sign-in targets the organization and retains the
original URL for retry; browser or MCP access alone does not establish Studio's
Git Credential Manager sign-in. Permission denials are reported separately
from missing credentials, and **Load** retries even when the input is unchanged.

**Check all configured servers** provides a single workflow for enabled,
configured built-ins. It reports per-server progress and separates verified
tool discovery, observed sign-in requirements and unknown/failure states.
**Reauthenticate required servers** proceeds through supported challenges
after explicit confirmation, keeping only one native sign-in job active.
Agency may reuse cached credentials, but different MCP servers can require
different resources, permissions or accounts. There is no shared "all MCPs
authenticated" flag or inferred token-expiry schedule; a new challenge prompts
reauthentication when observed.

Native tool discovery launches the documented `agency mcp NAME` protocol
process with verified options explicitly preserved. That standalone command
does not merge persisted built-in options. Unsupported option shapes are
reported instead of silently connecting with defaults.

Lists and dialogs belong to the selected category, and switching categories
closes old dialogs and rejects stale completions. Failed loads offer retry rather
than an empty-state claim. Save errors remain inside the editor with its draft;
failed tool probes clear stale inventory and retain explicit errors. Server
enablement uses independent per-card progress; one slow operation does not lock
the category selector or unrelated cards. Removing configuration requires
confirmation, does not uninstall the server, and does not claim to clear stored
OAuth credentials.

Provider behavior is checked against official documentation:
[Copilot MCP setup](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers),
[Copilot CLI reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference),
[Claude Code MCP](https://code.claude.com/docs/en/mcp), and
[Claude managed MCP](https://code.claude.com/docs/en/managed-mcp).
Agency uses its current published `docs/agency/Tools/MCP/mcp.md` and
`docs/agency/CLI/agency-config.md` documentation. Installed CLI versions may
expose fewer operations than rolling documentation; unsupported command or
configuration shapes must fail explicitly without modifying the source.

Agency built-in setup uses the native `--mcp` parser rather than a generic JSON
object setter, because generic setters differ between TOML and YAML. Resolved
raw/custom entries without stable writable-source provenance remain read-only;
the IDE does not guess which inherited file to rewrite. Copilot
and Claude configuration scopes retain their own capabilities; native session
toggles, authentication and reconnect actions are not emulated with invented
configuration fields.

The app-owned Studio bridge has a bounded health check, including protocol/tool
discovery and authenticated access to this app. Recovery retries once and can
repair a recognized stale app-owned registration; it never uses AI remediation,
restarts unrelated sessions, or reports static tool definitions as a live
connection. Persistent failures retain the actual diagnostic instead of forcing
a passing state. Windows command-shell launch specifications preserve quoted
executable paths containing spaces.

## First-run installation

The CLI setup gate detects installation without installing anything. A fresh
profile must explicitly choose an eligible CLI, even if the suggested CLI is
already installed: **Use installed CLI** persists that choice without installing;
**Install and use** persists the choice and starts the selected installer.
Only providers returned as eligible by the API are shown. Agency requires
detected internal-network connectivity and its own authentication. Network
detection never selects or installs it. An Azure sign-in or email does not
enable it.

**Continue without waiting** is available during status checks and installation.
A status check is bounded to 15 seconds; failure or an incomplete response does
not mean a CLI is missing and does not start installation. After 30 seconds
without installer output, the gate reports stalled progress while continuing
to listen for completion.

Deferral closes the progress stream, not the installer process. If the stream
disconnects, the gate reports an unknown outcome and **Check again** rechecks
installation status without starting another possibly concurrent installer.
CLI-dependent features may remain unavailable. Recent output is limited to
200 lines, with oversized lines explicitly marked as truncated.

**Settings → AI & tools → Tools & CLIs** centralizes the active CLI, eligible providers, installed
status, available installation commands, and schema-driven per-CLI configuration
(including executable, arguments, usage, version and sign-in commands when
supported). It uses the existing namespace draft/save/validation flow; saved
command changes may require a restart. Stop live sessions and AI work before
switching. Idle warm/probe blockers offer an explicit **Stop idle background CLI
workers** action; no work is stopped automatically and busy-work rejections
remain visible. New interactive sessions offer only the active installed CLI.

## Finding and browsing settings

Settings opens on **Search**, followed by six categories: **AI & tools**,
**Workspace**, **Appearance**, **Privacy & network**, **System**, and **Advanced**. AI and System
have secondary sections. Common controls remain visible; detailed CLI
configuration, metasession diagnostics and maintenance panels are disclosed on
demand. Schema editors provide purpose, impact, safety and application timing
through inline guidance or the field's information button. Unknown module
behavior is not treated as safe just because a value passes type validation.

The **Search** tab always searches every setting. Name matches appear as you
type; press **Enter** (or **Search with AI**) to submit a natural-language
question, such as "use less memory", to the configured AI. It returns up to
eight related suggestions with reasons. Example searches run with one click.
Only the question and bounded catalog
metadata are sent, never current configuration values. Search uses a tool-free,
internal AI turn with a maximum 45-second deadline (shorter configured deadlines
are preserved), and can incur the configured provider's usual usage charges.
Unknown result IDs are discarded; late responses cannot replace a newer query.
Provider errors leave name matching and manual browsing available. Your query
and results stay on the Search tab while you open and inspect results.

Choosing a suggestion opens its section or the selected schema setting under
Advanced. It never applies a recommendation automatically. Selected schema
edits retain typed validation, persisted drafts and conflict handling; Save sends
only edited values, while Reset restores the entire namespace. Follow the
live-apply or restart confirmation after saving.

### Saved teams for PR reviews

**Workspace → Teams** creates named teams with git usernames or exact PR-author
names. These are local IDE preferences, not GitHub or Azure DevOps membership or
permissions. Up to 30 teams and 200 members per team are supported; usernames
may include a leading `@`, and membership matching ignores case.

In **Open Pull Request → Team**, choose a saved team, the existing **My team
(quick list)**, or **Everyone in this repository**, then optionally select one
member. **Manage saved teams** edits the same saved collection directly in the
picker. Changes synchronize across open surfaces; deleting a selected team
returns to the quick list. Empty saved teams show no PRs, and changing filters
does not discard already selected imports. Filters refine the provider's loaded
PR list rather than issuing an uncapped organization-wide search.

## Automations UX

The **Automations** view (`features/automations/`) manages workspace-global
monitors and subagents. It offers a prompt entry point that starts a metasession
to set up and run an automation, and it also reflects monitors registered by an
in-session AI through the Studio local MCP bridge. Monitors are grouped by mode
(`short` or `long`) and status; subagents appear in their own category.

Monitor cards show name, mode badge, status, origin, progress, planned next
steps, last check result/time, next-run countdown, and run count. Controls call
the `/api/automations` lifecycle endpoints for **Pause**, **Resume**,
**Cancel**, **Run now**, and **Delete**. Opening a detail view shows run history,
retained report output, and the planned-steps timeline.

The view consumes `automation.updated`, `automation.removed`, and
`subagent.updated` from the shared SSE stream so status, progress, run counts,
and planned steps update without polling. Automation AI work is internal and
therefore hidden from workspace session lists while still appearing in **IDE AI**
cost accounting.

## Conventions

- Keep testable logic in `lib/` (parsing, formatting, stream state) — that's where the UI coverage gate applies.
- Use the shared pickers/components rather than re-styling per feature; compact "IDE desktop" styling lives in shared classes (e.g. `picker-field`).
- Reference CSS design tokens from `styles/design-tokens.css`; don't hardcode colors.
