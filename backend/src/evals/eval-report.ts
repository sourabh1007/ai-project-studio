import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evalDatasetSchema, type EvalDataset, type EvalReport, type FeatureResult } from './eval-contract.js';

const pct = (value: number | null): string => (value === null ? '—' : `${Math.round(value * 100)}%`);
const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function renderJsonReport(report: EvalReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function featureFailures(feature: FeatureResult): string[] {
  const lines: string[] = [];
  for (const result of feature.cases.filter((entry) => entry.status === 'failed')) {
    lines.push(`- **${feature.featureId} / ${result.caseId}** — ${cell(result.description)}`);
    if (result.error) lines.push(`  - error: ${cell(result.error)}`);
    for (const check of result.checks.filter((entry) => !entry.passed)) {
      lines.push(`  - ${check.type}: ${cell(check.detail)}`);
    }
  }
  return lines;
}

/** Human-readable summary: verdict, per-feature table, then every failing check. */
export function renderMarkdownReport(report: EvalReport): string {
  const lines = [
    `# AI eval report — ${report.mode}${report.provider ? ` (${report.provider})` : ''}`,
    '',
    `> ${report.label}`,
    '',
    `- Generated: ${report.generatedAt}`,
    `- Verdict: **${report.verdict.toUpperCase()}**`,
    `- LLM judge: ${report.judge}`,
    `- Cases: ${report.totals.cases} (${report.totals.passed} passed, ${report.totals.failed} failed, ${report.totals.skipped} skipped)`,
    '',
    '| Feature | Kind | Binding | Cases | Pass rate | Mean score | Verdict | Notes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.features.map((feature) => `| ${feature.featureId} | ${feature.kind} | ${feature.binding} | ${feature.scored}/${feature.caseCount} | ` +
      `${pct(feature.passRate)} | ${pct(feature.meanScore)} | ${feature.verdict} | ${cell(feature.reasons.join('; '))} |`),
  ];
  const failures = report.features.flatMap(featureFailures);
  if (failures.length) lines.push('', '## Failures', '', ...failures);
  const skipped = report.features.flatMap((feature) => feature.cases.filter((entry) => entry.status === 'skipped')
    .map((entry) => `- ${feature.featureId} / ${entry.caseId}: ${entry.skipReason}`));
  if (skipped.length) lines.push('', '## Skipped', '', ...skipped);
  return `${lines.join('\n')}\n`;
}

/** Filesystem port so dataset loading and report writing stay unit-testable. */
export interface EvalFiles {
  list(dir: string): string[];
  read(path: string): string;
  write(path: string, content: string): void;
  ensureDir(dir: string): void;
}

export const nodeEvalFiles: EvalFiles = {
  list: (dir) => readdirSync(dir),
  read: (path) => readFileSync(path, 'utf8'),
  write: (path, content) => writeFileSync(path, content, 'utf8'),
  ensureDir: (dir) => { mkdirSync(dir, { recursive: true }); },
};

/** Loads and validates every `*.json` dataset in `dir`, sorted by file name. */
export function loadDatasets(dir: string, files: EvalFiles = nodeEvalFiles): EvalDataset[] {
  return files.list(dir).filter((name) => name.endsWith('.json')).sort().map((name) => {
    let raw: unknown;
    try {
      raw = JSON.parse(files.read(join(dir, name)));
    } catch (error) {
      throw new Error(`Dataset ${name} is not valid JSON: ${(error as Error).message}`);
    }
    const parsed = evalDatasetSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new Error(`Dataset ${name} is invalid at ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
    if (`${parsed.data.featureId}.json` !== name) throw new Error(`Dataset ${name} must be named ${parsed.data.featureId}.json`);
    return parsed.data;
  });
}

/** Keeps only the requested features; an unknown feature id is an error, not a silent no-op. */
export function selectDatasets(datasets: readonly EvalDataset[], featureIds: readonly string[]): EvalDataset[] {
  if (!featureIds.length) return [...datasets];
  const known = new Set(datasets.map((dataset) => dataset.featureId));
  const unknown = featureIds.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`Unknown eval feature(s): ${unknown.join(', ')}`);
  return datasets.filter((dataset) => featureIds.includes(dataset.featureId));
}

/** Writes `<dir>/<timestamp>.{json,md}` and returns both paths. */
export function writeReport(report: EvalReport, dir: string, files: EvalFiles = nodeEvalFiles): { json: string; markdown: string } {
  files.ensureDir(dir);
  const stamp = report.generatedAt.replace(/[:.]/g, '-');
  const json = join(dir, `${stamp}.json`);
  const markdown = join(dir, `${stamp}.md`);
  files.write(json, renderJsonReport(report));
  files.write(markdown, renderMarkdownReport(report));
  return { json, markdown };
}
