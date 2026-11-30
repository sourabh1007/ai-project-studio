import { describe, expect, it } from 'vitest';
import { hunkFingerprint, parseGitDiff, singleHunkPatch, unquoteGitPath, utf8 } from './diff-parse.js';
import { parseNameStatus, parseNumstat, parsePorcelainV2 } from './status-parse.js';
import { compareLink, repositoryWebUrl } from './compare-link.js';

const bytes = (text: string) => Buffer.from(text, 'utf8').toString('latin1');

describe('parseGitDiff', () => {
  it('parses files, hunks, defaults and keeps lines byte-exact', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'index 1..2 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@ ctx',
      '-old\r',
      '+new\r',
      '@@ -5,0 +6,2 @@',
      '+x',
      '+y',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const [first, second] = parseGitDiff(diff);
    expect(first).toMatchObject({ oldPath: 'a.txt', newPath: 'a.txt', binary: false });
    expect(first.hunks.map((hunk) => [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines])).toEqual([[1, 1, 1, 1], [5, 0, 6, 2]]);
    expect(first.hunks[0].lines).toEqual(['-old\r', '+new\r']);
    expect(first.hunks[0].id).toBe(hunkFingerprint('a.txt', '@@ -1 +1 @@ ctx', ['-old\r', '+new\r']));
    expect(singleHunkPatch(first, first.hunks[1])).toBe(
      'diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -5,0 +6,2 @@\n+x\n+y\n');
    expect(second).toMatchObject({ oldPath: 'gone.txt', newPath: null });
    expect(second.hunks[0].lines).toEqual(['-bye', '\\ No newline at end of file']);
    expect(second.hunks[0].id).toBe(hunkFingerprint('gone.txt', '@@ -1 +0,0 @@', second.hunks[0].lines));
  });

  it('reads new, renamed, quoted and binary files and ignores stray text', () => {
    const files = parseGitDiff([
      'noise before any file',
      'diff --git a/new.md b/new.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.md',
      'diff --git a/old.md b/renamed.md',
      'rename from old.md',
      'rename to renamed.md',
      `diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"`,
      'Binary files a/café.md and b/café.md differ',
      'diff --git a/x.png b/x.png',
      'GIT binary patch',
      'diff --git weird',
    ].join('\n'));
    expect(files.map((file) => [file.oldPath, file.newPath, file.binary])).toEqual([
      [null, 'new.md', false],
      ['old.md', 'renamed.md', false],
      ['café.md', 'café.md', true],
      ['x.png', 'x.png', true],
      [null, null, false],
    ]);
    expect(parseGitDiff('diff --git a/x b/x\n@@ -1 +1 @@\n+y\n')[0].hunks[0].id).toBe(hunkFingerprint('x', '@@ -1 +1 @@', ['+y']));
    expect(parseGitDiff('diff --git weird\n@@ -1 +1 @@\n+y')[0].hunks[0].id).toBe(hunkFingerprint('', '@@ -1 +1 @@', ['+y']));
  });

  it('decodes quoted paths and UTF-8 byte strings', () => {
    expect(unquoteGitPath('"tab\\there\\n\\"q\\" \\\\ \\a\\b\\f\\v\\r\\z"')).toBe('tab\there\n"q" \\ \x07\b\f\v\rz');
    expect(unquoteGitPath('"trailing\\"')).toBe('trailing\\');
    expect(unquoteGitPath('"')).toBe('"');
    expect(unquoteGitPath(bytes('naïve.md'))).toBe('naïve.md');
    expect(utf8(bytes('über'))).toBe('über');
  });
});

describe('status parsing', () => {
  it('reads porcelain v2 entries and branch state', () => {
    const output = [
      '# branch.oid abc',
      '# branch.head feature/x',
      '# branch.upstream origin/feature/x',
      '# branch.ab +2 -1',
      '# stash 1',
      '1 .M N... 100644 100644 100644 a a src/file name.ts',
      '1 M. N... 100644 100644 100644 a b staged.ts',
      '1 A. N... 000000 100644 100644 0 b added.ts',
      '1 .D N... 100644 100644 000000 a a removed.ts',
      '1 .T N... 100644 120000 120000 a a typed',
      '1 .M S.M. 160000 160000 160000 a a sub',
      '2 R. N... 100644 100644 100644 a a R100 new.ts',
      'old.ts',
      'u UU N... 100644 100644 100644 100644 a b c clash.ts',
      `? ${bytes('docs/naïve.md')}`,
      '! ignored.log',
      '',
    ].join('\0');
    const status = parsePorcelainV2(output);
    expect(status.branch).toEqual({ head: 'abc', branch: 'feature/x', upstream: 'origin/feature/x', ahead: 2, behind: 1 });
    expect(status.entries.map((entry) => [entry.path, entry.kind, entry.staged, entry.unstaged])).toEqual([
      ['src/file name.ts', 'modified', false, true],
      ['staged.ts', 'modified', true, false],
      ['added.ts', 'added', true, false],
      ['removed.ts', 'deleted', false, true],
      ['typed', 'typechange', false, true],
      ['sub', 'submodule', false, true],
      ['new.ts', 'modified', true, false],
      ['clash.ts', 'conflicted', false, true],
      ['docs/naïve.md', 'untracked', false, true],
    ]);
    expect(parsePorcelainV2('# branch.oid (initial)\0# branch.head (detached)\0').branch).toMatchObject({ head: null, branch: null });
  });

  it('reads numstat with binary entries', () => {
    const stats = parseNumstat(['3\t1\ta.ts', '-\t-\tlogo.png', 'garbage', ''].join('\0'));
    expect([...stats]).toEqual([
      ['a.ts', { additions: 3, deletions: 1 }],
      ['logo.png', { additions: null, deletions: null }],
    ]);
  });

  it('reads name-status, mapping unknown letters to modified', () => {
    expect([...parseNameStatus(['A', 'new.ts', 'D', 'gone.ts', 'T', 'link', 'M', 'a.ts', 'U', 'conflict.ts', '', 'x', ''].join('\0'))]).toEqual([
      ['new.ts', 'added'], ['gone.ts', 'deleted'], ['link', 'typechange'], ['a.ts', 'modified'], ['conflict.ts', 'modified'],
    ]);
  });
});

describe('compare links', () => {
  it.each([
    ['https://dev.azure.com/org/proj/_git/repo', 'https://dev.azure.com/org/proj/_git/repo'],
    ['https://org@dev.azure.com/org/proj/_git/repo.git/', 'https://dev.azure.com/org/proj/_git/repo'],
    ['https://org.visualstudio.com/DefaultCollection/proj/_git/repo', 'https://dev.azure.com/org/proj/_git/repo'],
    ['https://org.visualstudio.com/proj/_git/repo', 'https://dev.azure.com/org/proj/_git/repo'],
    ['git@ssh.dev.azure.com:v3/org/proj/repo', 'https://dev.azure.com/org/proj/_git/repo'],
    ['org@vs-ssh.visualstudio.com:v3/org/proj/repo', 'https://dev.azure.com/org/proj/_git/repo'],
  ])('recognises Azure DevOps remote %s', (remote, url) => {
    expect(repositoryWebUrl(remote)).toEqual({ provider: 'azure-devops', url });
  });

  it.each([
    'https://github.com/o/r.git',
    'https://user@github.com/o/r/',
    'git@github.com:o/r.git',
    'ssh://git@github.com/o/r',
  ])('recognises GitHub remote %s', (remote) => {
    expect(repositoryWebUrl(remote)).toEqual({ provider: 'github', url: 'https://github.com/o/r' });
  });

  it('builds provider compare URLs and ignores unknown hosts', () => {
    expect(compareLink('https://github.com/o/r', 'main', 'users/me/x')).toEqual({
      provider: 'github', url: 'https://github.com/o/r/compare/main...users%2Fme%2Fx',
    });
    expect(compareLink('https://dev.azure.com/o/p/_git/r', 'main', 'b')?.url)
      .toBe('https://dev.azure.com/o/p/_git/r/branchCompare?baseVersion=GBmain&targetVersion=GBb');
    expect(compareLink('https://gitlab.com/o/r', 'main', 'b')).toBeNull();
  });
});
