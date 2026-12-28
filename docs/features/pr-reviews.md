# PR reviews — review a pull request

A pull request becomes a **PR-review feature** with a **Review Board** tab: an
AI review through evidence-grounded perspectives, a navigable **change graph**,
per-file diffs, inline PR comments that sync to the provider, and
provider-backed approval. Works with **GitHub** and **Azure DevOps**.

## Open a pull request

In the Explorer, use the `+` on a repository row → **Open Pull Request** (or
**Open Pull Request** in a feature's `⋯` menu).

1. Pick from the repository's open PRs (search by number, title, branch or
   author) or enter a PR number/URL. Select up to **ten** for a bulk review.
2. The PR branch is checked out into an isolated git **worktree** and a
   PR-review feature is created. Bulk selections run two checkouts at a time;
   each PR reports its own progress, and failures don't stop the others. A bulk
   batch is grouped as **Bulk PR Review — <date>**.
3. By default a review starts automatically. Choose **Import only; review
   later** to create the checkout without running AI; **Prepare review** on the
   board starts it later with the saved setup. Import options accept a model,
   perspectives, instruction skills and business context (saved per PR).

Automatic reviews queue independently of other imports; the UI runs up to three
at a time. Each waits for its change graph before analysis. Closing or switching
the tracker tab doesn't stop the queue, and reopening doesn't duplicate runs.
The bulk tracker shows each PR's phase, active perspectives, AIC, **Review
time**, and the batch's **Batch elapsed** / **Batch review time** (wall-clock,
not the sum of parallel reviews).

Opening an existing PR feature never resets its review or starts graph/AI work.

Only open pull requests can be checked out. Importing a PR, converting a
feature to one, or **Take latest** on a PR that was already merged (GitHub
`MERGED`, Azure DevOps completed) or closed/abandoned stops before any git
fetch. It reports that the PR was merged or closed (with the date when known)
and that its source branch is gone, rather than a raw git error.

## The Review Board

The board header shows:

- **Start review** / **Retry review** (resumes incomplete perspectives) /
  **Queued · Start now**, and **Cancel review** while running. Automatic
  reviews (restored at startup or started on PR import) run three at a time;
  a queued board can be started immediately, which takes it out of the queue.
- **More review actions** → **Review settings** and **Start a new review**
  (fresh run with fresh evidence).
- **Take latest & retry** when the PR head changed and the review needs fresh
  evidence.
- **Approve PR** once the review is complete and signed off (see below).

The default page centers on **Problem**, **Solution** and **Review comments**:

- **Read explanation** leads with plain-language problem/solution narratives;
  **Full explanation** expands a before/after scenario with excerpts from the
  captured diff (never invented code). Long saved prose stays under **Original
  review text**.
- **View changes** leads with the explanation; **Captured code and revision**
  expands the diffs. Click the **files changed** count to browse changed-file
  diffs and add inline comments.
- **Acceptance criteria and source evidence** lists every captured requirement
  with its source and a **Supported / Violated / Not assessed / Ambiguous**
  outcome. **Load/Reload context with metasession** refreshes business context
  without rewriting existing findings.
- **Project details** (in the summary) names the changed projects, manifests,
  languages, base branch and commit.
- **Details** leads with perspective outcomes; technical IDs and collection
  notes are collapsed. **Decisions** records merge/split, severity and
  disposition decisions with a required reason, reversible history, and an
  incremented assessment revision.
- **Already discussed** annotations come from the live PR discussion; refreshing
  them never rewrites the analysis.

Findings keep their original observations, contributing perspectives and skill
references. Exact duplicates are grouped automatically; uncertain matches are
listed as **Possible duplicates**. Filters change presentation only.

Each perspective shows its own analysis time and live vendor-reported **AIC**;
missing billing is shown as unavailable or partial, never estimated.

### How the review is produced

- **Business context:** before a new review, a metasession gathers context from
  captured repository requirements (`BUSINESS.md`, `REQUIREMENTS.md`,
  `docs/business/**`, `docs/requirements/**`), linked same-repository
  issues/work items, PR intent and code excerpts. For Azure repositories a
  read-only resource reader can also query an enabled Agency Bluebird built-in;
  unavailable resources fall back to captured evidence. Every expectation must
  quote a source; PR/code-derived expectations are labelled **inferred** and
  can't satisfy business-policy approval gates. No clarification is required.
- **Pinned evidence:** preparation pins the PR head and the live target-branch
  commit in the review worktree (fetching it by SHA, or the target branch when
  the server refuses unadvertised commits). Refs, the checkout and local files
  are never changed.
- **Prompt budget:** each perspective's whole prompt is capped by
  `reviewBoard.maxPromptContextChars` (240,000 characters by default) because
  perspectives run in parallel on warm metasessions. Guidance, board, PR
  description and discussion come first; captured context gets the rest (at
  least 40,000 characters). Over budget, full file contents are dropped first,
  then remaining diffs, and every omission is stated. Don't remove this cap:
  uncapped prompts held warm sessions for minutes or timed out and stalled the
  whole review.
- **Validation:** analysis requires a **Ready** change graph. A perspective
  completes only with a usable JSON review: findings need a title, detail and
  evidence; a clean review returns `findings: []` with a nonblank summary; a skip
  needs a reason. Unusable responses use the bounded retry flow (ending in a
  cold attempt), then report a failure — never an approved result.
- **Persistence:** validated perspective results are saved with the review's
  head and graph revision and restored by the read-only board GET. Concurrent
  requests for the same perspective share one analysis. A new run keeps bounded
  history rather than mixing results.
- Tool-free review prompts are delivered over standard input (not oversized
  command lines); tool restrictions and native MCP policy are unchanged.

### Run lifecycle and guarantees

- A run's status is `prepared | running | completed | failed | cancelled |
  interrupted` (`review-board/review-run-contract.ts`). Options can't change
  while a run is active.
- **The run belongs to the backend.** `POST
  /features/:featureId/review-board/analyze-perspectives` starts the run (or
  attaches to the active one) and streams NDJSON events: `phase`, `capacity`,
  `analyzing` (with `transport: 'cold'` on a fallback), `retrying`, `analyzed`,
  `failed` (with `failureClass`), a `heartbeat` every
  `reviewBoard.streamHeartbeatMs` (15 s) and a final `done` with the run
  status. Preparation and execution run under the service's own controller:
  closing the stream only detaches it; only `POST .../review-board/cancel`
  cancels. `GET /features/:featureId/review-board/run/stream` reattaches without
  starting work — it replays each perspective's latest state and tails the run,
  or sends a single `done` with the persisted status when nothing is running.
- **Connection loss.** When the stream fails (network error, gateway 5xx, or no
  event for 45 s after the request was sent) the board shows **Reconnecting…**,
  re-reads the run and reattaches with exponential backoff (1 s doubling, capped
  at 30 s) while the run is followed. The 45 s watchdog starts only once the
  request leaves the client long lane, so a start queued behind other long
  streams just waits. Until the start-or-attach POST provably reached the
  server (an OK response or any event) retries resend the POST; only then do
  they switch to the GET reattach. Lost connections never mark perspectives
  failed. Opening a
  board whose run is executing on the backend follows it the same way.
- **Restarts.** A backend restart marks a running run **interrupted**
  (`pr-review/pr-review-reconciler.ts`) and, with `reviewBoard.resumeInterrupted`
  (default on), resumes it in the background: only perspectives without a saved
  analysis (and Final Decision) re-run. If the live PR head or pinned target
  commit changed, the run is not resumed; it records `resumeBlocked` and the
  board asks for a fresh review. **Retry review** on a failed or interrupted run
  does the same — completed perspectives are kept; cancelled runs need **Start a
  new review**.
- **Metasession capacity.** Strict warm reviews reserve agent-lane capacity
  while preparing, wait (bounded) for a ready metasession and show what they wait
  for (**Waiting for metasessions — 2 of 4 starting…**), retry transient
  failures automatically and, by default, run a perspective that cannot get a
  warm session within 2 minutes on a one-off tool-free CLI process (shown on the
  perspective). See [metasessions](../metasessions.md#review-board-fan-out).
- **Failure reasons.** Incomplete perspectives are grouped by class —
  connection, capacity, timeout (with waited/ran time), provider (CLI, sign-in,
  model) or AI (unusable output) — each with a suggested action; the raw message
  stays under **Technical details**.
- Assessments are `concerns | no-concerns | insufficient-evidence |
  not-applicable`; the parser rejects anything else. The Business lens reports
  `insufficient-evidence` when requirements are absent rather than passing.
- Approval reads required perspectives from the run manifest
  (`run.perspectiveIds`) and rejects runs where any lacks an analysis for that
  run or reports `insufficient-evidence` (`pr-review/pr-approval-service.ts`).
- If findings exceed the storage bound, Final Decision synthesis fails with
  "Results are incomplete"; findings are never dropped silently.
- The change-graph attention overlay (`reviewAttentionByPath`) appears only
  when the graph head and `run.graphGeneratedAt` match the captured review.
- `review-board/review-quality-evaluation.ts` is a deterministic synthetic
  replay used by the [eval harness](../evals.md), not a live quality or cost
  benchmark.

### Review guidance and skills

**Review skills** groups the repository guidance, IDE skills and shared context
captured for the review, with tags for guidance **captured** versus **cited** by
findings. Neither proves compliance or tool execution.

- Repository guidance comes from `reviewBoard.context.guidancePaths` (default
  `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`,
  `.github/instructions/**/*.instructions.md`, and `SKILL.md` files under
  `.github/skills`, `.agents/skills`, `.claude/skills` and `skills`), plus
  ancestor instruction files of changed paths. `applyTo` patterns are matched
  against changed paths with a linear-time glob matcher (`*`, `**`, `**/`,
  nested `{a,b}` groups), so untrusted patterns cannot stall the API thread.
- Task skills are selected by matching `applyTo`, meaningful name/description
  matches, or an explicit path or `/skill-name`.
- The Skills view's **Cosmos DB IDE skills** (14 editable checklists) are
  selected automatically for Cosmos DB repositories or captured SDK usage,
  alongside feature-tagged instructions. Explicit review skill selections
  (including an empty selection) take precedence.

## The change graph

A deterministic, static map of the functions/types the PR changed and how they
connect (no AI).

- Zoom and pan, or **Open full screen** (Esc exits).
- Toggle callers to show or hide surrounding call sites (blast radius).
- Select a node for its **code diff** and inline **PR comments**; click a
  connected file in the focused diagram to jump to it.
- Test files (including .NET `*.Tests`/`*.Test.*`/`*UnitTests` projects) are in
  the test category; **Code changes** shows production changes only.
- Edge labels read in arrow direction: `caller() → Symbol` means `caller` uses
  `Symbol`; `init Symbol` marks a module/field/base-type reference. Dense edges
  collapse to `first +N`. Names inside comments, strings, imports or
  namespace/package declarations never create edges.
- Languages: **C#**, **JavaScript/TypeScript** (incl. `.mjs/.cjs/.mts/.cts`),
  **Java**, **Rust**, **C/C++**, and **Azure Service Fabric** manifests
  (`ApplicationManifest.xml` → `ServiceManifest.xml` / `Settings.xml`). Coverage
  of every language construct is not guaranteed.
- Graph analysis runs in a bounded background worker (`backgroundWork` config,
  see [development](../development.md#non-blocking-background-work)), not on the
  API thread. Caller discovery is capped at 50,000 directory entries and 6,000
  file reads. A slow graph fails with Retry without blocking other requests;
  refreshing or deleting the review cancels it.
- A missing diff can mean binary content, a collection bound or a failed read;
  the explanation says which.

## Comments

Comments render Markdown/GFM and sync to the PR. In a file's diff, **click any
line** to open an inline composer anchored to it; existing threads render under
their line, and threads outside the shown diff are listed above it.

Publishing review-generated comments records a durable operation key first. A
lost provider response becomes **uncertain** (never auto-retried); reconciliation
looks for the operation marker in the PR discussion, and **Review publication
recovery** lets you resolve the rest. This enables reconciliation, not an
exactly-once guarantee.

## Sign-off and approval

Marking perspectives or the PR reviewed is local sign-off; it posts nothing.
Comments and **Approve PR** are the only remote actions.

**Approve PR** asks for confirmation (showing the commit and any open findings)
and then submits approval as the signed-in reviewer. If you already approved,
the board shows **Already approved** instead of voting again; GitHub approvals
name the reviewed `commit_id`, and Azure DevOps votes use your organization
identity.

API contract:

- `POST /features/:featureId/pr-review/approve` with
  `{ expectedHeadSha, expectedReviewUpdatedAt?, expectedRunId?, expectedAssessmentRevision? }`.
  Manifest-backed reviews require run ID and assessment revision. The backend
  requires completed persisted analyses for every selected perspective on that
  exact graph/head, re-checks the live provider head and target-branch tip, and
  then calls the provider. Concurrent clicks share one operation; provider
  failures are reported, never shown as success.
- `GET /features/:featureId/pr-review/approval-status` does a lightweight
  provider revision read and eligibility check only (no fetch, no graph rebuild).
- A changed head, target branch or pinned base requires a fresh review.
- A **completed** (Azure DevOps) or **merged** (GitHub) PR can still be
  reviewed and retried: it is pinned to its final source head and the target
  commit it merged into (Azure `lastMergeTargetCommit`, GitHub `base.sha`)
  instead of the live target tip. Approval status reports it as no longer
  active and approval is refused. Abandoned or closed-unmerged PRs cannot be
  pinned.

## Worktrees and cost

Each review uses a worktree in a sibling `.ai-worktrees` directory, removed when
you delete the PR-review feature. To reclaim orphaned checkouts, use **Settings ›
System › Review worktrees** (also reachable from **Manage worktrees** in the
status-bar resource panel); primary and in-use checkouts are protected.

Review generation runs as metasessions, so its cost is itemized as **IDE AI**
and on the board's AIC meters. See [Usage & cost](usage-and-cost.md).

## Related

- [Feature categories](feature-categories.md) — PR reviews are a kind of feature.
- [Agents](../agents.md) — the Review Board is an attachable agent.
- [Architecture](../architecture.md#pr-review) — diff collection, prompt and
  persistence internals.
