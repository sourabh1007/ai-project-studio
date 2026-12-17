# New Task

**New Task** is an agent you attach to a feature to solve a problem in its
repository end to end: it **plans** the change for you to review, then — on your
approval — **implements** it with a team of parallel agents, opens a **pull
request**, and hands the result to the [Review Board](pr-reviews.md).

> New Task is an [agent](../agents.md). Attach it from a feature that has a
> linked repository; several can run on one feature, each solving a distinct
> problem.

New Task requires an active CLI that supports safe **metasessions**. Use
Copilot, or Claude with safe/nonmanaged configuration and supported API/cloud
credentials. Agency is currently interactive-only for IDE-launched AI
automation; attaching New Task does not bypass that restriction.

## The flow

```
Describe ─▶ Plan ─▶ Review ─▶ Implement ─▶ Summary
 console     (AI)    read it    (AI team)    PR + diffs
 or brief            ▲          in parallel
   └── adopt the live plan ──┘
```

1. **Describe** — choose how to describe the task:
   - **Plan with console** (the default when you add New Task) opens the
     **plan studio**, described below. Adopting its plan skips straight to
     Review.
   - **Write a brief**: write the problem and any context, and choose a
     **Base branch** when offered. **Clarify & suggest** proposes a clearer
     problem statement and missing-information chips so you can supply
     details before planning.
2. **Plan** — a planner metasession reads the repo and produces a concrete,
   reviewable implementation plan. Live logs stream as it works.
3. **Review** — read the plan. Use **Refine with the planner** to discuss
   improvements; a suggestion is a proposal, not consent to modify the plan.
   Apply an accepted revision explicitly, or re-plan. Replanning must not
   silently discard local work or reset an existing checkout.
4. **Implement** — a **lead agent** decomposes the plan into file-disjoint
   slices and dispatches specialized **sub-agents** (developer / tester) that
   each lease their own metasession and work **in parallel**. The lead agent
   reviews the combined result and builds only the affected projects.
5. **Summary** — the PR (title + a **Problem / Solution** description), the list
   of changed files, planning/implementation time, and AI credits.

Use the plan's **Download** control to export the reviewed plan. **New
session** hands the task's context and checkout to an interactive CLI session;
it is not a second automatic implementation run. Changed-file links open a
diff modal, including the full-file view where available.

## Plan studio

The plan studio is a split view for planning by conversation:

```
┌ Planning console ───────────┬ Live discussion (real time) ┐
│ interactive CLI session     ├ Plan (agent-ready, Mermaid) ┤
│ (plan only, no edits)       ├ Suggested next ─ chips      ┤
└─────────────────────────────┴ Update · Download · Use ────┘
```

- **Planning console**: a normal CLI session for this feature. Its first message
  asks the CLI to plan with you without editing files. It starts automatically
  for a newly added task and is remembered per task. If it ends, **Start a new
  console** opens another; the current plan stays.
- **Live discussion**: what you and the CLI write appears within about a second,
  with terminal chrome stripped out.
- **Plan**: whenever the discussion pauses and has moved on meaningfully, one
  shared **metasession** turns the newest console text, plus the previous plan,
  into a compact plan. The plan has a one-line **Goal**, a **Flow** Mermaid
  diagram, 3–8 high-level **Steps** (each listing key **Files**, **Risk** and
  **Done when**), **Acceptance criteria** and **Open questions**. At most one
  turn runs at a time; it never runs per keystroke. **Update now** forces a
  turn. If a turn comes back too thin, the last good plan stays visible.
- **Suggested next**: 2–5 questions, risks and next steps based on the latest
  state of the discussion. Clicking a chip types it into the console (replacing
  the current draft) for you to edit or send.
- **Download plan** saves an **agent-ready** Markdown file. It contains YAML
  front matter (`kind: agent-task-plan`, title, summary, generated time), the
  problem, the plan and explicit agent instructions, so any coding agent can
  execute it as-is.
- **Use this plan** adopts the plan without a separate planning turn: it saves
  the distilled problem, prepares the isolated worktree and branch, and opens
  Review. Implement then works exactly as for a generated plan.

The console transcript is sent to the planner as untrusted data. Only a running
console of the same feature can be read. The prompt (**Live planning console**)
is editable in the agent's settings. Its time budget and transcript size are
`newTask.livePlanTimeoutMs` and `newTask.livePlanMaxTranscriptChars`.

## The agent team

The Implement step shows the hierarchy live:

- **Agents & sub-agents panel** — the lead agent with its sub-agents nested
  underneath, each tagged by role, with **live time, tokens, and AI credits**.
- Click any agent to open its **live log** (the exact prompt it was given, then
  its streamed reasoning and tool activity).
- Click any **changed file** (on an agent card or in the summary) to open its
  **diff**, with a toggle to view the full file on the branch.

Running several sub-agents on their own metasessions — drawing on the
[warm pool](../metasessions.md#runner-chain-composed-in-maints) — is what makes
a large change land quickly instead of one file at a time.

## Cancel & reset

An in-flight run can be **cancelled** from the page: it aborts the background
metasessions (terminating any attached process) and resets the task to a clean
draft. Switching windows does **not** stop planning or implementation — they run
in the background and the page reconnects to the live logs when you return.

## Where the work lives

Each run is isolated in its own git **worktree** and branch, so it never
disturbs your checkout. The worktree persists after the PR is opened, which is
how the file diffs stay viewable. See
[backend-modules.md](../backend-modules.md) (`new-task/`) and
[metasessions.md](../metasessions.md) for the internals.

Interactive sessions under a feature with one planned New Task reuse that
task's existing worktree and branch; they do not create per-session copies or
switch the primary checkout. Once the feature becomes a PR review, sessions
share its PR review checkout. An explicitly bound session keeps its recorded
worktree. If a feature has several task worktrees and the session is not bound
to one, its terminal asks which checkout to use, showing each branch and path.
The selection is saved on the session and reused after reconnects and app
restarts. Cancelling does not launch a CLI or select a default. If a task is
removed or replanned while the picker is open, launch rejects the stale choice
instead of using a different checkout.
Moving a session to another feature clears its binding without removing files,
and the move dialog asks for a destination checkout when needed. Headless API
launches accept a `taskCheckoutId` rather than guessing an ambiguous checkout.

Existing managed checkouts keep their current branch and all local files,
without a replacement prompt. Deleted checkouts are restored through Git at
their last recorded HEAD, including detached commits, or their saved branch.
When neither is available locally, recovery fetches the saved ref, falling
back to remote `master`, and adds a detached worktree at the original path.
Deleted uncommitted files cannot be restored. Recovery never removes a
directory, unlocks a worktree, or replaces the primary clone; Git and fetch
failures remain visible. Queued terminal input is not replayed after recovery.
