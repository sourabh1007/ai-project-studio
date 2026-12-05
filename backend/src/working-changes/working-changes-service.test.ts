import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConflictError, NotFoundError, ValidationError } from '../kernel/error-types.js';
import { workingChangesDefaults } from './config.js';
import { createWorkingGitAdapter, workingFilesAdapter } from './working-changes-fs-adapter.js';
import { createWorkingChangesService } from './working-changes-service.js';
import type { WorkingChangesDeps, WorkingGitPort } from './working-changes-contract.js';

const roots: string[] = [];

// CI runners have no global git identity; every repository these tests create
// (including submodule clones) commits as this test user.
for (const [key, value] of Object.entries({
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
})) process.env[key] ??= value;

function repo(setup: (git: (...args: string[]) => string, root: string) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'wc-'));
  roots.push(root);
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(root, 'app.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
  setup(git, root);
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
  return { root, git, file: (name: string) => join(root, name) };
}

function service(root: string, overrides: Partial<WorkingChangesDeps> = {}, touched: string[] = []) {
  let id = 0;
  return createWorkingChangesService({
    git: createWorkingGitAdapter(),
    files: workingFilesAdapter,
    documents: { docxText: async (data) => `text:${data.toString('utf8')}` },
    checkout: async (sessionId) => (sessionId === 's1' ? { cwd: root, touched } : null),
    config: { ...workingChangesDefaults, statusCacheMs: 0 },
    now: () => new Date('2026-11-27T00:00:00Z'),
    sleep: async () => {},
    id: () => `u${++id}`,
    caseInsensitivePaths: process.platform === 'win32',
    ...overrides,
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('working changes (real git)', { timeout: 60_000 }, () => {
  it('lists changes with counts, session ownership and safe actions', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n');
    writeFileSync(r.file('notes.md'), '# new\n');
    writeFileSync(r.file('other.md'), 'not reported by the session\n');
    const changes = await service(r.root, {}, [r.file('notes.md'), join(tmpdir(), 'elsewhere.txt')]).list('s1');
    expect(changes.branch).toBe('main');
    expect(changes.untrackedScanned).toBe(false);
    expect(changes.compare).toBeNull();
    expect(changes.files.map((file) => [file.path, file.kind, file.touchedBySession])).toEqual([
      ['notes.md', 'untracked', true],
      ['app.txt', 'modified', false],
    ]);
    expect(changes.files[1]).toMatchObject({ additions: 2, deletions: 2, staged: false, unstaged: true, actions: { hunks: true, stage: true, revert: true, unstage: false } });
    expect(changes.files[0]).toMatchObject({ additions: null, actions: { hunks: false, stage: true, revert: true } });
    const scanned = await service(r.root).list('s1', { scanUntracked: true });
    expect(scanned.files.map((file) => file.path).sort()).toEqual(['app.txt', 'notes.md', 'other.md']);
  });

  it('accepts, unstages and reverts individual hunks byte-exactly, with undo', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n');
    const s = service(r.root);
    const diff = await s.diff('s1', 'app.txt');
    expect(diff.unstaged).toHaveLength(2);
    expect(diff.unstaged[0].lines).toContain('+TWO');

    const staged = await s.hunk('s1', { path: 'app.txt', hunkId: diff.unstaged[0].id, token: diff.token, action: 'stage' });
    expect(staged.diff.staged).toHaveLength(1);
    expect(staged.diff.unstaged).toHaveLength(1);
    expect(r.git('diff', '--cached')).toContain('+TWO');

    const unstaged = await s.hunk('s1', { path: 'app.txt', hunkId: staged.diff.staged[0].id, token: staged.diff.token, action: 'unstage' });
    expect(unstaged.diff.staged).toHaveLength(0);

    const reverted = await s.hunk('s1', { path: 'app.txt', hunkId: unstaged.diff.unstaged[1].id, token: unstaged.diff.token, action: 'revert' });
    expect(readFileSync(r.file('app.txt'), 'utf8')).toBe('one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    expect(reverted.undo).toMatchObject({ id: 'u1', paths: ['app.txt'] });
    expect((await s.list('s1')).undo.map((entry) => entry.id)).toEqual(['u1']);

    expect(await s.undo('s1', 'u1')).toEqual({ restored: ['app.txt'] });
    expect(readFileSync(r.file('app.txt'), 'utf8')).toContain('TEN');
    await expect(s.undo('s1', 'u1')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('handles CRLF files and a missing final newline without corrupting content', async () => {
    const r = repo((_git, root) => {
      writeFileSync(join(root, 'win.txt'), 'a\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\nh\r\ni\r\nj\r\nk\r\nl\r\n');
      writeFileSync(join(root, 'tail.txt'), 'x\ny\nz');
    });
    writeFileSync(r.file('win.txt'), 'A\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\nh\r\ni\r\nj\r\nk\r\nL\r\n');
    writeFileSync(r.file('tail.txt'), 'x\ny\nZ');
    const s = service(r.root);
    const win = await s.diff('s1', 'win.txt');
    expect(win.unstaged).toHaveLength(2);
    expect(win.unstaged[0].lines.every((line) => !line.endsWith('\r'))).toBe(true);
    await s.hunk('s1', { path: 'win.txt', hunkId: win.unstaged[1].id, token: win.token, action: 'revert' });
    expect(readFileSync(r.file('win.txt'), 'latin1')).toBe('A\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\nh\r\ni\r\nj\r\nk\r\nl\r\n');
    const tail = await s.diff('s1', 'tail.txt');
    expect(tail.unstaged[0].lines).toContain('\\ No newline at end of file');
    await s.hunk('s1', { path: 'tail.txt', hunkId: tail.unstaged[0].id, token: tail.token, action: 'stage' });
    expect(r.git('show', ':tail.txt')).toBe('x\ny\nZ');
  });

  it('rejects stale actions when the file changed after it was shown', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    const s = service(r.root);
    const diff = await s.diff('s1', 'app.txt');
    writeFileSync(r.file('app.txt'), 'ONE!\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    await expect(s.hunk('s1', { path: 'app.txt', hunkId: diff.unstaged[0].id, token: diff.token, action: 'stage' }))
      .rejects.toBeInstanceOf(ConflictError);
    const fresh = await s.diff('s1', 'app.txt');
    await expect(s.hunk('s1', { path: 'app.txt', hunkId: 'gone', token: fresh.token, action: 'stage' }))
      .rejects.toThrow(/no longer in the diff/);
    await expect(s.file('s1', { path: 'app.txt', token: diff.token, action: 'stage' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('accepts and reverts whole files: new, deleted and binary', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'logo.bin'), Buffer.from([0, 1, 2, 3])));
    writeFileSync(r.file('new.md'), 'fresh\n');
    rmSync(r.file('app.txt'));
    writeFileSync(r.file('logo.bin'), Buffer.from([0, 9, 9, 9]));
    const s = service(r.root, {}, [r.file('new.md')]);

    const created = await s.diff('s1', 'new.md');
    expect(created).toMatchObject({ kind: 'untracked', actions: { hunks: false, stage: true, revert: true } });
    expect(created.unstaged[0].lines).toEqual(['+fresh']);
    const reverted = await s.file('s1', { path: 'new.md', token: created.token, action: 'revert' });
    expect(existsSync(r.file('new.md'))).toBe(false);
    expect(reverted.diff.note).toBe('No remaining changes in this file.');
    await s.undo('s1', reverted.undo!.id);
    expect(readFileSync(r.file('new.md'), 'utf8')).toBe('fresh\n');
    await s.file('s1', { path: 'new.md', action: 'stage' });
    expect(r.git('diff', '--cached', '--name-only')).toContain('new.md');

    const deleted = await s.diff('s1', 'app.txt');
    expect(deleted).toMatchObject({ kind: 'deleted', actions: { hunks: false } });
    await s.file('s1', { path: 'app.txt', action: 'revert' });
    expect(existsSync(r.file('app.txt'))).toBe(true);

    const binary = await s.diff('s1', 'logo.bin');
    expect(binary).toMatchObject({ binary: true, document: null, actions: { hunks: false } });
    const bulk = await s.files('s1', { paths: ['logo.bin', 'new.md'], action: 'revert' });
    expect(bulk.undo).toMatchObject({ label: 'Revert logo.bin', paths: ['logo.bin'] });
    expect(readFileSync(r.file('logo.bin'))).toEqual(Buffer.from([0, 1, 2, 3]));
    expect((await s.files('s1', { paths: ['new.md'], action: 'revert' })).undo).toBeNull();
  });

  it('stages several files at once and commits only accepted changes', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    writeFileSync(r.file('b.md'), 'b\n');
    const s = service(r.root, {}, [r.file('b.md')]);
    await expect(s.commit('s1', { message: 'nothing' })).rejects.toThrow(/Accept at least one change/);
    await s.files('s1', { paths: ['app.txt', 'b.md', 'app.txt'], action: 'stage' });
    const result = await s.commit('s1', { message: '  Apply reviewed changes  ' });
    expect(result.files).toBe(2);
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(r.git('log', '-1', '--format=%s').trim()).toBe('Apply reviewed changes');
    expect((await s.list('s1')).files).toEqual([]);
  });

  it('unstages files, including in a repository without commits', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    r.git('add', 'app.txt');
    const s = service(r.root);
    const result = await s.file('s1', { path: 'app.txt', action: 'unstage' });
    expect(result.diff).toMatchObject({ staged: [], unstaged: [expect.objectContaining({ id: expect.any(String) })] });

    const empty = mkdtempSync(join(tmpdir(), 'wc-empty-'));
    roots.push(empty);
    execFileSync('git', ['-C', empty, 'init', '-q']);
    writeFileSync(join(empty, 'first.txt'), 'hi\n');
    execFileSync('git', ['-C', empty, 'add', 'first.txt']);
    const fresh = service(empty);
    await fresh.file('s1', { path: 'first.txt', action: 'unstage' });
    expect(execFileSync('git', ['-C', empty, 'status', '--porcelain'], { encoding: 'utf8' })).toBe('?? first.txt\n');
  });

  it('extracts document text for office files and limits them to whole-file actions', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'spec.docx'), Buffer.from([0, 0x50, 0x4b, 0x01])));
    writeFileSync(r.file('spec.docx'), Buffer.from([0, 0x50, 0x4b, 0x02]));
    writeFileSync(r.file('fresh.docx'), Buffer.from([0, 0x51]));
    const diff = await service(r.root).diff('s1', 'spec.docx');
    expect(diff.document).toEqual({ format: 'docx', before: 'text:\0PK\u0001', after: 'text:\0PK\u0002' });
    expect(diff.note).toMatch(/extracted text/);
    expect((await service(r.root).diff('s1', 'fresh.docx')).document).toEqual({ format: 'docx', before: '', after: 'text:\0Q' });
    rmSync(r.file('spec.docx'));
    expect((await service(r.root).diff('s1', 'spec.docx')).document?.after).toBe('');
    writeFileSync(r.file('spec.docx'), Buffer.from([0, 1, 2, 3, 4]));
    const capped = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxDocumentBytes: 2 } });
    expect((await capped.diff('s1', 'spec.docx')).document).toBeNull();
    expect((await service(r.root, { documents: undefined }).diff('s1', 'spec.docx')).document).toBeNull();
  });

  it('reads a file current content for a rendered preview, as text or base64 for images', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'README.md'), '# Title\n'));
    writeFileSync(r.file('logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const s = service(r.root);
    expect(await s.previewContent('s1', 'README.md')).toEqual({ path: 'README.md', exists: true, tooLarge: false, content: '# Title\n', encoding: 'utf8' });
    expect(await s.previewContent('s1', 'logo.png')).toEqual({ path: 'logo.png', exists: true, tooLarge: false, content: 'iVBORw==', encoding: 'base64' });
    expect(await s.previewContent('s1', 'gone.md')).toEqual({ path: 'gone.md', exists: false, tooLarge: false, content: '', encoding: 'utf8' });
    const capped = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxDocumentBytes: 2 } });
    expect(await capped.previewContent('s1', 'README.md')).toMatchObject({ exists: true, tooLarge: true, content: '' });
    await expect(s.previewContent('s1', '../outside.md')).rejects.toThrow();
  });

  it('lists the files a session touched and reads them when inside its folder or touched by it', async () => {
    const r = repo();
    const outside = mkdtempSync(join(tmpdir(), 'wc-outside-'));
    roots.push(outside);
    const deck = join(outside, 'deck.html');
    writeFileSync(deck, '<h1>Deck</h1>');
    writeFileSync(join(outside, 'secret.txt'), 'no');
    writeFileSync(join(outside, 'chart.png'), Buffer.from([1, 2, 3]));
    writeFileSync(join(outside, 'big.md'), 'x'.repeat(50));
    const touched = [deck, r.file('app.txt'), join(outside, 'chart.png'), join(outside, 'big.md'), join(outside, 'gone.md')];
    const s = service(r.root, {}, touched);
    const list = await s.sessionFiles('s1');
    expect(list.cwd).toBe(r.root);
    expect(list.files.map((file) => [file.name, file.insideFolder])).toEqual(expect.arrayContaining([['app.txt', true], ['chart.png', false], ['deck.html', false]]));
    expect(new Set(list.files.map((file) => file.path.toLowerCase())).size).toBe(list.files.length);
    // Case-folding of the same file applies where paths are case-insensitive.
    expect((await service(r.root, { caseInsensitivePaths: true }, [deck, deck.toUpperCase()]).sessionFiles('s1')).files).toHaveLength(1);
    expect((await service(r.root, { caseInsensitivePaths: false }, [deck, deck.toUpperCase()]).sessionFiles('s1')).files).toHaveLength(2);
    expect(await s.sessionFileContent('s1', deck)).toMatchObject({ exists: true, content: '<h1>Deck</h1>', encoding: 'utf8' });
    expect(await s.sessionFileContent('s1', 'app.txt')).toMatchObject({ exists: true, encoding: 'utf8' });
    expect(await s.sessionFileContent('s1', join(outside, 'chart.png'))).toMatchObject({ content: 'AQID', encoding: 'base64' });
    expect(await s.sessionFileContent('s1', join(outside, 'gone.md'))).toMatchObject({ exists: false, content: '' });
    const capped = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxDocumentBytes: 10 } }, touched);
    expect(await capped.sessionFileContent('s1', join(outside, 'big.md'))).toMatchObject({ exists: true, tooLarge: true });
    await expect(s.sessionFileContent('s1', join(outside, 'secret.txt'))).rejects.toThrow(/files the session created or edited/);
    await expect(s.sessionFileContent('s1', '../escape.txt')).rejects.toBeInstanceOf(ValidationError);
    await expect(s.sessionFileContent('s1', '')).rejects.toThrow('A file path is required.');
    await expect(s.sessionFiles('gone')).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.sessionFileContent('gone', 'a.md')).rejects.toBeInstanceOf(NotFoundError);
    const twins = await service(r.root, {}, [join(outside, 'b', 'deck.html'), join(outside, 'a', 'deck.html')]).sessionFiles('s1');
    expect(twins.files.map((file) => file.path)).toEqual([join(outside, 'a', 'deck.html'), join(outside, 'b', 'deck.html')].map((path) => path.replace(/\\/g, '/')));
    const typing = await service(r.root, {}, [join(outside, 'dec'), deck, join(outside, 'gone.md')]).sessionFiles('s1');
    expect(typing.files.map((file) => file.name)).toEqual(['deck.html', 'gone.md']);
    const removedFolder = join(outside, 'removed');
    expect(await service(removedFolder, {}, []).sessionFileContent('s1', 'notes.md')).toMatchObject({ exists: false });
  });
  it('shows Word documents in the PR preview as extracted text', async () => {

    const r = repo((_git, root) => writeFileSync(join(root, 'spec.docx'), Buffer.from([0, 0x50, 0x4b, 0x01])));
    writeFileSync(r.file('spec.docx'), Buffer.from([0, 0x50, 0x4b, 0x02]));
    writeFileSync(r.file('fresh.docx'), Buffer.from([0, 0x51]));
    writeFileSync(r.file('logo.png'), Buffer.from([0, 1]));
    const s = service(r.root, {}, [r.file('fresh.docx'), r.file('logo.png')]);
    expect(await s.previewDiff('s1', 'spec.docx')).toMatchObject({ binary: true, document: { format: 'docx', before: 'text:\0PK\u0001', after: 'text:\0PK\u0002' } });
    expect((await s.previewDiff('s1', 'fresh.docx')).document).toEqual({ format: 'docx', before: '', after: 'text:\0Q' });
    expect((await s.previewDiff('s1', 'logo.png')).document).toBeNull();
    rmSync(r.file('spec.docx'));
    expect((await service(r.root).previewDiff('s1', 'spec.docx')).document).toMatchObject({ after: '' });
  });

  it('reports oversized diffs and blocks hunk actions on them', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'changed\n'.repeat(50));
    const s = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxDiffBytes: 40 } });
    expect(await s.diff('s1', 'app.txt')).toMatchObject({ tooLarge: true, unstaged: [], actions: { hunks: false } });
    writeFileSync(r.file('big.txt'), 'x\n'.repeat(50));
    expect(await s.diff('s1', 'big.txt')).toMatchObject({ tooLarge: true });
    r.git('add', 'app.txt');
    expect(await s.diff('s1', 'app.txt')).toMatchObject({ tooLarge: true, staged: [] });
  });

  it('rejects unsafe paths, files without changes and sessions without a checkout', async () => {
    const r = repo();
    const s = service(r.root);
    for (const path of ['', 'C:/x', '/etc/passwd', '../outside', 'a\0b', 42]) {
      await expect(s.diff('s1', path as string)).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(s.diff('s1', 'app.txt')).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.list('other')).rejects.toBeInstanceOf(NotFoundError);
    const outside = mkdtempSync(join(tmpdir(), 'wc-none-'));
    roots.push(outside);
    await expect(createWorkingChangesService({
      ...(service as unknown as object), git: createWorkingGitAdapter(), files: workingFilesAdapter,
      checkout: async () => ({ cwd: outside, touched: [] }), config: workingChangesDefaults,
      now: () => new Date(), sleep: async () => {}, id: () => 'x', caseInsensitivePaths: false,
    }).list('s1')).rejects.toThrow(/not inside a git repository/);
    await expect(s.hunk('s1', { path: 'app.txt', hunkId: 'h', token: 't', action: 'bogus' as 'stage' })).rejects.toThrow(/Unknown hunk action/);
    await expect(s.file('s1', { path: 'app.txt', action: 'bogus' as 'stage' })).rejects.toThrow(/Unknown file action/);
    await expect(s.files('s1', { paths: [], action: 'stage' })).rejects.toThrow(/at least one file/);
    await expect(s.files('s1', { paths: ['app.txt'], action: 'bogus' as 'stage' })).rejects.toThrow(/Unknown file action/);
    await expect(s.commit('s1', { message: '   ' })).rejects.toThrow(/commit message/);
    await expect(s.commit('s1', { message: 'x'.repeat(10_001) })).rejects.toThrow(/too long/);
    await expect(s.commit('s1', { message: undefined as unknown as string })).rejects.toThrow(/commit message/);
  });

  it('refuses paths that resolve outside the repository through a junction', async () => {
    const r = repo();
    const outside = mkdtempSync(join(tmpdir(), 'wc-out-'));
    roots.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    execFileSync(process.platform === 'win32' ? 'cmd' : 'ln',
      process.platform === 'win32' ? ['/c', 'mklink', '/J', join(r.root, 'link'), outside] : ['-s', outside, join(r.root, 'link')]);
    await expect(service(r.root).diff('s1', 'link/secret.txt')).rejects.toThrow(/outside the repository/);
  });

  it('blocks actions that a file does not support', async () => {
    const r = repo();
    writeFileSync(r.file('new.txt'), 'n\n');
    const s = service(r.root);
    await expect(s.hunk('s1', { path: 'new.txt', hunkId: 'x', token: '', action: 'stage' })).rejects.toThrow(/whole-file actions only/);
    await expect(s.file('s1', { path: 'new.txt', action: 'unstage' })).rejects.toThrow(/cannot be unstaged/);
    r.git('add', 'new.txt');
    await expect(s.file('s1', { path: 'new.txt', action: 'stage' })).rejects.toThrow(/cannot be accepted/);
    await expect(s.file('s1', { path: 'new.txt', action: 'revert' })).rejects.toThrow(/cannot be reverted/);
  });

  it('marks conflicts and submodules as view-only', async () => {
    const r = repo();
    r.git('checkout', '-q', '-b', 'side');
    writeFileSync(r.file('app.txt'), 'side\n');
    r.git('commit', '-qam', 'side');
    r.git('checkout', '-q', 'main');
    writeFileSync(r.file('app.txt'), 'main\n');
    r.git('commit', '-qam', 'main');
    try { r.git('merge', '-q', 'side'); } catch { /* expected conflict */ }
    const changes = await service(r.root).list('s1');
    expect(changes.files[0]).toMatchObject({ kind: 'conflicted', actions: { stage: false, revert: false }, note: expect.stringMatching(/merge conflict/) });
    await expect(service(r.root).file('s1', { path: 'app.txt', action: 'stage' })).rejects.toBeInstanceOf(ValidationError);

    const sub = repo();
    const inner = repo();
    sub.git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner.root.replace(/\\/g, '/'), 'inner');
    sub.git('commit', '-qm', 'sub');
    writeFileSync(join(sub.root, 'inner', 'app.txt'), 'changed in submodule\n');
    execFileSync('git', ['-C', join(sub.root, 'inner'), 'commit', '-qam', 'inner change']);
    const subChanges = await service(sub.root).list('s1');
    expect(subChanges.files.find((file) => file.path === 'inner')).toMatchObject({ kind: 'submodule', note: expect.stringMatching(/Submodule/) });
  });

  it('builds a compare link for a pushed branch and caches it', async () => {
    const remote = repo();
    const local = mkdtempSync(join(tmpdir(), 'wc-clone-'));
    roots.push(local);
    execFileSync('git', ['clone', '-q', remote.root, local]);
    const git = (...args: string[]) => execFileSync('git', ['-C', local, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('checkout', '-q', '-b', 'users/me/fix');
    git('-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '--allow-empty', '-m', 'x');
    git('push', '-q', '-u', 'origin', 'users/me/fix');
    git('remote', 'set-url', 'origin', 'https://dev.azure.com/org/proj/_git/repo');
    writeFileSync(join(local, 'app.txt'), 'edited\n');
    const s = service(local);
    expect((await s.list('s1')).compare).toEqual({
      provider: 'azure-devops',
      url: 'https://dev.azure.com/org/proj/_git/repo/branchCompare?baseVersion=GBmain&targetVersion=GBusers%2Fme%2Ffix',
    });
    git('remote', 'set-url', 'origin', 'https://example.com/other.git');
    expect((await s.list('s1')).compare?.provider).toBe('azure-devops');
    expect((await service(local).list('s1')).compare).toBeNull();
    git('checkout', '-q', 'main');
    git('remote', 'set-url', 'origin', 'https://dev.azure.com/org/proj/_git/repo');
    expect((await service(local).list('s1')).compare).toBeNull();
  });

  it('undoes reverting a deleted file by deleting it again', async () => {
    const r = repo();
    rmSync(r.file('app.txt'));
    const s = service(r.root);
    const reverted = await s.file('s1', { path: 'app.txt', action: 'revert' });
    expect(existsSync(r.file('app.txt'))).toBe(true);
    await s.undo('s1', reverted.undo!.id);
    expect(existsSync(r.file('app.txt'))).toBe(false);
  });

  it('retries while index.lock is held, then reports the checkout as busy', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    const real = createWorkingGitAdapter();
    let locked = 2;
    const sleep = vi.fn(async () => {});
    const git: WorkingGitPort = {
      run: async (cwd, args, options) => (options?.write && locked-- > 0
        ? { code: 128, stdout: Buffer.alloc(0), stderr: "fatal: Unable to create 'x/.git/index.lock': File exists." }
        : real.run(cwd, args, options)),
    };
    await service(r.root, { git, sleep }).file('s1', { path: 'app.txt', action: 'stage' });
    expect(sleep.mock.calls).toEqual([[200], [400]]);
    locked = 99;
    await expect(service(r.root, { git, config: { ...workingChangesDefaults, lockRetries: 1 } }).file('s1', { path: 'app.txt', action: 'unstage' }))
      .rejects.toThrow(/index\.lock/);
  });

  it('surfaces git failures with their message and maps a missing identity', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    r.git('add', 'app.txt');
    const real = createWorkingGitAdapter();
    const failing = (match: (args: string[]) => boolean, stderr: string, stdout = ''): WorkingGitPort => ({
      run: async (cwd, args, options) => (match(args)
        ? { code: 1, stdout: Buffer.from(stdout), stderr }
        : real.run(cwd, args, options)),
    });
    const has = (word: string) => (args: string[]) => args.includes(word);
    await expect(service(r.root, { git: failing(has('commit'), 'Please tell me who you are') }).commit('s1', { message: 'm' }))
      .rejects.toThrow(/git identity/);
    await expect(service(r.root, { git: failing(has('commit'), 'hook rejected the commit') }).commit('s1', { message: 'm' }))
      .rejects.toThrow(/Committing failed: hook rejected/);
    await expect(service(r.root, { git: failing(has('status'), '') }).list('s1')).rejects.toThrow(/Reading changes failed: git reported an error/);
    await expect(service(r.root, { git: failing((args) => args.includes('status') && args.includes('--untracked-files=all'), 'boom') }).diff('s1', 'app.txt'))
      .rejects.toThrow(/Reading the file state failed: boom/);
    await expect(service(r.root, { git: failing((args) => args.includes('diff') && args.includes('--cached') && !args.includes('--numstat'), 'bad diff') }).diff('s1', 'app.txt'))
      .rejects.toThrow(/Reading the diff failed/);
    await expect(service(r.root, { git: failing(has('reset'), 'reset failed') }).file('s1', { path: 'app.txt', action: 'unstage' }))
      .rejects.toThrow(/Unstaging app.txt failed/);
    writeFileSync(r.file('app.txt'), 'changed again\n');
    await expect(service(r.root, { git: failing(has('add'), 'add failed') }).file('s1', { path: 'app.txt', action: 'stage' }))
      .rejects.toThrow(/Accepting app.txt failed/);
    await expect(service(r.root, { git: failing(has('checkout'), 'checkout failed') }).file('s1', { path: 'app.txt', action: 'revert' }))
      .rejects.toThrow(/Reverting app.txt failed/);
    const numstatDown = await service(r.root, { git: failing(has('--numstat'), 'x') }).list('s1');
    expect(numstatDown.files[0]).toMatchObject({ additions: null, deletions: null });
    writeFileSync(r.file('new.txt'), 'n\n');
    await expect(service(r.root, { git: { run: async (cwd, args, options) => (args.includes('--no-index') ? { code: 2, stdout: Buffer.alloc(0), stderr: 'no index' } : real.run(cwd, args, options)) } }).diff('s1', 'new.txt'))
      .rejects.toThrow(/Reading the new file failed/);
    const missingOthers = await service(r.root, { git: failing(has('--others'), 'x') }, [r.file('new.txt')]).list('s1');
    expect(missingOthers.files.map((file) => file.path)).toEqual(['app.txt']);
  });

  it('reports apply conflicts and apply failures distinctly', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    const real = createWorkingGitAdapter();
    const diff = await service(r.root).diff('s1', 'app.txt');
    const applyFails = (check: boolean): WorkingGitPort => ({
      run: async (cwd, args, options) => (args.includes('apply') && args.includes('--check') === check
        ? { code: 1, stdout: Buffer.alloc(0), stderr: 'patch does not apply' }
        : real.run(cwd, args, options)),
    });
    await expect(service(r.root, { git: applyFails(true) }).hunk('s1', { path: 'app.txt', hunkId: diff.unstaged[0].id, token: diff.token, action: 'stage' }))
      .rejects.toThrow(/no longer applies cleanly/);
    await expect(service(r.root, { git: applyFails(false) }).hunk('s1', { path: 'app.txt', hunkId: diff.unstaged[0].id, token: diff.token, action: 'stage' }))
      .rejects.toThrow(/Accepting the change failed/);
  });

  it('refuses undo after newer edits and reports blobs that cannot be restored', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    const real = createWorkingGitAdapter();
    let catFails = false;
    const s = service(r.root, { git: { run: async (cwd, args, options) => (catFails && args.includes('cat-file')
      ? { code: 1, stdout: Buffer.alloc(0), stderr: 'missing object' } : real.run(cwd, args, options)) } });
    const reverted = await s.file('s1', { path: 'app.txt', action: 'revert' });
    writeFileSync(r.file('app.txt'), 'newer work\n');
    await expect(s.undo('s1', reverted.undo!.id)).rejects.toThrow(/changed after it was reverted/);
    writeFileSync(r.file('app.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    catFails = true;
    await expect(s.undo('s1', reverted.undo!.id)).rejects.toThrow(/Restoring app.txt failed/);
  });

  it('keeps only the newest undo entries and serialises concurrent writes', async () => {
    const r = repo((_git, root) => {
      for (const name of ['a', 'b', 'c']) writeFileSync(join(root, `${name}.txt`), `${name}\n`);
    });
    for (const name of ['a', 'b', 'c']) writeFileSync(r.file(`${name}.txt`), `${name}!\n`);
    const s = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxUndoEntries: 2 } });
    await Promise.all(['a', 'b', 'c'].map((name) => s.file('s1', { path: `${name}.txt`, action: 'revert' })));
    const kept = (await s.list('s1')).undo.map((entry) => entry.label);
    expect(kept).toHaveLength(2);
    expect(new Set(kept).size).toBe(2);
    expect(r.git('status', '--porcelain')).toBe('');
    const failed = s.file('s1', { path: 'a.txt', action: 'stage' });
    await expect(failed).rejects.toThrow(/no changes to review/);
    expect((await s.list('s1')).files).toEqual([]);
  });

  it('shares a cached status between concurrent list calls and drops failed reads', async () => {
    const r = repo();
    const real = createWorkingGitAdapter();
    let statusRuns = 0;
    let failNext = true;
    const git: WorkingGitPort = {
      run: async (cwd, args, options) => {
        if (args.includes('status') && args.includes('--branch')) {
          statusRuns += 1;
          if (failNext) {
            failNext = false;
            return { code: 1, stdout: Buffer.alloc(0), stderr: 'transient' };
          }
        }
        return real.run(cwd, args, options);
      },
    };
    const s = service(r.root, { git, config: { ...workingChangesDefaults, statusCacheMs: 60_000 } });
    await expect(s.list('s1')).rejects.toThrow(/transient/);
    await Promise.all([s.list('s1'), s.list('s1')]);
    expect(statusRuns).toBe(2);
  });

  it('truncates long lists, keeping session files first', async () => {
    const r = repo();
    for (const name of ['c', 'a', 'b']) writeFileSync(r.file(`${name}.md`), name);
    const s = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxFiles: 2 } }, [r.file('c.md')]);
    const changes = await s.list('s1', { scanUntracked: true });
    expect(changes.files.map((file) => file.path)).toEqual(['c.md', 'a.md']);
    expect(changes.truncated).toBe(true);
  });

  it('decodes non-ASCII paths and nested folders', async () => {
    const r = repo();
    mkdirSync(r.file('docs'));
    writeFileSync(r.file('docs/café notes.md'), 'bonjour\n');
    const s = service(r.root, {}, [r.file('docs/café notes.md')]);
    expect((await s.list('s1')).files[0].path).toBe('docs/café notes.md');
    expect((await s.diff('s1', 'docs\\café notes.md')).unstaged[0].lines).toEqual(['+bonjour']);
  });

  it('falls back to git paths, folds case only when asked, and reports type changes', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    const real = createWorkingGitAdapter();
    const typechange: WorkingGitPort = {
      run: async (cwd, args, options) => {
        const result = await real.run(cwd, args, options);
        return args.includes('--porcelain=v2')
          ? { ...result, stdout: Buffer.from(result.stdout.toString('latin1').replace('1 .M ', '1 .T '), 'latin1') }
          : result;
      },
    };
    const root = execFileSync('git', ['-C', r.root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const listed = await service(r.root, {
      git: typechange,
      caseInsensitivePaths: false,
      files: { ...workingFilesAdapter, realpath: async () => null },
    }, [`${root}/app.txt`]).list('s1');
    expect(listed.files[0]).toMatchObject({ kind: 'typechange', touchedBySession: true, note: expect.stringMatching(/type changed/) });
  });

  it('treats an empty diff as no hunks', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    writeFileSync(r.file('new.txt'), 'n\n');
    r.git('add', 'app.txt');
    writeFileSync(r.file('app.txt'), 'ONE!\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    const real = createWorkingGitAdapter();
    const emptyDiffs: WorkingGitPort = {
      run: async (cwd, args, options) => (args.includes('-U3')
        ? { code: 0, stdout: Buffer.alloc(0), stderr: '' }
        : real.run(cwd, args, options)),
    };
    const s = service(r.root, { git: emptyDiffs });
    expect(await s.diff('s1', 'app.txt')).toMatchObject({ unstaged: [], staged: [] });
    expect(await s.diff('s1', 'new.txt')).toMatchObject({ unstaged: [] });
  });

  it('reverts several files as one undo and reports unknown undo ids', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'b.txt'), 'b\n'));
    writeFileSync(r.file('app.txt'), 'changed\n');
    writeFileSync(r.file('b.txt'), 'B\n');
    const s = service(r.root);
    await expect(s.undo('s1', 'nothing-yet')).rejects.toBeInstanceOf(NotFoundError);
    const result = await s.files('s1', { paths: ['app.txt', 'b.txt'], action: 'revert' });
    expect(result.undo).toMatchObject({ label: 'Revert 2 files', paths: ['app.txt', 'b.txt'] });
  });

  it('omits the compare link when the remote has no default branch', async () => {
    const remote = repo();
    const local = mkdtempSync(join(tmpdir(), 'wc-nohead-'));
    roots.push(local);
    execFileSync('git', ['clone', '-q', remote.root, local]);
    const git = (...args: string[]) => execFileSync('git', ['-C', local, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('checkout', '-q', '-b', 'topic');
    git('push', '-q', '-u', 'origin', 'topic');
    git('remote', 'set-head', 'origin', '-d');
    git('remote', 'set-url', 'origin', 'https://github.com/o/r');
    expect((await service(local).list('s1')).compare).toBeNull();
  });

  // Session paths with the wrong case only resolve on case-insensitive (Windows) file systems.
  it('matches session-reported paths case-insensitively when the file system is', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'changed\n');
    const root = execFileSync('git', ['-C', r.root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const listed = await service(r.root, {
      caseInsensitivePaths: true,
      files: { ...workingFilesAdapter, realpath: async () => null },
    }, [`${root.toUpperCase()}/APP.TXT`]).list('s1');
    expect(listed.files).toEqual([expect.objectContaining({ path: 'app.txt', touchedBySession: true })]);
  });

  it.runIf(process.platform === 'win32')('keeps the real casing of new files the session reported', async () => {
    const r = repo();
    mkdirSync(r.file('Src'));
    writeFileSync(r.file('Src/NewFile.ts'), 'export {};\n');
    const changes = await service(r.root, {}, [r.file('src/newfile.ts')]).list('s1');
    expect(changes.files.map((file) => [file.path, file.touchedBySession])).toEqual([['Src/NewFile.ts', true]]);
  });

  it('never reverts a file whose backup could not be saved', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    writeFileSync(r.file('new.txt'), 'n\n');
    const real = createWorkingGitAdapter();
    const noBackup: WorkingGitPort = {
      run: async (cwd, args, options) => (args.includes('hash-object') && args.includes('-w')
        ? { code: 1, stdout: Buffer.alloc(0), stderr: 'locked' } : real.run(cwd, args, options)),
    };
    const s = service(r.root, { git: noBackup });
    const diff = await s.diff('s1', 'app.txt');
    await expect(s.hunk('s1', { path: 'app.txt', hunkId: diff.unstaged[0].id, token: diff.token, action: 'revert' })).rejects.toThrow(/Could not save a backup/);
    await expect(s.file('s1', { path: 'new.txt', action: 'revert' })).rejects.toThrow(/Could not save a backup/);
    expect(readFileSync(r.file('app.txt'), 'utf8')).toMatch(/^ONE/);
    expect(existsSync(r.file('new.txt'))).toBe(true);
  });

  it('keeps undo for files reverted before a bulk revert failed, and skips files without changes', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'b.txt'), 'b\n'));
    writeFileSync(r.file('app.txt'), 'changed\n');
    writeFileSync(r.file('b.txt'), 'B\n');
    const real = createWorkingGitAdapter();
    const failSecond: WorkingGitPort = {
      run: async (cwd, args, options) => (args.includes('checkout') && args.includes(':(literal)b.txt')
        ? { code: 1, stdout: Buffer.alloc(0), stderr: 'b is busy' } : real.run(cwd, args, options)),
    };
    const s = service(r.root, { git: failSecond });
    await expect(s.files('s1', { paths: ['app.txt', 'b.txt', 'unchanged.txt'], action: 'revert' })).rejects.toThrow(/b is busy/);
    expect((await s.list('s1')).undo).toEqual([expect.objectContaining({ label: 'Revert app.txt', paths: ['app.txt'] })]);
    await expect(service(r.root, { git: { run: async (cwd, args, options) => (args.includes('add')
      ? { code: 1, stdout: Buffer.alloc(0), stderr: 'add failed' } : real.run(cwd, args, options)) } }).files('s1', { paths: ['b.txt'], action: 'stage' }))
      .rejects.toThrow(/Accepting the files failed/);
    await expect(service(r.root, { git: { run: async (cwd, args, options) => (args.includes('status') && args.includes('--untracked-files=all')
      ? { code: 1, stdout: Buffer.alloc(0), stderr: 'status failed' } : real.run(cwd, args, options)) } }).files('s1', { paths: ['b.txt'], action: 'stage' }))
      .rejects.toThrow(/Reading the file states failed/);
  });

  it('lists every file inside new folders when scanning, so each can be accepted', async () => {
    const r = repo();
    mkdirSync(r.file('feature'));
    writeFileSync(r.file('feature/a.ts'), 'a\n');
    writeFileSync(r.file('feature/b.ts'), 'b\n');
    const s = service(r.root);
    const scanned = await s.list('s1', { scanUntracked: true });
    expect(scanned.files.map((file) => file.path)).toEqual(['feature/a.ts', 'feature/b.ts']);
    await s.files('s1', { paths: scanned.files.map((file) => file.path), action: 'stage' });
    expect(r.git('diff', '--cached', '--name-only').trim().split('\n')).toEqual(['feature/a.ts', 'feature/b.ts']);
  });

  it('falls back to a binary change when a document cannot be read', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'spec.docx'), Buffer.from([0, 1])));
    writeFileSync(r.file('spec.docx'), Buffer.from([0, 2]));
    const s = service(r.root, { documents: { docxText: async () => { throw new Error('corrupt'); } } });
    expect(await s.diff('s1', 'spec.docx')).toMatchObject({ binary: true, document: null });
  });

  it('counts lines repository-wide when very many files changed', async () => {
    const r = repo((_git, root) => {
      for (let index = 0; index < 501; index += 1) writeFileSync(join(root, `f${index}.txt`), 'a\n');
    });
    for (let index = 0; index < 501; index += 1) writeFileSync(r.file(`f${index}.txt`), 'b\n');
    const changes = await service(r.root).list('s1');
    expect(changes.files).toHaveLength(501);
    expect(changes.files[0]).toMatchObject({ additions: 1, deletions: 1 });
  });

  it('previews the pull request: commits since the target branch plus uncommitted and new files', async () => {
    const remote = repo((_git, root) => {
      writeFileSync(join(root, 'old.txt'), 'old\n');
      writeFileSync(join(root, 'keep.txt'), 'keep\n');
    });
    const local = mkdtempSync(join(tmpdir(), 'wc-clone-'));
    roots.push(local);
    execFileSync('git', ['clone', '-q', remote.root, local]);
    const git = (...args: string[]) => execFileSync('git', ['-C', local, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('checkout', '-q', '-b', 'users/me/fix');
    writeFileSync(join(local, 'lib.txt'), 'a\nb\n');
    writeFileSync(join(local, 'logo.bin'), Buffer.from([0, 1, 2]));
    git('rm', '-q', 'old.txt');
    git('add', '-A');
    git('commit', '-q', '--author', 'Dev <d@e>', '-m', 'Add lib');
    writeFileSync(join(local, 'app.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    writeFileSync(join(local, 'notes.md'), '# n\nline');
    writeFileSync(join(local, 'todo.md'), 'a\n');
    writeFileSync(join(local, 'empty.md'), '');
    writeFileSync(join(local, 'blob.dat'), Buffer.from([7, 0, 7]));
    const touched = ['notes.md', 'todo.md', 'empty.md', 'blob.dat', 'app.txt'].map((name) => join(local, name));
    const s = service(local, {}, touched);
    const preview = await s.preview('s1');
    expect(preview).toMatchObject({ branch: 'users/me/fix', base: 'origin/main', commitCount: 1, additions: 6, deletions: 2, truncated: false, compare: null });
    expect(preview.commits).toEqual([expect.objectContaining({ subject: 'Add lib', author: 'Dev' })]);
    expect(preview.files.map((file) => [file.path, file.kind, file.uncommitted, file.touchedBySession, file.additions, file.binary])).toEqual([
      ['app.txt', 'modified', true, true, 1, false],
      ['blob.dat', 'added', true, true, null, true],
      ['empty.md', 'added', true, true, 0, false],
      ['notes.md', 'added', true, true, 2, false],
      ['todo.md', 'added', true, true, 1, false],
      ['lib.txt', 'added', false, false, 2, false],
      ['logo.bin', 'added', false, false, null, true],
      ['old.txt', 'deleted', false, false, 0, false],
    ]);
    expect((await s.previewDiff('s1', 'app.txt')).hunks[0].lines).toContain('+TWO');
    expect((await s.previewDiff('s1', 'lib.txt')).hunks[0].lines).toEqual(['+a', '+b']);
    expect((await s.previewDiff('s1', 'notes.md')).hunks[0].lines).toContain('+# n');
    expect(await s.previewDiff('s1', 'keep.txt')).toEqual({ path: 'keep.txt', hunks: [], binary: false, tooLarge: false, document: null });
    expect(await s.previewDiff('s1', 'logo.bin')).toMatchObject({ binary: true, hunks: [] });
    git('push', '-q', '-u', 'origin', 'users/me/fix');
    expect((await service(local, {}, touched).preview('s1')).base).toBe('origin/main');
    const small = service(local, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxDiffBytes: 10, maxFiles: 2 } }, touched);
    expect(await small.previewDiff('s1', 'app.txt')).toMatchObject({ tooLarge: true, hunks: [] });
    const truncated = await small.preview('s1');
    expect(truncated).toMatchObject({ truncated: true });
    expect(truncated.files.find((file) => file.path === 'notes.md')?.additions ?? null).toBeNull();
  });

  it('previews against HEAD without a target branch and against the empty tree before the first commit', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'changed\n');
    const s = service(r.root);
    expect(await s.preview('s1')).toMatchObject({ base: null, mergeBase: null, commits: [], commitCount: 0, files: [expect.objectContaining({ path: 'app.txt', uncommitted: true })] });
    expect(await s.preview('s1')).toMatchObject({ base: null });
    expect((await s.previewDiff('s1', 'app.txt')).hunks).toHaveLength(1);
    const empty = mkdtempSync(join(tmpdir(), 'wc-empty-'));
    roots.push(empty);
    execFileSync('git', ['init', '-q', '-b', 'main', empty]);
    writeFileSync(join(empty, 'first.txt'), 'x\n');
    execFileSync('git', ['-C', empty, 'add', 'first.txt']);
    expect((await service(empty).preview('s1')).files.map((file) => [file.path, file.kind])).toEqual([['first.txt', 'added']]);
    expect((await service(empty).previewDiff('s1', 'first.txt')).hunks[0].lines).toEqual(['+x']);
  });

  it('reports preview failures and tolerates missing counts or vanished files', async () => {
    const r = repo();
    writeFileSync(r.file('app.txt'), 'changed\n');
    writeFileSync(r.file('new.txt'), 'n\n');
    const real = createWorkingGitAdapter();
    const failing = (match: (args: string[]) => boolean): WorkingGitPort => ({
      run: async (cwd, args, options) => (match(args) ? { code: 1, stdout: Buffer.alloc(0), stderr: 'boom' } : real.run(cwd, args, options)),
    });
    await expect(service(r.root, { git: failing((args) => args.includes('--name-status')) }).preview('s1')).rejects.toThrow(/Reading the pull request preview failed: boom/);
    await expect(service(r.root, { git: failing((args) => args.includes('-U3') && !args.includes('--no-index')) }).previewDiff('s1', 'app.txt')).rejects.toThrow(/Reading the diff failed/);
    const noCounts = await service(r.root, { git: failing((args) => args.includes('--numstat')), files: { ...workingFilesAdapter, read: async () => null } }, [r.file('new.txt')]).preview('s1');
    expect(noCounts.files.map((file) => [file.path, file.additions, file.binary])).toEqual([['new.txt', null, false], ['app.txt', null, false]]);
    await expect(service(r.root).previewDiff('s1', '../x')).rejects.toThrow(ValidationError);
  });
  it('splits the pull request preview into per-file patches for analysis', async () => {
    const r = repo((_git, root) => writeFileSync(join(root, 'gone.txt'), 'bye\n'));
    writeFileSync(r.file('app.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    rmSync(r.file('gone.txt'));
    writeFileSync(r.file('big.txt'), `${'x'.repeat(100)}\n`.repeat(500));
    r.git('add', 'big.txt');
    writeFileSync(r.file('notes.md'), '# notes\n');
    writeFileSync(r.file('pic.bin'), Buffer.from([0, 1, 2]));
    const touched = [r.file('notes.md'), r.file('pic.bin')];
    const result = await service(r.root, {}, touched).previewEntries('s1');
    expect(result).toMatchObject({ branch: 'main', base: null });
    const byPath = new Map(result.entries.map((entry) => [entry.path, entry]));
    expect([...byPath.keys()].sort()).toEqual(['app.txt', 'big.txt', 'gone.txt', 'notes.md', 'pic.bin']);
    expect(byPath.get('app.txt')).toMatchObject({ status: 'modified', patch: expect.stringContaining('+TWO') });
    expect(byPath.get('gone.txt')).toMatchObject({ status: 'deleted', patch: expect.stringContaining('-bye') });
    expect(byPath.get('notes.md')).toMatchObject({ status: 'added', patch: expect.stringContaining('+# notes') });
    expect(byPath.get('pic.bin')!.patch).toMatch(/Binary|pic\.bin/);
    expect(byPath.get('big.txt')!.patch).toMatch(/diff truncated\)$/);

    const small = service(r.root, { config: { ...workingChangesDefaults, statusCacheMs: 0, maxDiffBytes: 10 } }, touched);
    const trimmed = await small.previewEntries('s1');
    expect(trimmed.entries.find((entry) => entry.path === 'app.txt')!.patch).toBe('');
    expect(trimmed.entries.find((entry) => entry.path === 'notes.md')!.patch).toBe('');

    const real = createWorkingGitAdapter();
    const failing = (match: (args: string[]) => boolean): WorkingGitPort => ({
      run: async (cwd, args, options) => (match(args) ? { code: 2, stdout: Buffer.alloc(0), stderr: 'broken' } : real.run(cwd, args, options)),
    });
    await expect(service(r.root, { git: failing((args) => args.includes('--name-status')) }).previewEntries('s1')).rejects.toThrow(/Reading the pull request diff failed/);
    const degraded = await service(r.root, { git: failing((args) => args.includes('-U3')) }, touched).previewEntries('s1');
    expect(degraded.entries.every((entry) => entry.patch === '')).toBe(true);
  });});
