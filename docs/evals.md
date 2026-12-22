# AI evals

The eval harness scores every AI feature of the app against labelled cases.
It generalises the deterministic review-quality replay
(`backend/src/review-board/review-quality-evaluation.ts`) to all features and
reuses its metrics for Review Board perspectives.

| Piece | Path |
| --- | --- |
| Schemas (cases, datasets, checks, reports) | `backend/src/evals/eval-contract.ts` |
| Deterministic scorers | `backend/src/evals/eval-scorers.ts` |
| Optional rubric LLM judge (port) | `backend/src/evals/eval-judge.ts` |
| Runner, thresholds and verdicts | `backend/src/evals/eval-runner.ts` |
| JSON/Markdown reports, dataset loading | `backend/src/evals/eval-report.ts` |
| Feature adapters (production builders/parsers) | `backend/src/evals/adapters-*.ts`, `feature-adapters.ts` |
| CLI orchestration | `backend/src/evals/eval-commands.ts` |
| Thin process entries (coverage-excluded) | `eval-replay-cli.ts`, `eval-live-cli.ts` |
| Datasets | `backend/evals/datasets/<feature-id>.json` |
| Live reports (git-ignored) | `backend/evals/reports/<timestamp>.{json,md}` |

## Datasets

One JSON file per feature, named after its feature id. A dataset declares
`kind` (`single-turn`, or `agentic` for tool-using scenarios), optional
`thresholds`, and at least three cases. Each case has:

- `id`, `description` and `input`: the feature input, validated by the
  adapter's zod schema;
- `recorded`: the model text (plus optional `latencyMs`, token counts and
  provenance) replayed deterministically;
- `checks`: the labelled expectations;
- `replayOnly` (optional): a synthetic parser edge case, such as malformed or
  empty output, that live mode skips.

The recordings are curated, labelled outputs in each provider's real reply
format (`provider: "labelled-fixture"`). They are regression fixtures for the
production parsers and contracts, not a vendor or model benchmark. Refresh a
recording from a live report when a prompt changes materially.

Covered features: settings-explain, settings-search, prompt-improver,
newtask-clarify/plan/refine/live-plan/decompose/review, bugbash-decompose/
generate/prerequisites/report/refine, context-merge, feature-task-plan,
planner-summary, planner-tracking, pr-problem-statement, pr-file-explain,
pr-graph-chat, repo-insights, repo-context-analysis, review-perspectives,
review-context-discovery, session-graph-explain, feature-summary,
session-summary, automation-check and self-heal. The agentic scenarios are
newtask-worker, bugbash-tester and automation-action, scored on their final
structured result. `REQUIRED_EVAL_FEATURES` in `feature-adapters.ts` is the
authoritative list; the replay suite fails if a feature lacks an adapter or
three cases.

## Adapters

An adapter renders the prompt with the feature's **production** builder or
service, sends it through an injected `EvalAi`, and returns the production
parser's structured result. Where the parsing is private, the real service runs
with an eval `MetaRunner`, launcher or store fake. Examples include the
settings assistant, prompt improver, context merge, session summary, work
tracker, live planner, automation runners and review-context discovery.

Two adapters are `production-template` because their prompt assembly is not
importable. `self-heal` mirrors the inline diagnosis prompt in `main.ts`, and
`repo-insights` renders the production config template the same way as the
private service method. Extracting importable builders would make both
`production` adapters. Reports show each adapter's binding.

## Scorers (`checks[].type`)

| Type | Scores |
| --- | --- |
| `json-schema` | Shape validity against a JSON-Schema subset (`type`, `required`, `properties`, `items`, `enum`, bounds, `pattern`, `additionalProperties`). `target: "raw"` checks that the raw model text is valid JSON. |
| `phrases` | Required and forbidden phrases. |
| `regex` | A pattern must, or must not, match. |
| `length` | Minimum and maximum characters. |
| `known-ids` | Every ID must come from the known set; no invented IDs. Use `path`/`field`, or `extract` to regex-capture IDs from text. |
| `mermaid` | A ```` ```mermaid ```` flowchart exists, and its node count is within bounds. |
| `markdown-sections` | Required headings are present, optionally in order. |
| `labelled-items` | Precision and recall of output items against labelled keywords. |
| `review-quality` | Evidence validity, seeded-blocker recall and false positives, using `evaluateReviewQualityFixture`. |
| `equals` | Deep equality at a path. |
| `budget` | Latency, input/output tokens and prompt characters; it is skipped when a measurement is unavailable. |
| `judge` | Rubric LLM judge through `EvalJudgePort`; it is always skipped in replay mode. |
| `error` | The production parser must reject the output, for example invented citations or prose instead of JSON. |

`target` selects the parsed `value` (default), the `raw` model text, or the
rendered `prompt`. `path` is a dot path with indices and `*` wildcards,
such as `slices.*.files.*`. `replayOnly: true` on a check marks an exact-output
assertion that live mode skips.

## Thresholds and verdicts

A case passes when every non-skipped check passes; its score is the mean
check score. Each feature uses `minPassRate` (default 1), `minMeanScore`
(default 0.9) and `minCases` (default 3). A missing adapter, too few cases or
no replayable cases fails the feature. The overall verdict fails if any feature
fails.

Cases named `known-gap-*` deliberately document current production gaps and
are expected to fail. Their datasets lower thresholds just enough, and the
replay suite asserts that exactly these cases fail. If you fix a gap, relabel
its case and restore the default thresholds.

## Replay vs live

**Replay** runs in normal CI. `backend/src/evals/eval-replay.test.ts` runs
inside the backend coverage gate, and you can print a report with:

```bash
npm run eval --workspace backend                      # all features, Markdown report
npm run eval --workspace backend -- --feature newtask-live-plan --json
npm run eval --workspace backend -- --out evals/reports/replay
```

**Live** runs on demand or nightly, never in PR CI. It builds the selected
provider with the same factories as `main.ts`: `createCopilotProvider`,
`createAgencyProvider` or `createClaudeProvider`. Each prompt runs as a one-shot,
tool-free `meta` session, and the reply is extracted with the production
meta-response extractor. Live mode uses the CLI's native MCP configuration and
sign-in, and Studio never handles credentials. It probes the CLI first. If the
CLI is not installed or signed in, live mode prints a clear skip message and
exits 0; `--require-provider` makes it fail closed instead. Agentic scenarios
are skipped unless you pass `--include-agentic`, and `replayOnly` cases and
checks are always skipped in live mode.

```bash
npm run eval:live --workspace backend -- --provider copilot|agency|claude \
  [--feature <id>[,<id>]] [--model <id>] [--timeout-ms <n>] [--judge] [--out <dir>]
```

Reports are written to `backend/evals/reports/<timestamp>.{json,md}`.

`.github/workflows/evals.yml` runs replay on Ubuntu, Windows and macOS on
`workflow_dispatch` and nightly. The live job runs only when the dispatch
`live` input is set, or on the nightly schedule when the `EVALS_LIVE_NIGHTLY`
secret is set. It fails closed without `EVALS_COPILOT_TOKEN` or
`EVALS_ANTHROPIC_API_KEY`. Agency is Microsoft-internal, so run it locally.

## Prompt contract snapshots

Separately from evals, each AI feature has a `*.prompt-contract.test.ts` that
renders its production prompts (default and adversarial inputs) and compares
them with file snapshots in `<module>/__prompt-goldens__/*.md`
(`toMatchFileSnapshot`). A prompt change fails these tests until you review the
rendered diff and update the snapshot (`npx vitest run -u <test file>` from
`backend/`). Never hand-edit a golden to make a test pass.

## Adding a case

1. Pick the dataset `backend/evals/datasets/<feature-id>.json` (or add a new
   dataset, an adapter in `adapters-*.ts` and its id in
   `REQUIRED_EVAL_FEATURES`).
2. Add a case with a realistic `input`, a `recorded` reply in the provider's
   real output format, and labelled `checks`. Prefer property checks
   (`json-schema`, `known-ids`, `markdown-sections`, `mermaid`, `phrases`) that
   also hold live. Mark exact-text `equals` checks `replayOnly`.
3. Run `npx vitest run src/evals --maxWorkers=2 --minWorkers=1` from `backend/`,
   then `npm run eval`.
