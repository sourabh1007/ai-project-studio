import { describe, expect, it } from 'vitest';
import {
  previewWithoutTests,
  CHANGE_KIND, changeCounts, changedLineCount, commitLabel, countLabel, documentHunks, filterChangeFiles, isProse, splitPath, unifiedText,
} from './working-changes.js';
import type { PullRequestPreview, WorkingChangeFile, WorkingHunk } from './types.js';

const file = (path: string, overrides: Partial<WorkingChangeFile> = {}): WorkingChangeFile => ({
  path, kind: 'modified', staged: false, unstaged: true, additions: 2, deletions: 1, binary: false,
  touchedBySession: false, actions: { hunks: true, stage: true, unstage: false, revert: true }, note: null, ...overrides,
});
const hunk: WorkingHunk = { id: 'h', header: '@@ -1 +1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b', ' c'] };

describe('working-changes view helpers', () => {
  it('labels kinds and recognises prose documents', () => {
    expect(CHANGE_KIND.untracked).toEqual({ letter: 'U', label: 'New file' });
    expect(['README.md', 'notes.TXT', 'spec.docx'].every(isProse)).toBe(true);
    expect(isProse('app.ts')).toBe(false);
  });

  it('splits paths into name and folder', () => {
    expect(splitPath('src/app/main.ts')).toEqual({ name: 'main.ts', dir: 'src/app' });
    expect(splitPath('README.md')).toEqual({ name: 'README.md', dir: '' });
  });

  it('filters by session ownership and search text, and counts changes', () => {
    const files = [
      file('src/a.ts', { touchedBySession: true, staged: true }),
      file('docs/b.md', { additions: null, deletions: null }),
    ];
    expect(filterChangeFiles(files, 'session').map((item) => item.path)).toEqual(['src/a.ts']);
    expect(filterChangeFiles(files, 'all', ' DOCS ').map((item) => item.path)).toEqual(['docs/b.md']);
    expect(filterChangeFiles(files, 'all')).toHaveLength(2);
    expect(changeCounts(files)).toEqual({ total: 2, staged: 1, unstaged: 2, session: 1, additions: 2, deletions: 1 });
  });

  it('builds a unified diff whose hunks keep the backend order', () => {
    expect(unifiedText('a.ts', [])).toBe('');
    expect(unifiedText('a.ts', [hunk, { ...hunk, header: '@@ -9 +9 @@' }])).toBe(
      'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n c\n@@ -9 +9 @@\n-a\n+b\n c\n');
    expect(changedLineCount([hunk, hunk])).toBe(4);
  });

  it('diffs extracted document text into view-only hunks', () => {
    const hunks = documentHunks('one\ntwo\nthree\n', 'one\nTWO\nthree\n');
    expect(hunks).toEqual([{
      id: 'document-0', header: '@@ -1,3 +1,3 @@', oldStart: 1, oldLines: 3, newStart: 1, newLines: 3,
      lines: [' one', '-two', '+TWO', ' three'],
    }]);
    expect(documentHunks('same', 'same')).toEqual([]);
  });

  it('pluralises the commit label', () => {
    expect(commitLabel(1)).toBe('Commit 1 accepted file');
    expect(commitLabel(3)).toBe('Commit 3 accepted files');
    expect(countLabel(1, 'commit')).toBe('1 commit');
    expect(countLabel(0, 'file')).toBe('0 files');
  });
});

describe('previewWithoutTests', () => {
  const file = (path: string, test: boolean, additions: number | null) => ({
    path, kind: 'modified' as const, additions, deletions: additions === null ? null : 1, binary: false, uncommitted: false, touchedBySession: true, test,
  });
  const preview = (files: PullRequestPreview['files']): PullRequestPreview => ({
    root: '/r', branch: null, base: null, mergeBase: null, commits: [], commitCount: 0, files, truncated: false,
    additions: 99, deletions: 99, compare: null,
  });

  it('drops test files and recounts the totals', () => {
    const result = previewWithoutTests(preview([file('a.cs', false, 3), file('b.cs', false, null), file('aTests.cs', true, 5)]));
    expect(result.files.map((item) => item.path)).toEqual(['a.cs', 'b.cs']);
    expect([result.additions, result.deletions]).toEqual([3, 1]);
  });

  it('returns the same preview when nothing is a test', () => {
    const data = preview([file('a.cs', false, 3)]);
    expect(previewWithoutTests(data)).toBe(data);
  });
});