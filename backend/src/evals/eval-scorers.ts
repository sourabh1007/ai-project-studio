import { isDeepStrictEqual } from 'node:util';
import { evaluateReviewQualityFixture, type ReviewQualityCapture } from '../review-board/review-quality-evaluation.js';
import type { PerspectiveAnalysis } from '../review-board/review-board-contract.js';
import type { CheckOutcome, EvalAiReply, EvalCheck, JsonSchemaNode } from './eval-contract.js';

/** Everything a deterministic scorer may look at for one case. */
export interface ScoreContext {
  /** The production parser's structured result (null when it threw). */
  value: unknown;
  /** The model text that was fed to the parser (last AI turn). */
  raw: string;
  /** Every rendered prompt, joined. */
  prompt: string;
  error: string | null;
  reply: Omit<EvalAiReply, 'text'> | null;
}

export type DeterministicCheck = Exclude<EvalCheck, { type: 'judge' }>;

const outcome = (check: { type: EvalCheck['type'] }, passed: boolean, score: number, detail: string): CheckOutcome =>
  ({ type: check.type, passed, skipped: false, score: Math.max(0, Math.min(1, score)), detail });

export const skippedOutcome = (type: EvalCheck['type'], detail: string): CheckOutcome =>
  ({ type, passed: true, skipped: true, score: 0, detail });

/** Resolves a dot path (`a.0.b`, `items.*.id`) into a value; `*` maps over arrays. */
export function resolvePath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current: unknown = value;
  let spread = false;
  for (const segment of path.split('.')) {
    const step = (item: unknown): unknown => {
      if (Array.isArray(item)) return /^\d+$/.test(segment) ? item[Number(segment)] : undefined;
      return item !== null && typeof item === 'object' ? (item as Record<string, unknown>)[segment] : undefined;
    };
    if (segment === '*') {
      current = spread ? (current as unknown[]).flatMap((item) => (Array.isArray(item) ? item : []))
        : Array.isArray(current) ? current : [];
      spread = true;
    } else {
      current = spread ? (current as unknown[]).map(step) : step(current);
    }
  }
  return current;
}

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined ? '' : JSON.stringify(value);
}

function targetValue(check: { target?: 'value' | 'raw' | 'prompt'; path?: string }, ctx: ScoreContext): unknown {
  if (check.target === 'raw') return ctx.raw;
  if (check.target === 'prompt') return ctx.prompt;
  return resolvePath(ctx.value, check.path);
}

/** Parses model text as JSON, tolerating one surrounding Markdown fence. */
export function parseJsonText(text: string): { ok: true; value: unknown } | { ok: false } {
  const body = text.trim().replace(/^```[\w-]*\s*\n?([\s\S]*?)\n?```$/, '$1').trim();
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false };
  }
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

/** Validates a value against the supported JSON-Schema subset; returns error paths. */
export function validateJsonSchema(value: unknown, schema: JsonSchemaNode, at = '$'): string[] {
  const errors: string[] = [];
  const actual = jsonTypeOf(value);
  if (schema.type) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matches = allowed.some((type) => type === actual || (type === 'number' && actual === 'integer'));
    if (!matches) return [`${at}: expected ${allowed.join('|')}, got ${actual}`];
  }
  if (schema.enum && !schema.enum.some((option) => isDeepStrictEqual(option, value))) {
    errors.push(`${at}: not one of ${JSON.stringify(schema.enum)}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, index) => errors.push(...validateJsonSchema(item, schema.items!, `${at}[${index}]`)));
  }
  if (actual === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in record)) errors.push(`${at}.${key}: required`);
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in record) errors.push(...validateJsonSchema(record[key], child, `${at}.${key}`));
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in (schema.properties ?? {}))) errors.push(`${at}.${key}: unexpected property`);
      }
    }
  }
  return errors;
}

const MERMAID_KEYWORDS = new Set(['flowchart', 'graph', 'subgraph', 'end', 'classDef', 'class', 'style', 'click', 'linkStyle', 'direction']);

/** Counts distinct flowchart node ids in a Mermaid block, or null when there is no valid flowchart block. */
export function mermaidFlowchartNodes(text: string): number | null {
  const block = /```mermaid[ \t]*\r?\n([\s\S]*?)```/i.exec(text);
  if (!block) return null;
  const lines = block[1].split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('%%'));
  if (!lines.length || !/^(flowchart|graph)\s+(TB|TD|BT|RL|LR)\b/.test(lines[0])) return null;
  const nodes = new Set<string>();
  for (const line of lines.slice(1)) {
    const parts = line.replace(/\|[^|]*\|/g, ' ').split(/\s*(?:<-->|-\.->|={2,}>|-{2,}>|-{3,}|--\s[^>]*?-->)\s*/);
    for (const part of parts.flatMap((segment) => segment.split(/\s*&\s*/))) {
      const id = /^([A-Za-z_][\w-]*)/.exec(part);
      if (id && !MERMAID_KEYWORDS.has(id[1])) nodes.add(id[1]);
    }
  }
  return nodes.size;
}

function headingIndex(headings: string[], section: string): number {
  const wanted = section.toLowerCase();
  return headings.findIndex((heading) => heading.startsWith(wanted));
}

function idsOf(value: unknown, field: string | undefined): string[] {
  const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return items.map((item) => (field && item !== null && typeof item === 'object'
    ? (item as Record<string, unknown>)[field] : item)).filter((id): id is string => typeof id === 'string');
}

function reviewAnalysis(value: unknown): PerspectiveAnalysis | null {
  const analysis = value as Partial<PerspectiveAnalysis> | null;
  return analysis && typeof analysis === 'object' && typeof analysis.perspectiveId === 'string'
    && Array.isArray(analysis.perspective?.findings) ? analysis as PerspectiveAnalysis : null;
}

/** Normalises `path — Symbol` evidence sources to the captured path the review metrics key on. */
function withPathSources(analysis: PerspectiveAnalysis): PerspectiveAnalysis {
  const findings = analysis.perspective.findings.map((finding) => ({ ...finding,
    evidence: finding.evidence.map((entry) => ({ ...entry, source: entry.source.split(/\s+[—–-]\s+/)[0]!.trim() })) }));
  return { ...analysis, perspective: { ...analysis.perspective, findings } };
}

/** Scores one deterministic check; judge checks are scored by the runner. */
export function scoreCheck(check: DeterministicCheck, ctx: ScoreContext): CheckOutcome {
  if (check.type === 'error') {
    if (!check.expected) {
      return ctx.error === null ? outcome(check, true, 1, 'no error raised')
        : outcome(check, false, 0, `unexpected error: ${ctx.error}`);
    }
    if (ctx.error === null) return outcome(check, false, 0, 'expected the production parser to reject the output');
    const matches = !check.includes || ctx.error.includes(check.includes);
    return outcome(check, matches, matches ? 1 : 0, matches ? `rejected: ${ctx.error}` : `error lacks "${check.includes}": ${ctx.error}`);
  }
  if (ctx.error !== null) return outcome(check, false, 0, `not scored: adapter raised ${ctx.error}`);
  switch (check.type) {
    case 'json-schema': {
      let value = targetValue(check, ctx);
      if (check.target === 'raw') {
        const parsed = parseJsonText(ctx.raw);
        if (!parsed.ok) return outcome(check, false, 0, 'raw output is not valid JSON');
        value = resolvePath(parsed.value, check.path);
      }
      const errors = validateJsonSchema(value, check.schema);
      return outcome(check, errors.length === 0, errors.length ? 0 : 1, errors.length ? errors.slice(0, 5).join('; ') : 'shape valid');
    }
    case 'phrases': {
      const fold = (text: string) => (check.caseSensitive ? text : text.toLowerCase());
      const text = fold(textOf(targetValue(check, ctx)));
      const missing = check.required.filter((phrase) => !text.includes(fold(phrase)));
      const present = check.forbidden.filter((phrase) => text.includes(fold(phrase)));
      const total = check.required.length + check.forbidden.length;
      const failures = missing.length + present.length;
      const detail = [missing.length ? `missing: ${missing.join(', ')}` : '', present.length ? `forbidden present: ${present.join(', ')}` : '']
        .filter(Boolean).join('; ') || 'phrases ok';
      return outcome(check, failures === 0, total ? (total - failures) / total : 1, detail);
    }
    case 'regex': {
      let regex: RegExp;
      try {
        regex = new RegExp(check.pattern, check.flags);
      } catch {
        return outcome(check, false, 0, `invalid pattern ${check.pattern}`);
      }
      const matched = regex.test(textOf(targetValue(check, ctx)));
      const passed = matched === (check.expect === 'match');
      return outcome(check, passed, passed ? 1 : 0, `${matched ? 'matched' : 'did not match'} /${check.pattern}/`);
    }
    case 'length': {
      const length = textOf(targetValue(check, ctx)).length;
      const passed = (check.min === undefined || length >= check.min) && (check.max === undefined || length <= check.max);
      return outcome(check, passed, passed ? 1 : 0, `${length} chars (min ${check.min ?? '-'}, max ${check.max ?? '-'})`);
    }
    case 'known-ids': {
      const value = targetValue(check, ctx);
      const ids = check.extract
        ? [...textOf(value).matchAll(new RegExp(check.extract, 'g'))].map((match) => match[1]).filter((id): id is string => !!id)
        : idsOf(value, check.field);
      const allowed = new Set(check.allowed);
      const invented = ids.filter((id) => !allowed.has(id));
      const enough = ids.length >= check.minCount;
      const passed = invented.length === 0 && enough;
      const score = !enough ? 0 : ids.length ? (ids.length - invented.length) / ids.length : 1;
      return outcome(check, passed, score, invented.length ? `invented ids: ${[...new Set(invented)].join(', ')}`
        : enough ? `${ids.length} known ids` : `only ${ids.length} ids (min ${check.minCount})`);
    }
    case 'mermaid': {
      const nodes = mermaidFlowchartNodes(textOf(targetValue(check, ctx)));
      if (nodes === null) return outcome(check, false, 0, 'no ```mermaid flowchart block');
      const passed = nodes >= check.minNodes && (check.maxNodes === undefined || nodes <= check.maxNodes);
      return outcome(check, passed, passed ? 1 : 0.5, `${nodes} nodes (min ${check.minNodes}, max ${check.maxNodes ?? '-'})`);
    }
    case 'markdown-sections': {
      const headings = textOf(targetValue(check, ctx)).split(/\r?\n/)
        .map((line) => /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim())?.[1])
        .filter((heading): heading is string => !!heading)
        .map((heading) => heading.replace(/[*_`]/g, '').toLowerCase());
      const positions = check.sections.map((section) => headingIndex(headings, section));
      const missing = check.sections.filter((_, index) => positions[index] === -1);
      const inOrder = !check.ordered || positions.every((position, index) => index === 0 || position > positions[index - 1]!);
      const found = check.sections.length - missing.length;
      const passed = missing.length === 0 && inOrder;
      return outcome(check, passed, found / check.sections.length * (inOrder ? 1 : 0.5),
        missing.length ? `missing sections: ${missing.join(', ')}` : inOrder ? 'sections present' : 'sections out of order');
    }
    case 'labelled-items': {
      const value = targetValue(check, ctx);
      const items = (Array.isArray(value) ? value : []).map((item) =>
        textOf(check.field && item !== null && typeof item === 'object' ? (item as Record<string, unknown>)[check.field] : item).toLowerCase());
      const hits = new Set<string>();
      let matched = 0;
      for (const item of items) {
        const labels = check.labels.filter((label) => label.keywords.some((keyword) => item.includes(keyword.toLowerCase())));
        if (labels.length) matched++;
        labels.forEach((label) => hits.add(label.id));
      }
      const precision = items.length ? matched / items.length : 1;
      const recall = hits.size / check.labels.length;
      const passed = precision >= check.minPrecision && recall >= check.minRecall;
      const missed = check.labels.filter((label) => !hits.has(label.id)).map((label) => label.id);
      return outcome(check, passed, (precision + recall) / 2,
        `precision ${precision.toFixed(2)}, recall ${recall.toFixed(2)}${missed.length ? `; missed ${missed.join(', ')}` : ''}`);
    }
    case 'review-quality': {
      const analysis = reviewAnalysis(resolvePath(ctx.value, check.path));
      if (!analysis) return outcome(check, false, 0, 'value is not a perspective analysis');
      const capture: ReviewQualityCapture = {
        analyses: { [analysis.perspectiveId]: withPathSources(analysis) }, labels: check.labels, duplicatePairs: [],
      };
      const metrics = evaluateReviewQualityFixture({
        id: 'eval-case', description: 'Eval harness capture', capturedFiles: check.capturedFiles, requirements: [],
        skillIds: check.skillIds, issues: check.issues, baseline: capture, enriched: capture,
      }).enriched;
      const validity = metrics.evidenceValidity ?? 1;
      const recall = metrics.seededBlockerRecall ?? 1;
      const precise = metrics.falsePositives <= check.maxFalsePositives;
      const passed = validity >= check.minEvidenceValidity && recall >= check.minBlockerRecall && precise;
      return outcome(check, passed, (validity + recall + (precise ? 1 : 0)) / 3,
        `evidence validity ${validity.toFixed(2)}, blocker recall ${recall.toFixed(2)}, false positives ${metrics.falsePositives}` +
        (metrics.missedBlockers.length ? `; missed ${metrics.missedBlockers.join(', ')}` : ''));
    }
    case 'equals': {
      const actual = targetValue(check, ctx);
      const passed = isDeepStrictEqual(actual, check.value);
      return outcome(check, passed, passed ? 1 : 0, passed ? 'equal' : `expected ${JSON.stringify(check.value)}, got ${textOf(actual).slice(0, 200)}`);
    }
    case 'budget': {
      const limits: Array<[string, number | undefined, number | undefined]> = [
        ['latencyMs', check.maxLatencyMs, ctx.reply?.latencyMs],
        ['inputTokens', check.maxInputTokens, ctx.reply?.inputTokens],
        ['outputTokens', check.maxOutputTokens, ctx.reply?.outputTokens],
        ['promptChars', check.maxPromptChars, ctx.prompt.length],
      ];
      const measured = limits.filter(([, limit, actual]) => limit !== undefined && actual !== undefined);
      if (!measured.length) return skippedOutcome(check.type, 'no budget measurement available');
      const over = measured.filter(([, limit, actual]) => actual! > limit!);
      return outcome(check, over.length === 0, (measured.length - over.length) / measured.length,
        measured.map(([name, limit, actual]) => `${name} ${actual}/${limit}`).join(', '));
    }
  }
}
