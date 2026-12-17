import type { EvalAi, EvalReport, FeatureAdapter } from './eval-contract.js';
import { createLlmJudge } from './eval-judge.js';
import { loadDatasets, nodeEvalFiles, renderJsonReport, renderMarkdownReport, selectDatasets, writeReport, type EvalFiles } from './eval-report.js';
import { runEvalSuite } from './eval-runner.js';
import { createFeatureAdapters } from './feature-adapters.js';

export const EVAL_PROVIDERS = ['copilot', 'agency', 'claude'] as const;
export type EvalProvider = (typeof EVAL_PROVIDERS)[number];

export interface EvalCliOptions {
  features: string[];
  provider: EvalProvider | null;
  model: string | null;
  outDir: string | null;
  json: boolean;
  judge: boolean;
  includeAgentic: boolean;
  requireProvider: boolean;
  timeoutMs: number;
}

export const EVAL_USAGE = [
  'Usage: eval [--feature <id>[,<id>]] [--json] [--out <dir>]',
  '       eval:live --provider copilot|agency|claude [--feature <id>] [--model <id>] [--timeout-ms <n>]',
  '                 [--judge] [--include-agentic] [--require-provider] [--out <dir>]',
].join('\n');

/** Parses CLI flags; throws with a usage hint on anything unknown or malformed. */
export function parseEvalArgs(argv: readonly string[]): EvalCliOptions {
  const options: EvalCliOptions = { features: [], provider: null, model: null, outDir: null, json: false, judge: false,
    includeAgentic: false, requireProvider: false, timeoutMs: 180_000 };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    const value = (): string => {
      const next = argv[++index];
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value\n${EVAL_USAGE}`);
      return next;
    };
    switch (flag) {
      case '--feature':
        options.features.push(...value().split(',').map((id) => id.trim()).filter(Boolean));
        break;
      case '--provider': {
        const provider = value();
        if (!(EVAL_PROVIDERS as readonly string[]).includes(provider)) throw new Error(`Unknown provider ${provider}\n${EVAL_USAGE}`);
        options.provider = provider as EvalProvider;
        break;
      }
      case '--model': options.model = value(); break;
      case '--out': options.outDir = value(); break;
      case '--timeout-ms': {
        const timeout = Number(value());
        if (!Number.isInteger(timeout) || timeout <= 0) throw new Error(`--timeout-ms must be a positive integer\n${EVAL_USAGE}`);
        options.timeoutMs = timeout;
        break;
      }
      case '--json': options.json = true; break;
      case '--judge': options.judge = true; break;
      case '--include-agentic': options.includeAgentic = true; break;
      case '--require-provider': options.requireProvider = true; break;
      default: throw new Error(`Unknown option ${flag}\n${EVAL_USAGE}`);
    }
  }
  return options;
}

export interface EvalCommandDeps {
  datasetsDir: string;
  reportsDir: string;
  print(text: string): void;
  files?: EvalFiles;
  adapters?: ReadonlyMap<string, FeatureAdapter>;
  now?: () => string;
}

function emit(report: EvalReport, options: EvalCliOptions, deps: EvalCommandDeps): number {
  deps.print(options.json ? renderJsonReport(report) : renderMarkdownReport(report));
  return report.verdict === 'pass' ? 0 : 1;
}

/** `npm run eval`: deterministic replay of every recorded output; exit 0 on pass, 1 on fail, 2 on bad input. */
export async function runReplayCommand(argv: readonly string[], deps: EvalCommandDeps): Promise<number> {
  try {
    const options = parseEvalArgs(argv);
    const files = deps.files ?? nodeEvalFiles;
    const datasets = selectDatasets(loadDatasets(deps.datasetsDir, files), options.features);
    const report = await runEvalSuite({ mode: 'replay', datasets, adapters: deps.adapters ?? createFeatureAdapters(), now: deps.now });
    if (options.outDir) {
      const written = writeReport(report, options.outDir, files);
      deps.print(`Report written to ${written.json} and ${written.markdown}\n`);
    }
    return emit(report, options, deps);
  } catch (error) {
    deps.print(`eval: ${(error as Error).message}\n`);
    return 2;
  }
}

/** Result of preparing a live provider: a ready AI, or a clear reason it cannot run. */
export type LiveConnection = { ok: true; ai: EvalAi; describe: string } | { ok: false; reason: string };

export interface LiveCommandDeps extends EvalCommandDeps {
  connect(provider: EvalProvider, options: { model: string | null; timeoutMs: number }): Promise<LiveConnection>;
}

/**
 * `npm run eval:live`: runs each case's production prompt through a real CLI
 * provider and writes `<reports>/<timestamp>.{json,md}`. An unavailable
 * provider is a skip (exit 0) unless `--require-provider` makes it fail closed.
 */
export async function runLiveCommand(argv: readonly string[], deps: LiveCommandDeps): Promise<number> {
  let options: EvalCliOptions;
  try {
    options = parseEvalArgs(argv);
    if (!options.provider) throw new Error(`--provider is required for live mode\n${EVAL_USAGE}`);
  } catch (error) {
    deps.print(`eval:live: ${(error as Error).message}\n`);
    return 2;
  }
  const files = deps.files ?? nodeEvalFiles;
  try {
    const datasets = selectDatasets(loadDatasets(deps.datasetsDir, files), options.features);
    const connection = await deps.connect(options.provider, { model: options.model, timeoutMs: options.timeoutMs });
    if (!connection.ok) {
      deps.print(`eval:live: skipping ${options.provider} — ${connection.reason}\n`);
      return options.requireProvider ? 1 : 0;
    }
    deps.print(`eval:live: running ${datasets.length} feature datasets on ${connection.describe}\n`);
    const report = await runEvalSuite({
      mode: 'live', datasets, adapters: deps.adapters ?? createFeatureAdapters(), liveAi: connection.ai,
      provider: options.provider, judge: options.judge ? createLlmJudge(connection.ai) : null,
      includeAgentic: options.includeAgentic, now: deps.now,
      onCase: (featureId, result) => deps.print(`  ${result.status.padEnd(7)} ${featureId}/${result.caseId}\n`),
    });
    const written = writeReport(report, options.outDir ?? deps.reportsDir, files);
    deps.print(`Report written to ${written.json} and ${written.markdown}\n`);
    return emit(report, options, deps);
  } catch (error) {
    deps.print(`eval:live: ${(error as Error).message}\n`);
    return 2;
  }
}
