import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadDatasets, renderMarkdownReport } from './eval-report.js';
import { runEvalSuite } from './eval-runner.js';
import { createFeatureAdapters, REQUIRED_EVAL_FEATURES } from './feature-adapters.js';

const datasetsDir = fileURLToPath(new URL('../../evals/datasets', import.meta.url));
const datasets = loadDatasets(datasetsDir);
const adapters = createFeatureAdapters();
const AGENTIC = ['newtask-worker', 'bugbash-tester', 'automation-action'];

describe('AI eval replay (recorded outputs through production builders/parsers)', () => {
  it('covers every AI feature with a labelled dataset and an adapter', () => {
    const byFeature = new Map(datasets.map((dataset) => [dataset.featureId, dataset]));
    for (const featureId of REQUIRED_EVAL_FEATURES) {
      expect(byFeature.get(featureId)?.cases.length ?? 0, featureId).toBeGreaterThanOrEqual(3);
      expect(adapters.has(featureId), featureId).toBe(true);
      expect(byFeature.get(featureId)!.kind, featureId).toBe(AGENTIC.includes(featureId) ? 'agentic' : 'single-turn');
    }
    expect([...byFeature.keys()].sort()).toEqual([...REQUIRED_EVAL_FEATURES].sort());
    expect([...adapters.keys()].sort()).toEqual([...REQUIRED_EVAL_FEATURES].sort());
  });

  it('replays every recorded case and meets each feature threshold', async () => {
    const report = await runEvalSuite({ mode: 'replay', datasets, adapters, now: () => '2026-12-17T00:00:00.000Z' });
    const failing = report.features.filter((feature) => feature.verdict !== 'pass');
    expect(failing.map((feature) => feature.featureId), renderMarkdownReport(report)).toEqual([]);
    expect(report.verdict).toBe('pass');
    expect(report.totals.skipped).toBe(0);
    expect(report.judge).toBe('disabled');
    // Known production gaps stay visible as failing labelled cases; fixing one should relabel it.
    const failed = report.features.flatMap((feature) => feature.cases.filter((entry) => entry.status === 'failed')
      .map((entry) => `${feature.featureId}/${entry.caseId}`));
    const knownGaps = datasets.flatMap((dataset) => dataset.cases.filter((entry) => entry.id.startsWith('known-gap-'))
      .map((entry) => `${dataset.featureId}/${entry.id}`));
    expect(failed).toEqual(knownGaps);
  });
});
