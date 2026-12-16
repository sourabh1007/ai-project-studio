import { describe, expect, it } from 'vitest';
import {
  changeGraphDiffFiles,
  reviewCommitUrl,
  evidencePath,
  findingLocation,
  openFindingCount,
  parseResolutions,
  resolutionOf,
  splitIntoBullets,
  withResolution,
  type FindingResolutionMap,
} from './review-format.js';

describe('reviewed commit links', () => {
  it('pins GitHub and enterprise repositories to the exact reviewed commit', () => {
    expect(reviewCommitUrl('https://github.com/org/repo/pull/42?tab=files#top', 'a1234567'))
      .toBe('https://github.com/org/repo/tree/a1234567');
    expect(reviewCommitUrl('https://git.example.test/org/repo/pull/42/', 'a1234567'))
      .toBe('https://git.example.test/org/repo/tree/a1234567');
  });
  it('opens Azure DevOps and legacy-host contents with an immutable GC version', () => {
    for (const host of ['dev.azure.com/org', 'org.visualstudio.com']) {
      expect(reviewCommitUrl(`https://${host}/Project/_git/Repo/pullrequest/2460439?path=old`, '01d83638'))
        .toBe(`https://${host}/Project/_git/Repo?_a=contents&version=GC01d83638`);
    }
  });
  it.each([
    ['not a URL', 'a1234567'], ['javascript:alert(1)', 'a1234567'],
    ['http://github.com/o/r/pull/1', 'a1234567'], ['https://u@github.com/o/r/pull/1', 'a1234567'],
    ['https://u:p@github.com/o/r/pull/1', 'a1234567'], ['https://github.com/o/r/pull/1', 'main'],
    ['https://:p@github.com/o/r/pull/1', 'a1234567'],
    ['https://github.com/o/r/issues/1', 'a1234567'],
  ])('does not guess or generate unsafe commit links for %s', (url, sha) => {
    expect(reviewCommitUrl(url, sha)).toBeNull();
  });
});

describe('splitIntoBullets', () => {
  it('returns an empty list for blank input', () => {
    expect(splitIntoBullets('')).toEqual([]);
    expect(splitIntoBullets('   ')).toEqual([]);
  });

  it('returns a single bullet for one sentence', () => {
    expect(splitIntoBullets('It works well.')).toEqual(['It works well.']);
  });

  it('splits multiple sentences into separate bullets', () => {
    expect(
      splitIntoBullets('The problem is scope. The solution moves settings.'),
    ).toEqual(['The problem is scope.', 'The solution moves settings.']);
  });

  it('splits on semicolons', () => {
    expect(splitIntoBullets('First clause; second clause.')).toEqual([
      'First clause',
      'second clause.',
    ]);
  });

  it('does not split on fallback arrows or lowercase continuations', () => {
    const text = 'It uses RID → account → base key fallback for lookups.';
    expect(splitIntoBullets(text)).toEqual([text]);
  });

  it('keeps a trailing sentence without terminal punctuation', () => {
    expect(splitIntoBullets('One thing. Another thing')).toEqual([
      'One thing.',
      'Another thing',
    ]);
  });

  it('returns the trailing semicolon token as its own bullet', () => {
    expect(splitIntoBullets('first; ;')).toEqual(['first', ';']);
  });
});

describe('findingLocation', () => {
  it('prefers an explicit location and keeps the symbol', () => {
    expect(findingLocation([{ source: 'src/a.ts — parse()', reason: 'r', location: { path: 'src/a.ts', line: 12 } }]))
      .toEqual({ path: 'src/a.ts', line: 12, symbol: 'parse()', matched: false });
    expect(findingLocation([{ source: 'src/a.ts — parse()', location: { path: 'src/a.ts', line: 12, derived: true } }]))
      .toMatchObject({ line: 12, matched: true });
  });

  it('reads the line from the source, the reason or the Where section', () => {
    expect(findingLocation([{ source: 'src/a.ts:42 — Load' }])).toEqual({ path: 'src/a.ts', line: 42, symbol: 'Load', matched: false });
    expect(findingLocation([{ source: 'Tests/T.cpp — CreateContext', reason: 'declared on line 88 but unused' }]))
      .toEqual({ path: 'Tests/T.cpp', line: 88, symbol: 'CreateContext', matched: false });
    expect(findingLocation([{ source: '`Tests/T.cpp`' }], 'T.cpp L17')).toEqual({ path: 'Tests/T.cpp', line: 17, symbol: null, matched: false });
    expect(findingLocation([{ source: 'prose only' }, { source: 'Tests/T.cpp — A — B' }]))
      .toEqual({ path: 'Tests/T.cpp', line: null, symbol: 'A — B', matched: false });
    expect(findingLocation([{ source: 'src/a.ts' }], 'line 0')).toEqual({ path: 'src/a.ts', line: null, symbol: null, matched: false });
  });

  it('returns null when no evidence names a file', () => {
    expect(findingLocation([{ source: 'the change graph' }])).toBeNull();
    expect(findingLocation([])).toBeNull();
  });
});

describe('evidencePath', () => {
  it('extracts the leading path before an em-dash separator', () => {
    expect(
      evidencePath('backend/src/config.ts — TryGetScopedValue'),
    ).toBe('backend/src/config.ts');
  });

  it('handles en-dash and hyphen separators', () => {
    expect(evidencePath('src/a.cs – SymbolA')).toBe('src/a.cs');
    expect(evidencePath('src/b.cs - SymbolB')).toBe('src/b.cs');
  });

  it('strips a trailing line/column locator and backticks', () => {
    expect(evidencePath('`src/x.ts:42:7` — foo')).toBe('src/x.ts');
  });

  it('accepts a bare filename with an extension and no separator', () => {
    expect(evidencePath('schema.sql')).toBe('schema.sql');
  });

  it('accepts a path with directory separators and no extension', () => {
    expect(evidencePath('src/services/Auth — the guard')).toBe(
      'src/services/Auth',
    );
  });

  it('returns null for a bare symbol with no path shape', () => {
    expect(evidencePath('TenantContainerBuilder — removed static')).toBeNull();
  });

  it('returns null for prose', () => {
    expect(evidencePath('the change overall')).toBeNull();
  });

  it('returns null when the leading token is empty', () => {
    expect(evidencePath(' — orphan')).toBeNull();
  });

  it('returns null when the path token contains spaces', () => {
    expect(evidencePath('my file.cs')).toBeNull();
  });
});

describe('changeGraphDiffFiles', () => {
  it('collects distinct diffs in node order and skips diffless nodes', () => {
    expect(
      changeGraphDiffFiles([
        { path: 'a.ts', diff: 'DIFF A' },
        { path: 'b.ts', diff: null },
        { path: 'a.ts', diff: 'DIFF A DUP' },
        { path: 'c.ts', diff: 'DIFF C' },
      ]),
    ).toEqual([
      { path: 'a.ts', diff: 'DIFF A' },
      { path: 'c.ts', diff: 'DIFF C' },
    ]);
  });

  it('returns an empty array when no node has a diff', () => {
    expect(
      changeGraphDiffFiles([
        { path: 'a.ts', diff: null },
        { path: 'b.ts', diff: null },
      ]),
    ).toEqual([]);
  });
});

describe('resolutionOf / openFindingCount', () => {
  it('reads a decision or null', () => {
    const map: FindingResolutionMap = { a: 'resolved' };
    expect(resolutionOf(map, 'a')).toBe('resolved');
    expect(resolutionOf(map, 'b')).toBeNull();
  });

  it('counts findings with no decision', () => {
    const map: FindingResolutionMap = { a: 'resolved', b: 'ignored' };
    expect(openFindingCount(map, ['a', 'b', 'c', 'd'])).toBe(2);
    expect(openFindingCount({}, [])).toBe(0);
  });
});

describe('withResolution', () => {
  it('sets a resolution without mutating the input', () => {
    const map: FindingResolutionMap = {};
    const next = withResolution(map, 'a', 'ignored');
    expect(next.a).toBe('ignored');
    expect(map.a).toBeUndefined();
  });

  it('clears a resolution when passed null', () => {
    const map: FindingResolutionMap = { a: 'resolved' };
    expect(withResolution(map, 'a', null).a).toBeUndefined();
  });
});

describe('parseResolutions', () => {
  it('returns empty for non-objects', () => {
    expect(parseResolutions(null)).toEqual({});
    expect(parseResolutions('x')).toEqual({});
  });

  it('keeps only valid resolution values', () => {
    expect(
      parseResolutions({ a: 'resolved', b: 'ignored', c: 'bogus', d: 3 }),
    ).toEqual({ a: 'resolved', b: 'ignored' });
  });
});
