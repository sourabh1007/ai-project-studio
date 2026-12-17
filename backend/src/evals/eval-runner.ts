import {
  EVAL_REPORT_LABEL,
  type CaseResult,
  type CheckOutcome,
  type EvalAi,
  type EvalAiReply,
  type EvalCase,
  type EvalDataset,
  type EvalMode,
  type EvalReport,
  type FeatureAdapter,
  type FeatureResult,
} from './eval-contract.js';
import type { EvalJudgePort } from './eval-judge.js';
import { resolvePath, scoreCheck, skippedOutcome, textOf, type ScoreContext } from './eval-scorers.js';

export interface RunEvalOptions {
  mode: EvalMode;
  datasets: readonly EvalDataset[];
  adapters: ReadonlyMap<string, FeatureAdapter>;
  /** Provider-backed AI for live mode; replay always uses each case's recording. */
  liveAi?: EvalAi;
  provider?: string | null;
  /** Optional rubric judge; only consulted in live mode. */
  judge?: EvalJudgePort | null;
  /** Live mode skips agentic scenarios (they need tools and a workspace) unless enabled. */
  includeAgentic?: boolean;
  now?: () => string;
  onCase?: (featureId: string, result: CaseResult) => void;
}

const mean = (values: number[]): number | null =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function skippedCase(entry: EvalCase, reason: string): CaseResult {
  return { caseId: entry.id, description: entry.description, status: 'skipped', score: null, error: null,
    skipReason: reason, latencyMs: null, promptChars: 0, checks: [] };
}

async function runCase(
  entry: EvalCase,
  dataset: EvalDataset,
  adapter: FeatureAdapter | undefined,
  options: RunEvalOptions,
): Promise<CaseResult> {
  if (options.mode === 'replay' && !entry.recorded) return skippedCase(entry, 'no recorded output to replay');
  if (options.mode === 'live' && entry.replayOnly) return skippedCase(entry, 'replay-only parser edge case');
  if (options.mode === 'live' && dataset.kind === 'agentic' && !options.includeAgentic) {
    return skippedCase(entry, 'agentic scenario: replay-only unless --include-agentic');
  }
  const prompts: string[] = [];
  let reply: EvalAiReply | null = null;
  const source: EvalAi = options.mode === 'replay' ? async () => entry.recorded! : options.liveAi!;
  const ai: EvalAi = async (prompt) => {
    prompts.push(prompt);
    reply = await source(prompt);
    return reply;
  };
  let value: unknown = null;
  let error: string | null = null;
  try {
    if (!adapter) throw new Error(`No adapter is registered for ${dataset.featureId}`);
    value = await adapter.run(entry.input, ai);
  } catch (caught) {
    error = errorText(caught);
  }
  const answered = reply as EvalAiReply | null;
  const ctx: ScoreContext = {
    value, raw: answered?.text ?? '', prompt: prompts.join('\n\n'), error,
    reply: answered ? { latencyMs: answered.latencyMs, inputTokens: answered.inputTokens, outputTokens: answered.outputTokens } : null,
  };
  const checks: CheckOutcome[] = [];
  for (const check of entry.checks) {
    if (options.mode === 'live' && check.replayOnly) {
      checks.push(skippedOutcome(check.type, 'replay-only exact-output check'));
    } else if (check.type !== 'judge') {
      checks.push(scoreCheck(check, ctx));
    } else if (options.mode !== 'live' || !options.judge) {
      checks.push(skippedOutcome('judge', 'LLM judge disabled (replay mode or no judge configured)'));
    } else if (error !== null) {
      checks.push({ type: 'judge', passed: false, skipped: false, score: 0, detail: `not scored: adapter raised ${error}` });
    } else {
      try {
        const output = check.target === 'raw' ? ctx.raw : textOf(resolvePath(value, check.path));
        const verdict = await options.judge.judge({ featureId: dataset.featureId, caseId: entry.id, rubric: check.rubric,
          prompt: ctx.prompt, output });
        checks.push({ type: 'judge', passed: verdict.score >= check.minScore, skipped: false, score: verdict.score,
          detail: `judge ${verdict.score.toFixed(2)} (min ${check.minScore}): ${verdict.rationale}` });
      } catch (caught) {
        checks.push({ type: 'judge', passed: false, skipped: false, score: 0, detail: `judge failed: ${errorText(caught)}` });
      }
    }
  }
  const scored = checks.filter((check) => !check.skipped);
  const base = { caseId: entry.id, description: entry.description, error, latencyMs: answered?.latencyMs ?? null,
    promptChars: ctx.prompt.length, checks };
  if (!scored.length) return { ...base, status: 'skipped', score: null, skipReason: 'every check was skipped' };
  return { ...base, status: scored.every((check) => check.passed) ? 'passed' : 'failed',
    score: mean(scored.map((check) => check.score)), skipReason: null };
}

function aggregate(dataset: EvalDataset, adapter: FeatureAdapter | undefined, cases: CaseResult[], mode: EvalMode): FeatureResult {
  const thresholds = dataset.thresholds;
  const scoredCases = cases.filter((result) => result.status !== 'skipped');
  const passed = scoredCases.filter((result) => result.status === 'passed').length;
  const passRate = scoredCases.length ? passed / scoredCases.length : null;
  const meanScore = mean(scoredCases.map((result) => result.score!));
  const reasons: string[] = [];
  if (!adapter) reasons.push('no adapter registered');
  if (dataset.cases.length < thresholds.minCases) reasons.push(`only ${dataset.cases.length} cases (min ${thresholds.minCases})`);
  if (passRate !== null && passRate < thresholds.minPassRate) {
    reasons.push(`pass rate ${passRate.toFixed(2)} below ${thresholds.minPassRate}`);
  }
  if (meanScore !== null && meanScore < thresholds.minMeanScore) {
    reasons.push(`mean score ${meanScore.toFixed(2)} below ${thresholds.minMeanScore}`);
  }
  if (!scoredCases.length && mode === 'replay') reasons.push('no replayable cases');
  const verdict = reasons.length ? 'fail' : scoredCases.length ? 'pass' : 'skipped';
  return {
    featureId: dataset.featureId, kind: dataset.kind, binding: adapter?.binding ?? 'missing', thresholds,
    caseCount: cases.length, scored: scoredCases.length, passed, passRate, meanScore, verdict, reasons, cases,
  };
}

/** Runs every dataset through its feature adapter, scores it and aggregates a verdict. */
export async function runEvalSuite(options: RunEvalOptions): Promise<EvalReport> {
  if (options.mode === 'live' && !options.liveAi) throw new Error('Live evaluation needs a provider-backed AI');
  const features: FeatureResult[] = [];
  for (const dataset of options.datasets) {
    const adapter = options.adapters.get(dataset.featureId);
    const cases: CaseResult[] = [];
    for (const entry of dataset.cases) {
      const result = await runCase(entry, dataset, adapter, options);
      options.onCase?.(dataset.featureId, result);
      cases.push(result);
    }
    features.push(aggregate(dataset, adapter, cases, options.mode));
  }
  const all = features.flatMap((feature) => feature.cases);
  return {
    label: EVAL_REPORT_LABEL,
    mode: options.mode,
    provider: options.mode === 'live' ? options.provider ?? null : null,
    generatedAt: (options.now ?? (() => new Date().toISOString()))(),
    judge: options.mode === 'live' && options.judge ? 'enabled' : 'disabled',
    verdict: features.some((feature) => feature.verdict === 'fail') ? 'fail' : 'pass',
    totals: {
      features: features.length, cases: all.length,
      scored: all.filter((result) => result.status !== 'skipped').length,
      passed: all.filter((result) => result.status === 'passed').length,
      failed: all.filter((result) => result.status === 'failed').length,
      skipped: all.filter((result) => result.status === 'skipped').length,
    },
    features,
  };
}
