import { describe, expect, it } from 'vitest';
import { commentAnchorsFor, commentIdentifiers, findingCommentAnchors, suggestedCommentAnchors } from './finding-comment.js';
import type { ReviewEvidence, ReviewFinding } from './types.js';

const diff = '@@ -9,2 +10,2 @@\n context\n-old\n+new';
const files = [{ path: 'src/a.ts', diff }];
const evidence = (location?: ReviewEvidence['location']): ReviewEvidence => ({
  source: 'src/a.ts', reason: 'Reported here', confidence: 1, direct: false, location,
});
const finding = (entries: ReviewEvidence[], detail = ''): ReviewFinding => ({
  id: 'f', perspectiveId: 'security', title: 'Concern', detail,
  severity: 'high', status: 'warning', evidence: entries,
});

describe('findingCommentAnchors', () => {
  it('uses the precise structured right-side path and line with its preview', () => {
    expect(findingCommentAnchors(finding([evidence({ path: 'src\\a.ts', line: 11, side: 'RIGHT' })]), files))
      .toEqual([{ path: 'src/a.ts', line: 11, text: 'new', legacy: false }]);
  });

  it('marks board-matched lines as suggestions rather than reported lines', () => {
    expect(findingCommentAnchors(finding([evidence({ path: 'src/a.ts', line: 11, side: 'RIGHT', derived: true })]), files))
      .toEqual([{ path: 'src/a.ts', line: 11, text: 'new', legacy: false, suggested: true }]);
  });

  it('does not remap left lines or fall back to prose when structured evidence exists', () => {
    expect(findingCommentAnchors(finding([evidence({ path: 'src/a.ts', line: 10, side: 'LEFT' })], 'a.ts:11'), files))
      .toEqual([]);
  });

  it.each([0, -1, 1.2, Infinity, 999])('rejects invalid or uncaptured line %s', (line) => {
    expect(findingCommentAnchors(finding([evidence({ path: 'src/a.ts', line, side: 'RIGHT' })]), files))
      .toEqual([]);
  });

  it('requires exact paths for structured locations and a captured diff', () => {
    for (const path of ['a.ts', 'src/b.ts']) {
      expect(findingCommentAnchors(finding([evidence({ path, line: 10, side: 'RIGHT' })]), files)).toEqual([]);
    }
    expect(findingCommentAnchors(finding([evidence({ path: 'src/a.ts', line: 10, side: 'RIGHT' })]),
      [{ path: 'src/a.ts', diff: null }])).toEqual([]);
  });

  it('handles distinct captured fragments for one path without duplicates', () => {
    const e = evidence({ path: 'src/a.ts', line: 10, side: 'RIGHT' });
    expect(findingCommentAnchors(finding([e, e]), [
      { path: 'src/a.ts', diff: '@@ -1 +1 @@\n+other' }, ...files,
    ])).toEqual([{ path: 'src/a.ts', line: 10, text: 'context', legacy: false }]);
  });

  it('extracts only explicit legacy file:line references and keeps multiple choices', () => {
    expect(findingCommentAnchors(finding([{
      ...evidence(), source: '`src/a.ts:10`', reason: 'See a.ts:11.',
    }], 'Do not guess 17 or line 99. `a.ts:10`'), files))
      .toEqual([
        { path: 'src/a.ts', line: 10, text: 'context', legacy: true },
        { path: 'src/a.ts', line: 11, text: 'new', legacy: true },
      ]);
  });

  it('rejects ambiguous basenames, partial paths, line/column references and missing coordinates', () => {
    expect(findingCommentAnchors(finding([evidence()], 'a.ts:10'), [
      ...files, { path: 'other/a.ts', diff: null },
    ])).toEqual([]);
    expect(findingCommentAnchors(finding([evidence()], 'other/src/a.ts:10 or src/a.ts:10:2'), files)).toEqual([]);
    expect(findingCommentAnchors(finding([evidence()], 'Line 10 is wrong'), files)).toEqual([]);
    expect(findingCommentAnchors(finding([]), files)).toEqual([]);
  });
});

describe('suggestedCommentAnchors', () => {
  const big = '@@ -1,3 +1,5 @@\n import x\n+const total = computeTotal(items);\n-old()\n+log(total)\n+cacheKey_value = 1\n ctx';
  const bigFiles = [{ path: 'src/calc.ts', diff: big }, { path: 'src/other.ts', diff: big }];
  const at = (source: string, detail: string, location?: ReviewEvidence['location']) =>
    finding([{ source, reason: '', confidence: 1, direct: false, location }], detail);

  it('ranks changed lines of the named file by the identifiers the comment mentions', () => {
    const anchors = suggestedCommentAnchors(at('src/calc.ts', 'Guard `computeTotal` before using `total`.'), bigFiles);
    expect(anchors[0]).toEqual({ path: 'src/calc.ts', line: 2, text: 'const total = computeTotal(items);',
      legacy: false, suggested: true, matched: ['computeTotal', 'total'] });
    expect(anchors.map((a) => a.line)).toEqual([2, 3]);
    expect(anchors.every((a) => a.path === 'src/calc.ts')).toBe(true);
  });

  it('falls back to added lines when no identifier matches, and accepts a basename or structured path', () => {
    expect(suggestedCommentAnchors(at('calc.ts', 'Unclear naming.'), bigFiles).map((a) => [a.line, a.matched]))
      .toEqual([[2, undefined], [3, undefined], [4, undefined]]);
    expect(suggestedCommentAnchors(at('see notes', 'x', { path: 'src\\other.ts', line: 99, side: 'LEFT' }), bigFiles)
      .map((a) => a.path)).toEqual(['src/other.ts', 'src/other.ts', 'src/other.ts']);
  });

  it('breaks ties by preferring added lines, then line order', () => {
    const tie = [{ path: 'src/t.ts', diff: '@@ -1,1 +1,3 @@\n useTotal()\n+useTotal(b)\n+useTotal(a)' }];
    expect(suggestedCommentAnchors(at('src/t.ts', 'Call `useTotal` once.'), tie).map((a) => a.line)).toEqual([2, 3, 1]);
  });

  it('suggests nothing without a captured file', () => {
    expect(suggestedCommentAnchors(at('general concern', 'x'), bigFiles)).toEqual([]);
    expect(suggestedCommentAnchors(at('src/calc.ts', 'x'), [{ path: 'src/calc.ts', diff: null }])).toEqual([]);
  });

  it('prefers reported lines over suggestions', () => {
    expect(commentAnchorsFor(finding([evidence({ path: 'src/a.ts', line: 11, side: 'RIGHT' })]), files))
      .toEqual([{ path: 'src/a.ts', line: 11, text: 'new', legacy: false }]);
    expect(commentAnchorsFor(finding([evidence()]), files)[0]).toMatchObject({ line: 11, suggested: true });
  });

  it('extracts code-like identifiers but not prose words or file names', () => {
    expect(commentIdentifiers(at('x', 'The `foo.bar()` and maxRetries, MAX_LIMIT; See Readme in `a.ts`.')))
      .toEqual(['foo', 'bar', 'maxRetries', 'MAX_LIMIT']);
  });
});