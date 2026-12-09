import { describe, expect, it } from 'vitest';
import { capturedRightLines, codeNames, resolveEvidenceLocations, withDerivedLocations } from './finding-location.js';
import type { ReviewEvidence, ReviewFinding } from './review-board-contract.js';

const diff = [
  '@@ -10,3 +10,4 @@',
  ' public void Replace()',
  '-  var old = 1;',
  '+  var batch = CreateBatchRequest(items);',
  '+  Trace("[{0}]", index, batchResponse.StatusCode);',
  ' }',
  '\\ No newline at end of file',
  '@@ -40 +41 @@',
  '+  WaitForDocumentCount(source);',
  'diff --git a/next b/next',
  '+ignored after the hunk ended',
].join('\n');
const paths = new Map([['src/Actions.cs', diff], ['src/Other.cs', '@@ -1 +1 @@\n+other']]);

const finding = (evidence: ReviewEvidence[], detail = ''): ReviewFinding => ({
  id: 'security/ai-1', perspectiveId: 'security', title: 'Trace drops the status', detail,
  severity: 'high', status: 'warning', evidence,
});
const entry = (source: string, reason = 'Reason', location?: ReviewEvidence['location']): ReviewEvidence => ({
  source, reason, confidence: 1, direct: false, ...(location ? { location } : {}),
});
const resolve = (f: ReviewFinding) => { resolveEvidenceLocations(f, paths); return f.evidence.map((e) => e.location); };

describe('capturedRightLines', () => {
  it('numbers captured new-side rows and stops at a hunk boundary', () => {
    expect(capturedRightLines(diff)).toEqual([
      { line: 10, text: 'public void Replace()', added: false },
      { line: 11, text: '  var batch = CreateBatchRequest(items);', added: true },
      { line: 12, text: '  Trace("[{0}]", index, batchResponse.StatusCode);', added: true },
      { line: 13, text: '}', added: false },
      { line: 41, text: '  WaitForDocumentCount(source);', added: true },
    ]);
    // A row that is not part of a hunk ends it even if the header promised more.
    expect(capturedRightLines('@@ -1,3 +1,3 @@\n+a\nBinary files differ\n+b')).toEqual([{ line: 1, text: 'a', added: true }]);
  });
});

describe('codeNames', () => {
  it('collects quoted code parts and compound identifiers, not plain words', () => {
    expect(codeNames('Use `batch.StatusCode` in ReplaceDocuments; see the Trace call and `id`.'))
      .toEqual(['batch', 'StatusCode', 'ReplaceDocuments']);
  });
});

describe('resolveEvidenceLocations', () => {
  it('uses a line the evidence states when it is a captured row', () => {
    expect(resolve(finding([entry('src/Actions.cs:12 — Replace')]))).toEqual([
      { path: 'src/Actions.cs', line: 12, side: 'RIGHT', derived: true },
    ]);
    expect(resolve(finding([entry('src/Actions.cs — Replace', 'Line 41 waits on counts only')]))[0]?.line).toBe(41);
    expect(resolve(finding([entry('src/Actions.cs', 'See L13')]))[0]?.line).toBe(13);
  });

  it('matches the changed row naming the cited code when no captured line is stated', () => {
    expect(resolve(finding([entry('src/Actions.cs:999 — batchResponse.StatusCode', 'Passes the batch status')]))[0])
      .toEqual({ path: 'src/Actions.cs', line: 12, side: 'RIGHT', derived: true });
    expect(resolve(finding([entry('src/Actions.cs — count check')], 'Only `WaitForDocumentCount` is checked.'))[0]?.line)
      .toBe(41);
  });

  it('weighs the entry’s own names above the finding’s and prefers added, then earlier rows', () => {
    expect(resolve(finding([entry('src/Actions.cs — CreateBatchRequest')], 'Also `WaitForDocumentCount` and `StatusCode`.'))[0]?.line)
      .toBe(11);
    const tie = new Map([['a.ts', '@@ -1,2 +1,3 @@\n useCount()\n+useCount(b)\n+useCount(a)']]);
    const f = finding([entry('a.ts — useCount')]);
    resolveEvidenceLocations(f, tie);
    expect(f.evidence[0]?.location?.line).toBe(2);
  });

  it('keeps reported locations and leaves unmatched or uncaptured evidence alone', () => {
    const reported = { path: 'src/Actions.cs', line: 10, side: 'RIGHT' as const };
    expect(resolve(finding([entry('src/Actions.cs', 'x', reported)]))).toEqual([reported]);
    expect(resolve(finding([entry('the batch trace', 'Line 12', { path: 'src/Actions.cs', line: 0, side: 'LEFT' })]))[0])
      .toEqual({ path: 'src/Actions.cs', line: 0, side: 'LEFT' });
    expect(resolve(finding([entry('src/Actions.cs — naming')]))).toEqual([undefined]);
    expect(resolve(finding([entry('docs/readme.md — CreateBatchRequest')]))).toEqual([undefined]);
  });

  it('does not treat a file’s own name as the code it points at', () => {
    const named = new Map([['src/CacheService.cs', '@@ -1,2 +1,3 @@\n class CacheService\n+  var key = BuildKey(input);\n+  CacheService.Register();']]);
    const f = finding([entry('src/CacheService.cs — BuildKey')], 'CacheService.cs: `BuildKey` is unbounded in CacheService.');
    resolveEvidenceLocations(f, named);
    expect(f.evidence[0]?.location?.line).toBe(2);
  });

  it('prefers the longest captured path a source names', () => {
    const nested = new Map([['Actions.cs', '@@ -1 +1 @@\n+CreateBatchRequest()'], ['src/Actions.cs', diff]]);
    const f = finding([entry('src/Actions.cs — CreateBatchRequest')]);
    resolveEvidenceLocations(f, nested);
    expect(f.evidence[0]?.location).toMatchObject({ path: 'src/Actions.cs', line: 11 });
  });
});

describe('withDerivedLocations', () => {
  it('resolves saved AI findings on a copy using changed nodes only', () => {
    const ai = finding([entry('src/Actions.cs — CreateBatchRequest')]);
    const rule = { ...finding([entry('src/Actions.cs — CreateBatchRequest')]), id: 'security/rule-1' };
    const saved = { security: { perspective: { findings: [ai, rule] } } };
    const view = withDerivedLocations(saved, [
      { kind: 'changed', path: 'src/Actions.cs', diff },
      { kind: 'boundary', path: 'src/Other.cs', diff: '@@ -1 +1 @@\n+CreateBatchRequest' },
      { kind: 'changed', path: 'src/Empty.cs', diff: null },
    ]);
    expect(view.security!.perspective.findings[0]!.evidence[0]!.location).toEqual({ path: 'src/Actions.cs', line: 11, side: 'RIGHT', derived: true });
    expect(view.security!.perspective.findings[1]!.evidence[0]!.location).toBeUndefined();
    expect(ai.evidence[0]!.location).toBeUndefined();
  });
});