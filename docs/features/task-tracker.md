# Task Tracker — organize and launch work

Click **Task Tracker** in the activity bar (formerly *Planner*; code, routes and config still use the `planner` id). It is a dated task list with a backlog,
separate from a feature's New Task plan.

Organizing, importing and exporting tasks needs no AI. **AI summaries**,
**automatic work tracking** and AI-backed launches run as metasessions on the
active CLI, count toward **IDE AI**, and follow its
[headless execution policy](../adding-a-provider.md#headless-tool-isolation).

## Plan your day

- Pick a date, add a title and optional notes, and set a task's status.
- Move unfinished work to another day, or defer it to **Backlog** and restore it
  to a date later. Quick-add drafts survive view switches.
- **Import tasks** pulls Azure DevOps work items/PRs and GitHub issues/PRs.
  Choose the repository/source and apply its filters. **Search loaded …** and
  **Team** refine only the already-loaded list; the dialog shows loaded/shown
  counts and any cap.
- Export the selected day's tasks as **Markdown**, **JSON** or **CSV**.
- Generate an AI **Day / Month / Year** summary (optional prompt) and download
  it as Markdown or HTML.

## Launch work

A task offers **Session**, **New Task** or **Review Board** (when a PR can be
resolved). Confirm the target repository when asked. Launching creates or links
the workspace destination and opens it; later opens reuse that link instead of
creating duplicates.

- Interactive launches keep the task queued until the CLI composer is ready.
  Answer any trust/setup/sign-in question in the terminal (or configure
  [setup answers](console-control.md#setup-questions)); the task is then
  submitted once. If readiness isn't detected within
  `terminal.instructionSeedReadyTimeoutMs`, manual input is released and the
  task is not submitted. `terminal.instructionSeedQuestionPattern` and
  `instructionSeedReadyPattern` tune detection.
- Progress and failures show on the task. After a connection loss, use the
  offered recovery/retry: it reconciles the original operation. Don't create a
  replacement task while the outcome is unknown. A deleted destination is
  reported rather than opening unrelated work.
- Switching views does not cancel background launches.

## Automatic work tracking

Tracking (on by default) turns recent workspace activity into tasks in
the background, independently of the Task Tracker view.

- **Schedule** (`planner-tracking` config): polls every 15 s (`pollMs`) through
  a bounded queue; new sessions and activity prioritize their workspace. Each
  workspace is analyzed at most once every 5 min (`minRefreshMs`), with a 3 min
  timeout (`timeoutMs`). Failures back off 1, 2, 4… min up to 30 min
  (`retryMs`, `maxRetryMs`). Discovery looks back 24 h (`lookbackHours`, max
  7 days).
- **Evidence:** recent prompts and completed responses (up to four sessions ×
  four turns, 48,000-character budget), correlated agent operations, mentioned
  PR URLs and recorded skill events. Background/internal sessions are excluded.
  The extraction turn never gets tools; source excerpts are sent to the
  configured provider and evidence is stored locally.
- **Matching:** independent deliverables are split and semantically matched to
  existing tasks; stable work keys and full PR URLs prevent replay duplicates. A
  response creates/updates at most eight tasks, each keeping at most twenty
  evidence items. Matching is AI-assisted, not guaranteed deduplication.
- **Evidence view:** the AI icon on a tracked task shows its evidence (prompts,
  reported results, agent state, PR mentions, skill activity). Completion is
  *reported*, not proof that tests passed or a PR was pushed.
- **Your edits win:** generated title/notes/status update only until you edit
  that field; dates, priority, backlog and launch links are never rewritten.
  Deleting a tracked task keeps a tombstone so the same work doesn't recreate it.
- **Auto tracking** disclosure: pause/resume (persists across restart and
  cancels in-flight tracking, keeping existing tasks), queue and error status,
  and the cost/privacy note. Provider failures leave tasks unchanged and retry
  with backoff.

## Teams meetings

The **Tasks | Meetings** switch beside the title opens meeting involvement:
Teams meetings you attended, your contribution, and stats on hours attended,
talk time, talk share, meetings organized and top topics for a Week, Month or
Year (local calendar days).

- **Requirements:** the Agency CLI (Microsoft internal) installed and signed in
  to Microsoft 365, on the corporate network, with MCP enabled
  (`mcp.enabled`) and `mcp.headlessPolicies.agency` = `native`. Otherwise the
  tab explains why it is unavailable; your tasks are unaffected.
- **Opt-in:** off by default. Turning it on imports the last 30 days
  (`lookbackDays`), then syncs incrementally. **Sync now** starts a pass
  immediately; **Turn off** cancels in-flight work and keeps imported data.
  The background job is **Meeting tracker** (pausable).
- **Data sources** (Agency MCP servers, read-only tools only; one server
  process per pass, always closed): `calendar` (calendar view; attendance
  reports, transcripts and AI insights for each ended Teams meeting),
  `m365-user` (your identity, once) and `workiq` (one M365 Copilot question per
  day). Every meeting is asked with its join URL alone; only for meetings you
  organize is a refused or empty answer retried with your organizer id. Graph
  usually serves attendance reports to organizers only, and transcripts and
  insights are often unavailable. Permission and not-found answers mean "not
  available", never a failed pass. Meetings not checked yet show
  **Checking details…**; the list refreshes as checks finish. When the probe
  logic changes (`PROBE_VERSION`), meetings checked by an older version are
  checked again at the next calendar listing.
- **Measured vs estimated:** every number records its source and is labelled.
  - Attended: attendance report (measured) › transcript shows you speaking
    (measured) › M365 Copilot says you attended (estimated). Otherwise the
    meeting is *invited, unconfirmed* and is not counted as attended.
    Declined and cancelled meetings are excluded.
  - Minutes attended: attendance report (measured) › scheduled length
    (estimated, labelled "scheduled length").
  - Talk time, share and turns: transcript cue durations (measured) › M365
    Copilot's spoken minutes (estimated). If no transcript speaker matches your
    name, talk time stays unknown ("speaker not identified").
  - Topics, contributions and action items: AI summary of your transcript
    lines › Teams AI insights › M365 Copilot answers.
- **Tasks:** each attended meeting becomes one done task (`Meeting: <subject>`)
  on the meeting's day, with an involvement line (for example *Attended 60 min
  (estimated, scheduled length) · spoke 2.5 min (5%, measured)*), your
  contributions, action items and topics. The AI icon shows per-source evidence.
  As with work tracking, generated title/notes/status update only until you edit
  them, and a deleted meeting task is not recreated.
- **Privacy and cost:** results are stored locally (`tasks.db`). Your own
  transcript lines plus brief anonymized context are summarized in one
  tool-free turn by your background AI provider (counts toward **IDE AI**);
  excerpts are discarded after summarizing. M365 Copilot answers are untrusted
  estimates: they are validated, clamped and matched to calendar meetings by
  start time and subject, and unmatched answers are dropped. Nothing is
  created or changed in Teams or Outlook.
- **Schedule** (`meetings` config): a pass every 60 s (`pollMs`) does a bounded
  slice of work: list the calendar at most every 30 min (`syncIntervalMs`, in
  `windowDays` windows), probe ended meetings for up to `probeBudgetMs` (120 s;
  at most `maxProbesPerPass`, 200; `probeGapMs` 500 ms between meetings, since
  Agency's upstream fails bursts with HTTP 500), re-checking recent ones a few
  times as transcripts appear. Transient errors (throttling, upstream 5xx,
  timeouts) are retried with the doubling `retryMs` backoff up to
  `maxProbeErrors` (5) times whatever the meeting's age; two failing meetings in
  a row end probing for that pass. Ask WorkIQ about one day per pass: back to back every
  `workiqImportGapMs` (20 s) while a day has never been asked, otherwise every
  `workiqGapMs` (2 min; `workiqTimeoutMs` 120 s), summarize
  one meeting (`summaryEnabled`, `summaryMaxChars`), then update tasks. Other
  keys: `enabled` (initial opt-in), `callTimeoutMs`, `maxTranscriptChars`
  (larger transcripts are skipped), `workiqEnabled`, `retryMs`/`maxRetryMs`
  (doubling backoff for failed passes and days).

## Related

- [Feature categories](feature-categories.md) — where launched work lives.
- [Sessions](sessions.md), [New Task](new-task.md), [PR reviews](pr-reviews.md).
- [Usage & cost](usage-and-cost.md) — IDE AI attribution.
