import { describe, expect, it } from 'vitest';
import { evalCheckSchema } from './eval-contract.js';
import {
  mermaidFlowchartNodes,
  parseJsonText,
  resolvePath,
  scoreCheck,
  textOf,
  validateJsonSchema,
  type DeterministicCheck,
  type ScoreContext,
} from './eval-scorers.js';

const ctx = (value: unknown, extra: Partial<ScoreContext> = {}): ScoreContext =>
  ({ value, raw: typeof value === 'string' ? value : JSON.stringify(value), prompt: 'PROMPT', error: null, reply: null, ...extra });
const check = (raw: Record<string, unknown>) => evalCheckSchema.parse(raw) as DeterministicCheck;
const score = (raw: Record<string, unknown>, context: ScoreContext) => scoreCheck(check(raw), context);

describe('resolvePath / textOf / parseJsonText', () => {
  it('walks objects, indices and wildcards', () => {
    const value = { a: [{ b: [1, 2] }, { b: [3] }], s: 'x' };
    expect(resolvePath(value, undefined)).toBe(value);
    expect(resolvePath(value, 'a.1.b.0')).toBe(3);
    expect(resolvePath(value, 'a.*.b')).toEqual([[1, 2], [3]]);
    expect(resolvePath(value, 'a.*.b.*')).toEqual([1, 2, 3]);
    expect(resolvePath(value, 'a.*.b.*.*')).toEqual([]);
    expect(resolvePath(value, 's.*')).toEqual([]);
    expect(resolvePath(value, 'a.x')).toBeUndefined();
    expect(resolvePath(null, 'a')).toBeUndefined();
  });

  it('stringifies non-strings and parses fenced JSON', () => {
    expect(textOf('a')).toBe('a');
    expect(textOf(undefined)).toBe('');
    expect(textOf([1])).toBe('[1]');
    expect(parseJsonText('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonText('nope')).toEqual({ ok: false });
  });
});

describe('validateJsonSchema', () => {
  it('reports type, enum, string, number, array and object violations', () => {
    expect(validateJsonSchema('x', { type: 'number' })).toEqual(['$: expected number, got string']);
    expect(validateJsonSchema(2, { type: ['number', 'null'] })).toEqual([]);
    expect(validateJsonSchema('b', { enum: ['a'] })).toHaveLength(1);
    expect(validateJsonSchema('ab', { minLength: 3, maxLength: 1, pattern: '^z' })).toHaveLength(3);
    expect(validateJsonSchema(5, { minimum: 6, maximum: 4 })).toHaveLength(2);
    expect(validateJsonSchema([1, 'x'], { minItems: 3, maxItems: 1, items: { type: 'integer' } })).toHaveLength(3);
    expect(validateJsonSchema({ a: 1, extra: true }, { type: 'object', required: ['a', 'b'], properties: { a: { type: 'string' } },
      additionalProperties: false })).toEqual(['$.b: required', '$.a: expected string, got integer', '$.extra: unexpected property']);
    expect(validateJsonSchema({}, { additionalProperties: false })).toEqual([]);
    expect(validateJsonSchema({ x: 1 }, { additionalProperties: false })).toEqual(['$.x: unexpected property']);
    expect(validateJsonSchema(null, { type: 'null' })).toEqual([]);
  });
});

describe('mermaidFlowchartNodes', () => {
  it('counts distinct node ids and rejects missing or non-flowchart blocks', () => {
    const block = '```mermaid\nflowchart LR\n  %% comment\n  A[Start] --> B{Ok?}\n  B -->|yes| C\n  B -- no --> D & E\n  subgraph S\n  end\n```';
    expect(mermaidFlowchartNodes(block)).toBe(5);
    expect(mermaidFlowchartNodes('no block')).toBeNull();
    expect(mermaidFlowchartNodes('```mermaid\nsequenceDiagram\n```')).toBeNull();
    expect(mermaidFlowchartNodes('```mermaid\n```')).toBeNull();
  });
});

describe('scoreCheck', () => {
  it('scores error expectations', () => {
    const failed = ctx(null, { error: 'boom: unreadable' });
    expect(score({ type: 'error' }, failed).passed).toBe(true);
    expect(score({ type: 'error', includes: 'unreadable' }, failed).passed).toBe(true);
    expect(score({ type: 'error', includes: 'other' }, failed).passed).toBe(false);
    expect(score({ type: 'error' }, ctx('ok')).passed).toBe(false);
    expect(score({ type: 'error', expected: false }, ctx('ok')).passed).toBe(true);
    expect(score({ type: 'error', expected: false }, failed).passed).toBe(false);
    expect(score({ type: 'length', max: 3 }, failed)).toMatchObject({ passed: false, detail: 'not scored: adapter raised boom: unreadable' });
  });

  it('validates JSON shape of values and raw output', () => {
    expect(score({ type: 'json-schema', schema: { type: 'object' } }, ctx({})).passed).toBe(true);
    expect(score({ type: 'json-schema', target: 'raw', path: 'a', schema: { type: 'number' } }, ctx({ a: 1 })).passed).toBe(true);
    expect(score({ type: 'json-schema', target: 'raw', schema: {} }, ctx('not json')).detail).toBe('raw output is not valid JSON');
    expect(score({ type: 'json-schema', schema: { type: 'string' } }, ctx(1)).passed).toBe(false);
  });

  it('checks required and forbidden phrases', () => {
    expect(score({ type: 'phrases', required: ['Hello'], forbidden: ['bye'] }, ctx('hello world'))).toMatchObject({ passed: true, score: 1 });
    expect(score({ type: 'phrases', required: ['Hello', 'x'], forbidden: ['world'], caseSensitive: true }, ctx('hello world')))
      .toMatchObject({ passed: false, score: 0, detail: 'missing: Hello, x; forbidden present: world' });
    expect(score({ type: 'phrases' }, ctx('a')).score).toBe(1);
  });

  it('matches regexes, including invalid patterns and the prompt target', () => {
    expect(score({ type: 'regex', target: 'prompt', pattern: 'PROMPT' }, ctx('x')).passed).toBe(true);
    expect(score({ type: 'regex', pattern: 'x', expect: 'no-match' }, ctx('x')).passed).toBe(false);
    expect(score({ type: 'regex', pattern: '(' }, ctx('x')).detail).toBe('invalid pattern (');
  });

  it('bounds length', () => {
    expect(score({ type: 'length', min: 1, max: 2 }, ctx('ab')).passed).toBe(true);
    expect(score({ type: 'length', min: 3 }, ctx('ab')).detail).toBe('2 chars (min 3, max -)');
  });

  it('rejects invented ids from values, objects and raw text', () => {
    const allowed = ['a', 'b'];
    expect(score({ type: 'known-ids', allowed, minCount: 1 }, ctx(['a', 'b'])).passed).toBe(true);
    expect(score({ type: 'known-ids', allowed, field: 'id' }, ctx([{ id: 'a' }, { id: 'z' }, { id: 3 }]))).toMatchObject({ passed: false, score: 0.5, detail: 'invented ids: z' });
    expect(score({ type: 'known-ids', allowed, target: 'raw', extract: 'id=(\\w+)|(?:none)' }, ctx('id=a none'))).toMatchObject({ passed: true });
    expect(score({ type: 'known-ids', allowed, minCount: 2 }, ctx('a'))).toMatchObject({ passed: false, score: 0, detail: 'only 1 ids (min 2)' });
    expect(score({ type: 'known-ids', allowed }, ctx(null))).toMatchObject({ passed: true, score: 1 });
    expect(score({ type: 'known-ids', allowed }, ctx(undefined)).passed).toBe(true);
  });

  it('checks mermaid blocks and node bounds', () => {
    const plan = '```mermaid\ngraph TD\nA-->B\nB-->C\n```';
    expect(score({ type: 'mermaid', minNodes: 3, maxNodes: 3 }, ctx(plan)).passed).toBe(true);
    expect(score({ type: 'mermaid' }, ctx(plan)).detail).toBe('3 nodes (min 2, max -)');
    expect(score({ type: 'mermaid', maxNodes: 2 }, ctx(plan))).toMatchObject({ passed: false, score: 0.5 });
    expect(score({ type: 'mermaid' }, ctx('none'))).toMatchObject({ passed: false, score: 0 });
  });

  it('checks markdown sections and their order', () => {
    const md = '# **Goal** #\ntext\n## Steps\n## Acceptance criteria';
    expect(score({ type: 'markdown-sections', sections: ['Goal', 'Steps'], ordered: true }, ctx(md)).passed).toBe(true);
    expect(score({ type: 'markdown-sections', sections: ['Steps', 'Goal'], ordered: true }, ctx(md)))
      .toMatchObject({ passed: false, score: 0.5, detail: 'sections out of order' });
    expect(score({ type: 'markdown-sections', sections: ['Goal', 'Risks'] }, ctx(md)).detail).toBe('missing sections: Risks');
  });

  it('computes labelled precision and recall', () => {
    const labels = [{ id: 'filter', keywords: ['filter'] }, { id: 'escape', keywords: ['quote'] }];
    expect(score({ type: 'labelled-items', labels, field: 'title' }, ctx([{ title: 'Filter rows' }, { title: 'Quote commas' }])).passed).toBe(true);
    expect(score({ type: 'labelled-items', labels }, ctx(['filter', 'noise'])))
      .toMatchObject({ passed: false, score: 0.5, detail: 'precision 0.50, recall 0.50; missed escape' });
    expect(score({ type: 'labelled-items', labels, field: 'title' }, ctx('not a list'))).toMatchObject({ score: 0.5 });
    expect(score({ type: 'labelled-items', labels, field: 'x', minRecall: 0.5 }, ctx(['quote']))).toMatchObject({ passed: true });
  });

  it('scores review quality through the review-board metrics', () => {
    const finding = (source: string, line: number) => ({ id: 'security/ai-0', perspectiveId: 'security', title: 't', detail: 'd',
      severity: 'high', status: 'blocked', evidence: [{ source, reason: 'r', confidence: 0.9, location: { path: 'src/a.ts', line, side: 'RIGHT' } }] });
    const analysis = (findings: unknown[]) => ({ analysis: { perspectiveId: 'security', perspective: { id: 'security', name: 's', why: 'w',
      source: 'core', status: 'blocked', risk: 'unknown', findings }, skipped: false, skipReason: null, summary: 's', rationale: [], checks: [] } });
    const spec = { type: 'review-quality', path: 'analysis', capturedFiles: [{ path: 'src/a.ts', lines: [3] }],
      issues: [{ id: 'bug', blocker: true, source: 'src/a.ts' }], labels: { 'security/ai-0': 'bug' } };
    expect(score(spec, ctx(analysis([finding('src/a.ts — fn', 3)])))).toMatchObject({ passed: true, score: 1 });
    const missed = score(spec, ctx(analysis([finding('src/a.ts', 9)])));
    expect(missed.passed).toBe(false);
    expect(missed.detail).toContain('missed bug');
    expect(score({ ...spec, issues: [] }, ctx(analysis([])))).toMatchObject({ passed: true });
    expect(score(spec, ctx({ analysis: { perspectiveId: 'x' } })).detail).toBe('value is not a perspective analysis');
    expect(score(spec, ctx({ analysis: null })).passed).toBe(false);
  });

  it('compares deep equality', () => {
    expect(score({ type: 'equals', path: 'a', value: [1] }, ctx({ a: [1] })).passed).toBe(true);
    expect(score({ type: 'equals', value: 2 }, ctx(1)).detail).toBe('expected 2, got 1');
  });

  it('applies latency, token and prompt budgets when measured', () => {
    const reply = { latencyMs: 100, inputTokens: 10, outputTokens: 5 };
    expect(score({ type: 'budget', maxLatencyMs: 200, maxInputTokens: 20, maxOutputTokens: 10, maxPromptChars: 100 }, ctx('x', { reply })).passed).toBe(true);
    expect(score({ type: 'budget', maxLatencyMs: 50, maxPromptChars: 100 }, ctx('x', { reply }))).toMatchObject({ passed: false, score: 0.5 });
    expect(score({ type: 'budget', maxLatencyMs: 50 }, ctx('x'))).toMatchObject({ skipped: true });
  });
});
