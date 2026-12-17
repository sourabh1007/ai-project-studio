import { existsSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineAdapter, evalMetaRunner } from './adapter-kit.js';
import { EVAL_PROVIDERS, parseEvalArgs, runLiveCommand, runReplayCommand, type LiveCommandDeps } from './eval-commands.js';
import { evalDatasetSchema, type EvalDataset, type FeatureAdapter } from './eval-contract.js';
import { buildJudgePrompt, createLlmJudge, parseJudgeVerdict } from './eval-judge.js';
import { loadDatasets, renderJsonReport, renderMarkdownReport, selectDatasets, writeReport, type EvalFiles } from './eval-report.js';
import { runEvalSuite } from './eval-runner.js';
import { ALL_FEATURE_ADAPTERS, createFeatureAdapters } from './feature-adapters.js';

const NOW = () => '2026-12-17T01:02:03.456Z';
const echo = defineAdapter({ featureId: 'echo', input: z.object({ text: z.string() }),
  async run(input, ai) { return { text: (await ai(input.text)).text }; } });
const adapters = new Map<string, FeatureAdapter>([['echo', echo]]);

function dataset(cases: unknown[], extra: Record<string, unknown> = {}): EvalDataset {
  return evalDatasetSchema.parse({ featureId: 'echo', description: 'Echo', ...extra,
    cases: cases.map((entry, index) => ({ id: `case-${index}`, featureId: 'echo', description: `Case ${index}`, input: { text: 'hi' }, ...entry as object })) });
}
const pass = { recorded: { text: 'hello', latencyMs: 5 }, checks: [{ type: 'phrases', path: 'text', required: ['hello'] }] };
const fail = { recorded: { text: 'nope' }, checks: [{ type: 'phrases', path: 'text', required: ['hello'] }] };

function memoryFiles(seed: Record<string, string> = {}): EvalFiles & { files: Record<string, string> } {
  const files: Record<string, string> = { ...seed };
  return {
    files,
    list: (dir) => Object.keys(files).filter((path) => path.startsWith(dir)).map((path) => path.slice(dir.length + 1)),
    read: (path) => files[path.replace(/\\/g, '/')]!,
    write: (path, content) => { files[path.replace(/\\/g, '/')] = content; },
    ensureDir: () => undefined,
  };
}

describe('eval contract', () => {
  it('rejects mismatched feature ids and duplicate case ids', () => {
    const base = { id: 'a', featureId: 'echo', description: 'd', input: {}, checks: [{ type: 'error' }] };
    const result = evalDatasetSchema.safeParse({ featureId: 'echo', description: 'd', cases: [base, { ...base, featureId: 'other' }] });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.message)).toEqual(['case featureId must match the dataset', 'duplicate case id a']);
  });
});

describe('adapter kit and registry', () => {
  it('validates case input with a located error', async () => {
    await expect(echo.run({ text: 1 }, async () => ({ text: '' }))).rejects.toThrow('Invalid echo case input at text');
    const root = defineAdapter({ featureId: 'root', input: z.object({}).refine(() => false, 'never'), run: async () => null });
    await expect(root.run({}, async () => ({ text: '' }))).rejects.toThrow('at (root): never');
    expect(root).toMatchObject({ kind: 'single-turn', binding: 'production' });
  });

  it('routes MetaRunner turns through the eval AI', async () => {
    const runner = evalMetaRunner(async (prompt) => ({ text: `re:${prompt}` }));
    expect(await runner.run({ featureId: 'f', prompt: 'p' })).toBe('re:p');
    expect((await runner.runDetailed({ featureId: 'f', prompt: 'q' })).text).toBe('re:q');
  });

  it('refuses duplicate adapters', () => {
    expect(createFeatureAdapters().size).toBe(ALL_FEATURE_ADAPTERS.length);
    expect(() => createFeatureAdapters([echo, echo])).toThrow('Duplicate eval adapter echo');
  });
});

describe('runEvalSuite', () => {
  it('replays recordings, aggregates verdicts and skips unrecorded cases', async () => {
    const onCase = vi.fn();
    const report = await runEvalSuite({ mode: 'replay', datasets: [dataset([pass, pass, pass, { checks: [{ type: 'error' }] }])],
      adapters, now: NOW, onCase });
    expect(report).toMatchObject({ verdict: 'pass', provider: null, judge: 'disabled', generatedAt: NOW(),
      totals: { features: 1, cases: 4, scored: 3, passed: 3, failed: 0, skipped: 1 } });
    expect(report.features[0]).toMatchObject({ verdict: 'pass', binding: 'production', passRate: 1, meanScore: 1 });
    expect(report.features[0]!.cases[0]).toMatchObject({ latencyMs: 5, promptChars: 2 });
    expect(report.features[0]!.cases[3]).toMatchObject({ status: 'skipped', skipReason: 'no recorded output to replay' });
    expect(onCase).toHaveBeenCalledTimes(4);
  });

  it('fails thresholds, too few cases, missing adapters and unreplayable datasets', async () => {
    const ghost = evalDatasetSchema.parse({ featureId: 'ghost', description: 'g',
      cases: [{ id: 'g', featureId: 'ghost', description: 'g', input: {}, recorded: { text: 'x' }, checks: [{ type: 'error', expected: false }] }] });
    const judgeOnly = dataset([{ checks: [{ type: 'judge', rubric: 'r' }], recorded: { text: 'x' } }]);
    const report = await runEvalSuite({ mode: 'replay', adapters, datasets: [dataset([pass, fail]), ghost, judgeOnly] });
    expect(report.verdict).toBe('fail');
    expect(report.features[0]!.reasons).toEqual(['only 2 cases (min 3)', 'pass rate 0.50 below 1', 'mean score 0.50 below 0.9']);
    expect(report.features[1]).toMatchObject({ binding: 'missing', verdict: 'fail' });
    expect(report.features[1]!.reasons[0]).toBe('no adapter registered');
    expect(report.features[1]!.cases[0]!.error).toBe('No adapter is registered for ghost');
    expect(report.features[2]!.reasons).toContain('no replayable cases');
    expect(report.features[2]!.cases[0]).toMatchObject({ status: 'skipped', skipReason: 'every check was skipped' });
  });

  it('runs live with an optional judge and skips agentic scenarios unless enabled', async () => {
    const judged = dataset([
      { checks: [{ type: 'judge', rubric: 'good', minScore: 0.5 }, { type: 'judge', target: 'raw', rubric: 'raw' },
        { type: 'equals', path: 'text', value: 'exact recording', replayOnly: true }] },
      { checks: [{ type: 'judge', rubric: 'bad' }] },
    ], { thresholds: { minCases: 1, minPassRate: 0, minMeanScore: 0 } });
    const judge = { judge: vi.fn(async (request: { rubric: string }) => {
      if (request.rubric === 'bad') throw 'offline';
      return { score: 0.6, rationale: 'ok' };
    }) };
    const liveAi = vi.fn(async (prompt: string) => ({ text: `live:${prompt}` }));
    const report = await runEvalSuite({ mode: 'live', datasets: [judged], adapters, liveAi, judge, provider: 'claude', now: NOW });
    expect(report).toMatchObject({ provider: 'claude', judge: 'enabled' });
    expect(report.features[0]!.cases[0]!.checks.map((check) => [check.passed, check.skipped])).toEqual([[true, false], [false, false], [true, true]]);
    expect(report.features[0]!.cases[1]!.checks[0]!.detail).toBe('judge failed: offline');
    expect(judge.judge).toHaveBeenCalledWith(expect.objectContaining({ output: 'live:hi', prompt: 'hi' }));

    const agentic = dataset([pass], { kind: 'agentic', thresholds: { minCases: 1 } });
    const skipped = await runEvalSuite({ mode: 'live', datasets: [agentic], adapters, liveAi });
    expect(skipped.features[0]).toMatchObject({ verdict: 'skipped' });
    expect(skipped.provider).toBeNull();
    expect(skipped.generatedAt).toMatch(/^\d{4}-/);
    const included = await runEvalSuite({ mode: 'live', datasets: [agentic], adapters, liveAi, includeAgentic: true, judge: null });
    expect(included.features[0]!.cases[0]!.status).toBe('failed');
  });

  it('marks judge checks unscored when the adapter fails, and reports non-Error throws', async () => {
    const broken = defineAdapter({ featureId: 'echo', input: z.object({}), run: async () => { throw 42; } });
    const report = await runEvalSuite({ mode: 'live', datasets: [dataset([{ checks: [{ type: 'judge', rubric: 'r' }] }])],
      adapters: new Map([['echo', broken]]), liveAi: async () => ({ text: '' }), judge: { judge: vi.fn() } });
    expect(report.features[0]!.cases[0]).toMatchObject({ error: '42', latencyMs: null, promptChars: 0 });
    expect(report.features[0]!.cases[0]!.checks[0]!.detail).toBe('not scored: adapter raised 42');
  });

  it('requires a provider-backed AI in live mode', async () => {
    await expect(runEvalSuite({ mode: 'live', datasets: [], adapters })).rejects.toThrow('needs a provider-backed AI');
  });
});

describe('eval judge', () => {
  it('builds a bounded prompt and parses verdicts strictly', async () => {
    const prompt = buildJudgePrompt({ featureId: 'f', caseId: 'c', rubric: 'Be right', prompt: 'p'.repeat(20_000), output: 'o' });
    expect(prompt).toContain('Be right');
    expect(prompt.length).toBeLessThan(13_000);
    expect(parseJudgeVerdict('x {"score":0.8,"rationale":"fine"} y')).toEqual({ score: 0.8, rationale: 'fine' });
    expect(() => parseJudgeVerdict('none')).toThrow('no JSON verdict');
    expect(() => parseJudgeVerdict('{bad}')).toThrow('invalid JSON');
    expect(() => parseJudgeVerdict('{"score":2,"rationale":"x"}')).toThrow('0..1 score');
    const judge = createLlmJudge(async () => ({ text: '{"score":1,"rationale":"ok"}' }));
    expect(await judge.judge({ featureId: 'f', caseId: 'c', rubric: 'r', prompt: 'p', output: 'o' })).toEqual({ score: 1, rationale: 'ok' });
  });
});

describe('reports and datasets', () => {
  it('renders JSON and Markdown with failures and skips', async () => {
    const broken = defineAdapter({ featureId: 'echo', input: z.object({}), run: async () => { throw new Error('bad | input\nline'); } });
    const report = await runEvalSuite({ mode: 'replay', now: NOW, adapters: new Map([['echo', broken]]),
      datasets: [dataset([fail, { checks: [{ type: 'error', expected: false }] }])] });
    const markdown = renderMarkdownReport({ ...report, provider: 'copilot' });
    expect(markdown).toContain('# AI eval report — replay (copilot)');
    expect(markdown).toContain('- error: bad \\| input line');
    expect(markdown).toContain('## Skipped');
    const unscored = await runEvalSuite({ mode: 'replay', adapters, datasets: [dataset([{ checks: [{ type: 'error' }] }])] });
    expect(renderMarkdownReport(unscored)).toContain('| 0/1 | — | — |');
    const clean = renderMarkdownReport({ ...report, features: [] });
    expect(clean).not.toContain('## Failures');
    expect(JSON.parse(renderJsonReport(report)).verdict).toBe('fail');
  });

  it('loads, validates, filters and writes through the file port', async () => {
    const valid = JSON.stringify(dataset([pass, pass, pass]));
    const files = memoryFiles({ 'd/echo.json': valid, 'd/readme.txt': 'x' });
    expect(loadDatasets('d', files).map((entry) => entry.featureId)).toEqual(['echo']);
    expect(() => loadDatasets('d', memoryFiles({ 'd/echo.json': '{' }))).toThrow('Dataset echo.json is not valid JSON');
    expect(() => loadDatasets('d', memoryFiles({ 'd/echo.json': '[]' }))).toThrow('Dataset echo.json is invalid at (root)');
    expect(() => loadDatasets('d', memoryFiles({ 'd/echo.json': '{"featureId":"echo"}' }))).toThrow('invalid at description');
    expect(() => loadDatasets('d', memoryFiles({ 'd/other.json': valid }))).toThrow('must be named echo.json');

    const all = loadDatasets('d', files);
    expect(selectDatasets(all, [])).toEqual(all);
    expect(selectDatasets(all, ['echo'])).toEqual(all);
    expect(() => selectDatasets(all, ['nope'])).toThrow('Unknown eval feature(s): nope');

    const report = await runEvalSuite({ mode: 'replay', datasets: all, adapters, now: NOW });
    const written = writeReport(report, 'out', files);
    expect(written.json.replace(/\\/g, '/')).toBe('out/2026-12-17T01-02-03-456Z.json');
    expect(JSON.parse(files.files['out/2026-12-17T01-02-03-456Z.json']!).verdict).toBe('pass');
    expect(files.files['out/2026-12-17T01-02-03-456Z.md']).toContain('**PASS**');
  });

  it('writes to disk with the default node file port', async () => {
    const dir = fileURLToPath(new URL('../../evals/reports/.unit-test', import.meta.url));
    try {
      const report = await runEvalSuite({ mode: 'replay', datasets: [], adapters, now: NOW });
      const written = writeReport(report, dir);
      expect(JSON.parse(readFileSync(written.json, 'utf8')).totals.cases).toBe(0);
      expect(existsSync(written.markdown)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('eval commands', () => {
  it('parses every flag and rejects malformed input', () => {
    expect(parseEvalArgs(['--feature', 'a, b', '--feature', 'c', '--provider', 'claude', '--model', 'm', '--out', 'o',
      '--timeout-ms', '5', '--json', '--judge', '--include-agentic', '--require-provider'])).toEqual({
      features: ['a', 'b', 'c'], provider: 'claude', model: 'm', outDir: 'o', json: true, judge: true,
      includeAgentic: true, requireProvider: true, timeoutMs: 5 });
    expect(EVAL_PROVIDERS).toEqual(['copilot', 'agency', 'claude']);
    expect(() => parseEvalArgs(['--provider', 'gpt'])).toThrow('Unknown provider gpt');
    expect(() => parseEvalArgs(['--timeout-ms', '0'])).toThrow('positive integer');
    expect(() => parseEvalArgs(['--model'])).toThrow('--model needs a value');
    expect(() => parseEvalArgs(['--out', '--json'])).toThrow('--out needs a value');
    expect(() => parseEvalArgs(['--wat'])).toThrow('Unknown option --wat');
  });

  it('replays to stdout, optionally as JSON and to a report directory', async () => {
    const files = memoryFiles({ 'd/echo.json': JSON.stringify(dataset([pass, pass, pass])) });
    const printed: string[] = [];
    const deps = { datasetsDir: 'd', reportsDir: 'r', files, adapters, now: NOW, print: (text: string) => printed.push(text) };
    expect(await runReplayCommand([], deps)).toBe(0);
    expect(printed.at(-1)).toContain('# AI eval report — replay');
    expect(await runReplayCommand(['--json', '--out', 'r'], deps)).toBe(0);
    expect(printed.at(-2)).toContain('Report written to');
    expect(JSON.parse(printed.at(-1)!).verdict).toBe('pass');
    expect(await runReplayCommand(['--bogus'], deps)).toBe(2);
    expect(printed.at(-1)).toContain('eval: Unknown option --bogus');

    files.files['d/echo.json'] = JSON.stringify(dataset([fail, pass, pass]));
    expect(await runReplayCommand([], deps)).toBe(1);
  });

  it('replays real datasets with the default file port and adapters', async () => {
    const printed: string[] = [];
    const code = await runReplayCommand(['--feature', 'self-heal'], {
      datasetsDir: fileURLToPath(new URL('../../evals/datasets', import.meta.url)), reportsDir: 'unused', print: (text) => printed.push(text) });
    expect(code).toBe(0);
    expect(printed.join('')).toContain('| self-heal | single-turn | production-template | 3/3 | 100% |');
  });

  it('runs live mode, skipping or failing closed when the provider is unavailable', async () => {
    const files = memoryFiles({ 'd/echo.json': JSON.stringify(dataset([pass, pass, pass])) });
    const printed: string[] = [];
    const deps = (connect: LiveCommandDeps['connect']): LiveCommandDeps =>
      ({ datasetsDir: 'd', reportsDir: 'reports', files, adapters, now: NOW, print: (text) => printed.push(text), connect });
    const unavailable = deps(async () => ({ ok: false, reason: 'not signed in' }));
    expect(await runLiveCommand(['--provider', 'copilot'], unavailable)).toBe(0);
    expect(printed.at(-1)).toBe('eval:live: skipping copilot — not signed in\n');
    expect(await runLiveCommand(['--provider', 'copilot', '--require-provider'], unavailable)).toBe(1);
    expect(await runLiveCommand([], unavailable)).toBe(2);
    expect(printed.at(-1)).toContain('--provider is required');
    expect(await runLiveCommand(['--nope'], unavailable)).toBe(2);
    expect(await runLiveCommand(['--provider', 'claude', '--feature', 'missing'], unavailable)).toBe(2);
    expect(printed.at(-1)).toContain('Unknown eval feature(s): missing');

    const ai = vi.fn(async () => ({ text: '{"score":1,"rationale":"hello"}' }));
    const connect = vi.fn(async () => ({ ok: true as const, ai, describe: 'agency (model auto)' }));
    expect(await runLiveCommand(['--provider', 'agency', '--judge', '--timeout-ms', '9'], deps(connect))).toBe(0);
    expect(connect).toHaveBeenCalledWith('agency', { model: null, timeoutMs: 9 });
    expect(printed.join('')).toContain('passed  echo/case-0');
    expect(Object.keys(files.files)).toContain('reports/2026-12-17T01-02-03-456Z.json');
    expect(await runLiveCommand(['--provider', 'agency', '--out', 'elsewhere', '--json'], deps(connect))).toBe(0);
    expect(Object.keys(files.files)).toContain('elsewhere/2026-12-17T01-02-03-456Z.json');
  });

  it('runs live mode over real datasets with the default file port and adapters', async () => {
    const reportsDir = fileURLToPath(new URL('../../evals/reports/.unit-test-live', import.meta.url));
    const printed: string[] = [];
    try {
      const code = await runLiveCommand(['--provider', 'copilot', '--feature', 'self-heal'], {
        datasetsDir: fileURLToPath(new URL('../../evals/datasets', import.meta.url)), reportsDir, now: NOW,
        print: (text) => printed.push(text),
        connect: async () => ({ ok: true, describe: 'fake', ai: async () => ({ text: 'The working directory is not installed on PATH; reinstall it.' }) }),
      });
      expect(code).toBe(0);
      expect(printed.join('')).toContain('skipped self-heal/heal-empty');
      expect(existsSync(`${reportsDir}/2026-12-17T01-02-03-456Z.md`)).toBe(true);
    } finally {
      rmSync(reportsDir, { recursive: true, force: true });
    }
  });
});
