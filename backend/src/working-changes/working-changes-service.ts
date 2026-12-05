import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { ConflictError, NotFoundError, ValidationError } from '../kernel/error-types.js';
import { compareLink, type CompareLink } from './compare-link.js';
import { classifyCategory } from '../pr-review/pr-review-parser.js';
import { parseGitDiff, singleHunkPatch, utf8, type DiffHunk, type ParsedFileDiff } from './diff-parse.js';
import { parseNameStatus, parseNumstat, parsePorcelainV2, type ChangeKind, type ParsedStatus, type StatusEntry } from './status-parse.js';
import type {
  ActionResult,
  FileActions,
  HunkView,
  PreviewCommit,
  PreviewEntries,
  PreviewFileContent,
  SessionFileList,
  PreviewEntry,
  PreviewFile,
  PreviewFileDiff,
  PullRequestPreview,
  UndoEntry,
  WorkingChangeFile,
  WorkingChanges,
  WorkingChangesDeps,
  WorkingChangesService,
  WorkingFileDiff,
} from './working-changes-contract.js';

/** Pinned so a user's diff/colour/quoting config can never corrupt a patch. */
const GIT_CONFIG = [
  '-c', 'core.quotepath=false',
  '-c', 'color.ui=false',
  '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false',
  '-c', 'diff.relative=false',
  '-c', 'core.safecrlf=false',
];
const DIFF_ARGS = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3'];
const DOCUMENT_EXTENSIONS = /\.docx$/i;
/** Files previewed from their bytes (images) rather than their text. */
const BINARY_PREVIEW_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|ico)$/i;
const MISSING = 'missing';
const MAX_SESSION_CANDIDATES = 200;
const COMPARE_CACHE_MS = 60_000;
/** Beyond this many changed paths, counting runs repository-wide instead of per path. */
const MAX_NUMSTAT_PATHS = 500;
/** Paths per bulk git invocation, well inside Windows command-line limits. */
const BULK_CHUNK = 100;
/** Git's well-known empty tree: the base for a repository with no commits yet. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_PREVIEW_COMMITS = 100;
/** A per-file patch handed to analysis is cut at this many characters. */
const MAX_PATCH_CHARS = 40_000;
/** The whole preview diff may be this many times maxDiffBytes before patches are dropped. */
const PREVIEW_PATCH_BUDGET_FACTOR = 8;

interface StoredUndo extends UndoEntry {
  files: { path: string; blob: string | null; after: string }[];
}

interface Checkout {
  root: string;
  /**
   * Paths the session reported touching: case-folded key → repository-relative
   * path with its real casing (git pathspecs are case-sensitive even on Windows).
   */
  touched: Map<string, string>;
}

const latin1 = (buffer: Buffer) => buffer.toString('latin1');
const literal = (path: string) => `:(literal)${path}`;

export function createWorkingChangesService(deps: WorkingChangesDeps): WorkingChangesService {
  const { config } = deps;
  const writeQueues = new Map<string, Promise<unknown>>();
  const statusCache = new Map<string, { at: number; value: Promise<ParsedStatus> }>();
  const compareCache = new Map<string, { at: number; value: CompareLink | null }>();
  const previewBaseCache = new Map<string, { at: number; value: { base: string | null; mergeBase: string | null } }>();
  const undoByRoot = new Map<string, StoredUndo[]>();
  const fold = (path: string) => (deps.caseInsensitivePaths ? path.toLowerCase() : path);

  async function git(root: string, args: string[], options: { stdin?: Buffer; write?: boolean; timeoutMs?: number } = {}) {
    return deps.git.run(root, [...GIT_CONFIG, ...args], { timeoutMs: config.gitTimeoutMs, ...options });
  }

  function failure(action: string, stderr: string): never {
    throw new ValidationError(`${action} failed: ${stderr.trim() || 'git reported an error'}`);
  }

  /** Runs a write, retrying while another git command holds index.lock. */
  async function writeGit(root: string, args: string[], options: { stdin?: Buffer; timeoutMs?: number } = {}, attempt = 0): Promise<Awaited<ReturnType<typeof git>>> {
    const result = await git(root, args, { ...options, write: true });
    if (result.code === 0 || !/index\.lock/.test(result.stderr)) return result;
    if (attempt >= config.lockRetries) {
      throw new ConflictError('Another git command is using this checkout (index.lock). Try again in a moment.');
    }
    await deps.sleep(200 * 2 ** attempt);
    return writeGit(root, args, options, attempt + 1);
  }

  /** Serialises every write in one checkout, independent of reads. */
  function serialize<T>(root: string, action: () => Promise<T>): Promise<T> {
    const previous = writeQueues.get(root) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    writeQueues.set(root, next);
    void next.catch(() => undefined).finally(() => {
      if (writeQueues.get(root) === next) writeQueues.delete(root);
    });
    return next;
  }

  async function resolveCheckout(sessionId: string): Promise<Checkout> {
    const checkout = await deps.checkout(sessionId);
    if (!checkout) throw new NotFoundError('This session has no repository checkout to review.');
    const top = await deps.git.run(checkout.cwd, ['rev-parse', '--show-toplevel'], { timeoutMs: config.gitTimeoutMs });
    if (top.code !== 0) throw new ValidationError('The session folder is not inside a git repository.');
    const root = utf8(latin1(top.stdout)).trim();
    // Git reports long paths; session paths may use 8.3 short names or links.
    const canonicalRoot = (await deps.files.realpath(root)) ?? root;
    const touched = new Map<string, string>();
    await Promise.all(checkout.touched.map(async (absolute) => {
      const canonical = (await deps.files.realpath(absolute)) ?? absolute;
      const relative = relativeTo(canonicalRoot, canonical) ?? relativeTo(root, absolute);
      if (relative) touched.set(fold(relative), relative);
    }));
    return { root, touched };
  }

  function relativeTo(root: string, absolute: string): string | null {
    const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
    const target = absolute.replace(/\\/g, '/');
    if (fold(target).startsWith(`${fold(base)}/`)) return target.slice(base.length + 1);
    return null;
  }

  function validatePath(path: unknown): string {
    if (typeof path !== 'string' || !path || path.includes('\0')) throw new ValidationError('A file path is required.');
    const normalized = path.replace(/\\/g, '/');
    if (/^[a-zA-Z]:/.test(normalized) || normalized.startsWith('/') || normalized.split('/').includes('..')) {
      throw new ValidationError('Paths must be relative to the repository root.');
    }
    return normalized;
  }

  async function assertInsideRoot(root: string, path: string) {
    const [realRoot, realFile] = await Promise.all([
      deps.files.realpath(root),
      deps.files.realpath(posix.join(root.replace(/\\/g, '/'), path)),
    ]);
    if (!realRoot || !realFile) return;
    const relative = relativeTo(realRoot, realFile);
    if (relative === null) throw new ValidationError('This path resolves outside the repository (symbolic link or junction).');
  }

  function statusFor(root: string, scanUntracked: boolean, fresh = false): Promise<ParsedStatus> {
    const key = `${root}\0${scanUntracked}`;
    const cached = statusCache.get(key);
    const now = deps.now().getTime();
    if (!fresh && cached && now - cached.at <= config.statusCacheMs) return cached.value;
    const value = (async () => {
      const result = await git(root, [
        'status', '--porcelain=v2', '-z', '--branch', '--no-renames',
        `--untracked-files=${scanUntracked ? 'all' : 'no'}`,
      ]);
      if (result.code !== 0) failure('Reading changes', result.stderr);
      return parsePorcelainV2(latin1(result.stdout));
    })();
    statusCache.set(key, { at: now, value });
    value.catch(() => {
      if (statusCache.get(key)?.value === value) statusCache.delete(key);
    });
    return value;
  }

  function invalidate(root: string) {
    for (const key of statusCache.keys()) if (key.startsWith(`${root}\0`)) statusCache.delete(key);
  }

  /** Untracked files the session itself reported, without scanning the whole repository. */
  async function sessionUntracked(root: string, checkout: Checkout, known: Set<string>): Promise<StatusEntry[]> {
    const candidates = [...checkout.touched].filter(([key]) => !known.has(key)).map(([, path]) => path).slice(0, MAX_SESSION_CANDIDATES);
    if (candidates.length === 0) return [];
    const result = await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...candidates.map(literal)]);
    if (result.code !== 0) return [];
    return latin1(result.stdout).split('\0').filter(Boolean)
      .map((path) => ({ path: utf8(path), kind: 'untracked' as const, staged: false, unstaged: true }));
  }

  /** The state of one path, read fresh with an exact pathspec (fast even in huge repos). */
  async function entryFor(root: string, path: string): Promise<StatusEntry> {
    const result = await git(root, ['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--', literal(path)]);
    if (result.code !== 0) failure('Reading the file state', result.stderr);
    const entry = parsePorcelainV2(latin1(result.stdout)).entries.find((item) => fold(item.path) === fold(path));
    if (!entry) throw new NotFoundError(`${path} has no changes to review. Refresh the list.`);
    return entry;
  }

  function actionsFor(entry: StatusEntry, binary: boolean): { actions: FileActions; note: string | null } {
    if (entry.kind === 'conflicted') {
      return { actions: { hunks: false, stage: false, unstage: false, revert: false }, note: 'Resolve this merge conflict in the terminal first.' };
    }
    if (entry.kind === 'submodule') {
      return { actions: { hunks: false, stage: false, unstage: false, revert: false }, note: 'Submodule changes are view-only here. Update the submodule from the terminal.' };
    }
    const lineLevel = !binary && (entry.kind === 'modified' || entry.kind === 'added');
    return {
      actions: { hunks: lineLevel, stage: entry.unstaged, unstage: entry.staged, revert: entry.unstaged },
      note: binary ? 'Binary file: accept or revert the whole file.'
        : entry.kind === 'untracked' ? 'New file: accept adds it, revert deletes it (undo available).'
        : entry.kind === 'deleted' ? 'Deleted file: accept stages the deletion, revert restores it.'
        : entry.kind === 'typechange' ? 'File type changed: accept or revert the whole file.'
        : null,
    };
  }

  async function compareFor(root: string, status: ParsedStatus): Promise<CompareLink | null> {
    const { branch, upstream, ahead } = status.branch;
    if (!branch || !upstream || ahead !== 0) return null;
    const cacheKey = `${root}\0${branch}\0${upstream}`;
    const cached = compareCache.get(cacheKey);
    const now = deps.now().getTime();
    if (cached && now - cached.at <= COMPARE_CACHE_MS) return cached.value;
    const [remote, base] = await Promise.all([
      git(root, ['remote', 'get-url', upstream.split('/')[0]]),
      git(root, ['symbolic-ref', '--short', `refs/remotes/${upstream.split('/')[0]}/HEAD`]),
    ]);
    const baseBranch = base.code === 0 ? utf8(latin1(base.stdout)).trim().replace(/^[^/]+\//, '') : null;
    const value = remote.code === 0 && baseBranch && baseBranch !== branch
      ? compareLink(utf8(latin1(remote.stdout)).trim(), baseBranch, branch)
      : null;
    compareCache.set(cacheKey, { at: now, value });
    return value;
  }

  function publicUndo(root: string): UndoEntry[] {
    return (undoByRoot.get(root) ?? []).map(({ id, label, at, paths }) => ({ id, label, at, paths })).reverse();
  }

  async function list(sessionId: string, options: { scanUntracked?: boolean } = {}): Promise<WorkingChanges> {
    const checkout = await resolveCheckout(sessionId);
    const { root } = checkout;
    const scan = options.scanUntracked === true;
    const status = await statusFor(root, scan);
    // Counting only the changed paths avoids re-scanning a large repository's index.
    const tracked = status.entries.filter((entry) => entry.kind !== 'untracked').map((entry) => literal(entry.path));
    const numstat = (cached: boolean) => (tracked.length === 0
      ? Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: '' })
      : git(root, ['diff', ...(cached ? ['--cached'] : []), '--numstat', '-z', '--no-renames', '--', ...(tracked.length <= MAX_NUMSTAT_PATHS ? tracked : [])]));
    const [unstagedStats, stagedStats] = await Promise.all([numstat(false), numstat(true)]);
    const entries = [...status.entries];
    if (!scan) {
      const known = new Set(entries.map((entry) => fold(entry.path)));
      entries.push(...await sessionUntracked(root, checkout, known));
    }
    const unstaged = parseNumstat(unstagedStats.code === 0 ? latin1(unstagedStats.stdout) : '');
    const staged = parseNumstat(stagedStats.code === 0 ? latin1(stagedStats.stdout) : '');
    const files = entries.map((entry): WorkingChangeFile => {
      const counts = [unstaged.get(entry.path), staged.get(entry.path)].filter((value) => value !== undefined);
      const binary = counts.some((value) => value!.additions === null);
      const known = counts.length > 0 && !binary;
      const sum = (key: 'additions' | 'deletions') => (known ? counts.reduce((total, value) => total + value![key]!, 0) : null);
      return {
        path: entry.path,
        kind: entry.kind,
        staged: entry.staged,
        unstaged: entry.unstaged,
        additions: sum('additions'),
        deletions: sum('deletions'),
        binary,
        touchedBySession: checkout.touched.has(fold(entry.path)),
        ...actionsFor(entry, binary),
      };
    });
    files.sort((left, right) => Number(right.touchedBySession) - Number(left.touchedBySession) || left.path.localeCompare(right.path));
    return {
      root,
      ...status.branch,
      files: files.slice(0, config.maxFiles),
      truncated: files.length > config.maxFiles,
      untrackedScanned: scan,
      compare: await compareFor(root, status),
      undo: publicUndo(root),
    };
  }

  async function contentHash(root: string, path: string, write = false): Promise<string> {
    const result = await git(root, ['hash-object', ...(write ? ['-w'] : []), '--no-filters', '--', path], write ? { write: true } : {});
    return result.code === 0 ? latin1(result.stdout).trim() : MISSING;
  }

  async function tokenFor(root: string, path: string): Promise<string> {
    const [content, index] = await Promise.all([
      contentHash(root, path),
      git(root, ['ls-files', '-s', '-z', '--', literal(path)]),
    ]);
    return createHash('sha256').update(`${content}\n${latin1(index.stdout)}`).digest('hex').slice(0, 24);
  }

  async function assertToken(root: string, path: string, token: string | undefined) {
    if (token !== undefined && token !== await tokenFor(root, path)) {
      throw new ConflictError(`${path} changed since you opened it (the CLI may still be editing). Review the refreshed diff.`);
    }
  }

  async function parsedDiff(root: string, path: string, cached: boolean): Promise<{ file: ParsedFileDiff | null; tooLarge: boolean }> {
    const result = await git(root, [...DIFF_ARGS, ...(cached ? ['--cached'] : []), '--', literal(path)]);
    if (result.code !== 0) failure('Reading the diff', result.stderr);
    if (result.stdout.length > config.maxDiffBytes) return { file: null, tooLarge: true };
    return { file: parseGitDiff(latin1(result.stdout))[0] ?? null, tooLarge: false };
  }

  async function untrackedDiff(root: string, path: string): Promise<{ file: ParsedFileDiff | null; tooLarge: boolean }> {
    const result = await git(root, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '-U3', '--', '/dev/null', path]);
    if (result.code > 1) failure('Reading the new file', result.stderr);
    if (result.stdout.length > config.maxDiffBytes) return { file: null, tooLarge: true };
    return { file: parseGitDiff(latin1(result.stdout))[0] ?? null, tooLarge: false };
  }

  const toView = (hunk: DiffHunk): HunkView => ({
    id: hunk.id,
    header: utf8(hunk.header),
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: hunk.lines.map((line) => utf8(line).replace(/\r$/, '')),
  });

  /** A Word document's text at `beforeRef` (null: it did not exist) and in the working tree. */
  async function documentText(root: string, path: string, beforeRef: string | null, deleted: boolean): Promise<WorkingFileDiff['document']> {
    if (!deps.documents || !DOCUMENT_EXTENSIONS.test(path)) return null;
    const head = beforeRef ? await git(root, ['cat-file', 'blob', `${beforeRef}:${path}`]) : null;
    const before = head && head.code === 0 ? head.stdout : null;
    const after = deleted ? null : await deps.files.read(posix.join(root, path));
    if ((before?.length ?? 0) > config.maxDocumentBytes || (after?.length ?? 0) > config.maxDocumentBytes) return null;
    const text = async (data: Buffer | null) => (data ? deps.documents!.docxText(data) : '');
    try {
      return { format: 'docx', before: await text(before), after: await text(after) };
    } catch {
      return null; // An unreadable document falls back to a whole-file binary change.
    }
  }

  async function diffFor(root: string, path: string): Promise<WorkingFileDiff> {
    const entry = await entryFor(root, path);
    const [token, unstaged, staged] = await Promise.all([
      tokenFor(root, path),
      entry.kind === 'untracked' ? untrackedDiff(root, path) : entry.unstaged ? parsedDiff(root, path, false) : Promise.resolve({ file: null, tooLarge: false }),
      entry.staged ? parsedDiff(root, path, true) : Promise.resolve({ file: null, tooLarge: false }),
    ]);
    const binary = Boolean(unstaged.file?.binary || staged.file?.binary);
    const { actions, note } = actionsFor(entry, binary);
    const document = binary
      ? await documentText(root, path, entry.kind === 'untracked' || entry.kind === 'added' ? null : 'HEAD', entry.kind === 'deleted')
      : null;
    return {
      path,
      kind: entry.kind,
      token,
      unstaged: (unstaged.file?.hunks ?? []).map(toView),
      staged: (staged.file?.hunks ?? []).map(toView),
      binary,
      tooLarge: unstaged.tooLarge || staged.tooLarge,
      document,
      actions: { ...actions, hunks: actions.hunks && !unstaged.tooLarge && !staged.tooLarge },
      note: document ? 'Document: showing extracted text; accept or revert the whole file.' : note,
    };
  }

  async function diff(sessionId: string, rawPath: string): Promise<WorkingFileDiff> {
    const path = validatePath(rawPath);
    const { root } = await resolveCheckout(sessionId);
    await assertInsideRoot(root, path);
    return diffFor(root, path);
  }

  function remember(root: string, label: string, files: StoredUndo['files']): UndoEntry {
    const entry: StoredUndo = { id: deps.id(), label, at: deps.now().toISOString(), paths: files.map((file) => file.path), files };
    const entries = [...(undoByRoot.get(root) ?? []), entry].slice(-config.maxUndoEntries);
    undoByRoot.set(root, entries);
    return { id: entry.id, label: entry.label, at: entry.at, paths: entry.paths };
  }

  async function applyPatch(root: string, patch: Buffer, flags: string[], label: string) {
    const check = await writeGit(root, ['apply', '--check', '--recount', '--whitespace=nowarn', ...flags, '-'], { stdin: patch });
    if (check.code !== 0) {
      throw new ConflictError(`${label} no longer applies cleanly (the file changed). Review the refreshed diff.`);
    }
    const applied = await writeGit(root, ['apply', '--recount', '--whitespace=nowarn', ...flags, '-'], { stdin: patch });
    if (applied.code !== 0) failure(label, applied.stderr);
  }

  async function hunk(sessionId: string, input: { path: string; hunkId: string; token: string; action: 'stage' | 'unstage' | 'revert' }): Promise<ActionResult> {
    const path = validatePath(input.path);
    if (!['stage', 'unstage', 'revert'].includes(input.action)) throw new ValidationError('Unknown hunk action.');
    const { root } = await resolveCheckout(sessionId);
    await assertInsideRoot(root, path);
    return serialize(root, async () => {
      const entry = await entryFor(root, path);
      if (!actionsFor(entry, false).actions.hunks) throw new ValidationError('This file supports whole-file actions only.');
      await assertToken(root, path, input.token);
      const { file } = await parsedDiff(root, path, input.action === 'unstage');
      const target = file?.hunks.find((item) => item.id === input.hunkId);
      if (!file || file.binary || !target) {
        throw new ConflictError('That change is no longer in the diff. Review the refreshed diff.');
      }
      const patch = Buffer.from(singleHunkPatch(file, target), 'latin1');
      let undo: UndoEntry | null = null;
      if (input.action === 'revert') {
        const blob = await backup(root, path);
        await applyPatch(root, patch, ['-R'], 'Reverting the change');
        undo = remember(root, `Revert change in ${path}`, [{ path, blob, after: await contentHash(root, path) }]);
      } else {
        await applyPatch(root, patch, input.action === 'stage' ? ['--cached'] : ['--cached', '-R'], input.action === 'stage' ? 'Accepting the change' : 'Unstaging the change');
      }
      invalidate(root);
      return { diff: await diffFor(root, path).catch(() => emptyDiff(path, entry.kind)), undo };
    });
  }

  function emptyDiff(path: string, kind: ChangeKind): WorkingFileDiff {
    return {
      path, kind, token: '', unstaged: [], staged: [], binary: false, tooLarge: false, document: null,
      actions: { hunks: false, stage: false, unstage: false, revert: false }, note: 'No remaining changes in this file.',
    };
  }

  /** Reverts one file's unstaged changes, returning its undo record. */
  async function revertOne(root: string, entry: StatusEntry): Promise<StoredUndo['files'][number]> {
    const blob = entry.kind === 'deleted' ? MISSING : await backup(root, entry.path);
    if (entry.kind === 'untracked') {
      await deps.files.remove(posix.join(root, entry.path));
    } else {
      const restored = await writeGit(root, ['checkout', '--', literal(entry.path)]);
      if (restored.code !== 0) failure(`Reverting ${entry.path}`, restored.stderr);
    }
    return { path: entry.path, blob: blob === MISSING ? null : blob, after: await contentHash(root, entry.path) };
  }

  /** Saves the file's current bytes for undo; a file that could not be saved is never touched. */
  async function backup(root: string, path: string): Promise<string> {
    const blob = await contentHash(root, path, true);
    if (blob === MISSING) throw new ValidationError(`Could not save a backup of ${path} (it may be locked or unreadable), so it was not reverted.`);
    return blob;
  }

  async function stageOne(root: string, path: string) {
    const added = await writeGit(root, ['add', '-A', '--', literal(path)]);
    if (added.code !== 0) failure(`Accepting ${path}`, added.stderr);
  }

  async function unstageOne(root: string, path: string) {
    const head = await git(root, ['rev-parse', '-q', '--verify', 'HEAD']);
    const args = head.code === 0 ? ['reset', '-q', 'HEAD', '--', literal(path)] : ['rm', '--cached', '-q', '--', literal(path)];
    const result = await writeGit(root, args);
    if (result.code !== 0) failure(`Unstaging ${path}`, result.stderr);
  }

  async function file(sessionId: string, input: { path: string; token?: string; action: 'stage' | 'unstage' | 'revert' }): Promise<ActionResult> {
    const path = validatePath(input.path);
    if (!['stage', 'unstage', 'revert'].includes(input.action)) throw new ValidationError('Unknown file action.');
    const { root } = await resolveCheckout(sessionId);
    await assertInsideRoot(root, path);
    return serialize(root, async () => {
      const entry = await entryFor(root, path);
      const { actions } = actionsFor(entry, false);
      if (!actions[input.action]) throw new ValidationError(`${path} cannot be ${input.action === 'stage' ? 'accepted' : input.action === 'unstage' ? 'unstaged' : 'reverted'} right now.`);
      await assertToken(root, path, input.token);
      let undo: UndoEntry | null = null;
      if (input.action === 'stage') await stageOne(root, path);
      else if (input.action === 'unstage') await unstageOne(root, path);
      else undo = remember(root, `Revert ${path}`, [await revertOne(root, entry)]);
      invalidate(root);
      return { diff: await diffFor(root, path).catch(() => emptyDiff(path, entry.kind)), undo };
    });
  }

  async function files(sessionId: string, input: { paths: string[]; action: 'stage' | 'revert' }): Promise<{ undo: UndoEntry | null }> {
    if (!Array.isArray(input.paths) || input.paths.length === 0) throw new ValidationError('Choose at least one file.');
    if (input.action !== 'stage' && input.action !== 'revert') throw new ValidationError('Unknown file action.');
    const paths = [...new Set(input.paths.map(validatePath))];
    const { root } = await resolveCheckout(sessionId);
    for (const path of paths) await assertInsideRoot(root, path);
    return serialize(root, async () => {
      // One status read for every path; files that no longer have changes are skipped.
      const state = await git(root, ['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--', ...paths.map(literal)]);
      if (state.code !== 0) failure('Reading the file states', state.stderr);
      const wanted = new Set(paths.map(fold));
      const eligible = parsePorcelainV2(latin1(state.stdout)).entries
        .filter((entry) => wanted.has(fold(entry.path)) && actionsFor(entry, false).actions[input.action]);
      const reverted: StoredUndo['files'] = [];
      const record = () => (reverted.length > 0
        ? remember(root, reverted.length === 1 ? `Revert ${reverted[0].path}` : `Revert ${reverted.length} files`, reverted)
        : null);
      try {
        if (input.action === 'stage') {
          for (let index = 0; index < eligible.length; index += BULK_CHUNK) {
            const added = await writeGit(root, ['add', '-A', '--', ...eligible.slice(index, index + BULK_CHUNK).map((entry) => literal(entry.path))]);
            if (added.code !== 0) failure('Accepting the files', added.stderr);
          }
        } else {
          for (const entry of eligible) reverted.push(await revertOne(root, entry));
        }
      } catch (error) {
        // Files already reverted stay undoable even though a later one failed.
        record();
        invalidate(root);
        throw error;
      }
      invalidate(root);
      return { undo: record() };
    });
  }

  async function undo(sessionId: string, undoId: string): Promise<{ restored: string[] }> {
    const { root } = await resolveCheckout(sessionId);
    return serialize(root, async () => {
      const entries = undoByRoot.get(root) ?? [];
      const entry = entries.find((item) => item.id === undoId);
      if (!entry) throw new NotFoundError('That undo is no longer available.');
      for (const saved of entry.files) {
        if (await contentHash(root, saved.path) !== saved.after) {
          throw new ConflictError(`${saved.path} changed after it was reverted, so undo would overwrite newer work.`);
        }
      }
      for (const saved of entry.files) {
        const target = posix.join(root, saved.path);
        if (saved.blob === null) {
          await deps.files.remove(target);
          continue;
        }
        const content = await git(root, ['cat-file', 'blob', saved.blob]);
        if (content.code !== 0) failure(`Restoring ${saved.path}`, content.stderr);
        await deps.files.write(target, content.stdout);
      }
      undoByRoot.set(root, entries.filter((item) => item !== entry));
      invalidate(root);
      return { restored: entry.paths };
    });
  }

  async function commit(sessionId: string, input: { message: string }): Promise<{ commit: string; files: number }> {
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) throw new ValidationError('Write a commit message.');
    if (message.length > 10_000) throw new ValidationError('The commit message is too long.');
    const { root } = await resolveCheckout(sessionId);
    return serialize(root, async () => {
      const status = await statusFor(root, false, true);
      const staged = status.entries.filter((entry) => entry.staged).length;
      if (staged === 0) throw new ValidationError('Accept at least one change before committing.');
      const result = await writeGit(root, ['commit', '-q', '-F', '-'], {
        stdin: Buffer.from(message, 'utf8'),
        timeoutMs: config.commitTimeoutMs,
      });
      if (result.code !== 0) {
        if (/tell me who you are|user\.(name|email)/i.test(result.stderr)) {
          throw new ValidationError('Set your git identity first: git config --global user.name "Your Name" and user.email.');
        }
        failure('Committing', result.stderr);
      }
      const head = await git(root, ['rev-parse', 'HEAD']);
      invalidate(root);
      return { commit: latin1(head.stdout).trim(), files: staged };
    });
  }

  async function previewBase(root: string, status: ParsedStatus): Promise<{ base: string | null; mergeBase: string | null }> {
    const cacheKey = `${root}\0${status.branch.branch}\0${status.branch.head}`;
    const cached = previewBaseCache.get(cacheKey);
    const now = deps.now().getTime();
    if (cached && now - cached.at <= COMPARE_CACHE_MS) return cached.value;
    const remote = status.branch.upstream?.split('/')[0] ?? 'origin';
    const head = await git(root, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
    const candidates = [
      ...(head.code === 0 ? [utf8(latin1(head.stdout)).trim()] : []),
      `${remote}/main`, `${remote}/master`, 'main', 'master',
    ];
    let value: { base: string | null; mergeBase: string | null } = { base: null, mergeBase: null };
    for (const candidate of new Set(candidates)) {
      // A local branch is not its own pull request target.
      if (candidate === status.branch.branch) continue;
      const mergeBase = await git(root, ['merge-base', 'HEAD', candidate]);
      if (mergeBase.code === 0) {
        value = { base: candidate, mergeBase: latin1(mergeBase.stdout).trim() };
        break;
      }
    }
    previewBaseCache.set(cacheKey, { at: now, value });
    return value;
  }

  /** Line counts for a new file; binary when it contains a NUL byte. */
  async function newFileStats(root: string, path: string): Promise<{ additions: number | null; binary: boolean }> {
    const data = await deps.files.read(posix.join(root, path));
    if (!data || data.length > config.maxDiffBytes) return { additions: null, binary: false };
    if (data.includes(0)) return { additions: null, binary: true };
    const text = data.toString('latin1');
    return { additions: text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0), binary: false };
  }

  async function preview(sessionId: string): Promise<PullRequestPreview> {
    const checkout = await resolveCheckout(sessionId);
    const { root } = checkout;
    const status = await statusFor(root, false);
    const { base, mergeBase } = await previewBase(root, status);
    const from = previewFrom(status, mergeBase);
    const none = Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: '' });
    const [names, stats, log, count] = await Promise.all([
      git(root, ['diff', '--name-status', '-z', '--no-renames', from]),
      git(root, ['diff', '--numstat', '-z', '--no-renames', from]),
      mergeBase ? git(root, ['log', '--no-color', '-z', `--max-count=${MAX_PREVIEW_COMMITS}`, '--format=%H%x1f%an%x1f%aI%x1f%s', `${mergeBase}..HEAD`]) : none,
      mergeBase ? git(root, ['rev-list', '--count', `${mergeBase}..HEAD`]) : none,
    ]);
    if (names.code !== 0) failure('Reading the pull request preview', names.stderr);
    const kinds = parseNameStatus(latin1(names.stdout));
    const counts = parseNumstat(stats.code === 0 ? latin1(stats.stdout) : '');
    const uncommitted = new Set(status.entries.map((entry) => fold(entry.path)));
    const files: PreviewFile[] = [...kinds].map(([path, kind]) => {
      const stat = counts.get(path);
      return {
        path,
        kind,
        additions: stat?.additions ?? null,
        deletions: stat?.deletions ?? null,
        binary: stat !== undefined && stat.additions === null,
        uncommitted: uncommitted.has(fold(path)),
        touchedBySession: checkout.touched.has(fold(path)),
        test: classifyCategory(path) === 'test',
      };
    });
    const added = await sessionUntracked(root, checkout, new Set([...kinds.keys()].map(fold)));
    for (const entry of added) {
      const stat = await newFileStats(root, entry.path);
      files.push({ path: entry.path, kind: 'added', additions: stat.additions, deletions: stat.binary ? null : 0, binary: stat.binary, uncommitted: true, touchedBySession: true, test: classifyCategory(entry.path) === 'test' });
    }
    files.sort((left, right) => Number(right.touchedBySession) - Number(left.touchedBySession) || left.path.localeCompare(right.path));
    const commits = latin1(log.stdout).split('\0').filter(Boolean).map((record): PreviewCommit => {
      const [sha, author, at, subject] = record.replace(/^\n/, '').split('\x1f');
      return { sha, author: utf8(author), at, subject: utf8(subject) };
    });
    const total = (key: 'additions' | 'deletions') => files.reduce((sum, file) => sum + (file[key] ?? 0), 0);
    return {
      root,
      branch: status.branch.branch,
      base,
      mergeBase,
      commits,
      commitCount: Number(latin1(count.stdout).trim()) || commits.length,
      files: files.slice(0, config.maxFiles),
      truncated: files.length > config.maxFiles,
      additions: total('additions'),
      deletions: total('deletions'),
      compare: await compareFor(root, status),
    };
  }

  async function previewDiff(sessionId: string, rawPath: string): Promise<PreviewFileDiff> {
    const path = validatePath(rawPath);
    const { root } = await resolveCheckout(sessionId);
    await assertInsideRoot(root, path);
    const status = await statusFor(root, false);
    const { mergeBase } = await previewBase(root, status);
    const from = previewFrom(status, mergeBase);
    const result = await git(root, [...DIFF_ARGS, from, '--', literal(path)]);
    if (result.code !== 0) failure('Reading the diff', result.stderr);
    let parsed: { file: ParsedFileDiff | null; tooLarge: boolean } = result.stdout.length > config.maxDiffBytes
      ? { file: null, tooLarge: true }
      : { file: parseGitDiff(latin1(result.stdout))[0] ?? null, tooLarge: false };
    if (!parsed.file && !parsed.tooLarge) {
      const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', literal(path)]);
      if (untracked.stdout.length > 0) parsed = await untrackedDiff(root, path);
    }
    const binary = parsed.file?.binary ?? false;
    // Word documents show their extracted text: before = the PR's base, after = the working tree.
    const document = binary && DOCUMENT_EXTENSIONS.test(path)
      ? await documentText(root, path, from, !(await deps.files.read(posix.join(root, path))))
      : null;
    return { path, hunks: (parsed.file?.hunks ?? []).map(toView), binary, tooLarge: parsed.tooLarge, document };
  }

  async function previewContent(sessionId: string, rawPath: string): Promise<PreviewFileContent> {
    const path = validatePath(rawPath);
    const { root } = await resolveCheckout(sessionId);
    await assertInsideRoot(root, path);
    const data = await deps.files.read(posix.join(root, path));
    const encoding = BINARY_PREVIEW_EXTENSIONS.test(path) ? 'base64' : 'utf8';
    if (!data) return { path, exists: false, tooLarge: false, content: '', encoding };
    if (data.length > config.maxDocumentBytes) return { path, exists: true, tooLarge: true, content: '', encoding };
    return { path, exists: true, tooLarge: false, content: data.toString(encoding), encoding };
  }

  async function sessionFiles(sessionId: string): Promise<SessionFileList> {
    const checkout = await deps.checkout(sessionId);
    if (!checkout) throw new NotFoundError('This session no longer exists.');
    const cwd = checkout.cwd.replace(/\\/g, '/');
    const unique = new Map<string, string>();
    for (const touched of checkout.touched) {
      const path = touched.replace(/\\/g, '/');
      if (!unique.has(fold(path))) unique.set(fold(path), path);
    }
    const paths = [...unique.values()];
    const exists = await Promise.all(paths.map(async (path) => (await deps.files.realpath(path)) !== null));
    // The CLI types a path out as it writes; a capture taken mid-way ("gsi-mat")
    // names no file and is the start of a real one, so it is not listed.
    const partial = (path: string, index: number) => !exists[index]
      && paths.some((other) => other.length > path.length && fold(other).startsWith(fold(path)));
    const files = paths.filter((path, index) => !partial(path, index))
      .map((path) => ({ path, name: posix.basename(path), insideFolder: relativeTo(cwd, path) !== null }))
      .sort((left, right) => left.name.localeCompare(right.name) || left.path.localeCompare(right.path));
    return { cwd: checkout.cwd, files };
  }

  async function sessionFileContent(sessionId: string, rawPath: string): Promise<PreviewFileContent> {
    if (typeof rawPath !== 'string' || !rawPath || rawPath.includes('\0')) throw new ValidationError('A file path is required.');
    const checkout = await deps.checkout(sessionId);
    if (!checkout) throw new NotFoundError('This session no longer exists.');
    const cwd = checkout.cwd.replace(/\\/g, '/');
    const target = rawPath.replace(/\\/g, '/');
    const absolute = posix.normalize(/^[a-zA-Z]:\//.test(target) || target.startsWith('/') ? target : posix.join(cwd, target));
    const [canonical, canonicalCwd] = await Promise.all([deps.files.realpath(absolute), deps.files.realpath(cwd)]);
    const resolved = canonical ?? absolute;
    const touched = new Set(checkout.touched.map((path) => fold(path.replace(/\\/g, '/'))));
    const allowed = touched.has(fold(absolute)) || touched.has(fold(resolved))
      || relativeTo(canonicalCwd ?? cwd, resolved) !== null;
    if (!allowed) {
      throw new ValidationError('Only files inside this session\'s folder, or files the session created or edited, can be opened here.');
    }
    const data = await deps.files.read(absolute);
    const encoding = BINARY_PREVIEW_EXTENSIONS.test(absolute) ? 'base64' : 'utf8';
    if (!data) return { path: absolute, exists: false, tooLarge: false, content: '', encoding };
    if (data.length > config.maxDocumentBytes) return { path: absolute, exists: true, tooLarge: true, content: '', encoding };
    return { path: absolute, exists: true, tooLarge: false, content: data.toString(encoding), encoding };
  }

  async function previewEntries(sessionId: string): Promise<PreviewEntries> {
    const checkout = await resolveCheckout(sessionId);
    const { root } = checkout;
    const status = await statusFor(root, false);
    const { base, mergeBase } = await previewBase(root, status);
    const from = previewFrom(status, mergeBase);
    const [names, full] = await Promise.all([
      git(root, ['diff', '--name-status', '-z', '--no-renames', from]),
      git(root, [...DIFF_ARGS, from]),
    ]);
    if (names.code !== 0) failure('Reading the pull request diff', names.stderr);
    // A whole-change diff beyond the budget keeps the file list but drops patches.
    const parsed = full.code === 0 && full.stdout.length <= config.maxDiffBytes * PREVIEW_PATCH_BUDGET_FACTOR
      ? parseGitDiff(latin1(full.stdout)) : [];
    const patches = new Map(parsed.map((file) => [utf8((file.newPath ?? file.oldPath)!), patchText(file)]));
    const entries: PreviewEntry[] = [...parseNameStatus(latin1(names.stdout))].map(([path, kind]) => ({
      path,
      status: kind === 'added' || kind === 'deleted' ? kind : 'modified',
      patch: patches.get(path) ?? '',
    }));
    const known = new Set(entries.map((entry) => fold(entry.path)));
    for (const entry of await sessionUntracked(root, checkout, known)) {
      const diff = await untrackedDiff(root, entry.path).catch(() => ({ file: null, tooLarge: true }));
      entries.push({ path: entry.path, status: 'added', patch: diff.file ? patchText(diff.file) : '' });
    }
    return { root, branch: status.branch.branch, base, entries: entries.slice(0, config.maxFiles) };
  }

  return { list, diff, hunk, file, files, undo, commit, preview, previewDiff, previewContent, sessionFiles, sessionFileContent, previewEntries };
}

/** What the preview diffs against: the merge base, else HEAD, else the empty tree. */
function previewFrom(status: ParsedStatus, mergeBase: string | null): string {
  return mergeBase ?? (status.branch.head ? 'HEAD' : EMPTY_TREE);
}

/** A file's unified diff text, bounded so one huge file cannot crowd out the rest. */
function patchText(file: ParsedFileDiff): string {
  const text = utf8([...file.headerLines, ...file.hunks.flatMap((hunk) => [hunk.header, ...hunk.lines])].join('\n'));
  return text.length > MAX_PATCH_CHARS ? `${text.slice(0, MAX_PATCH_CHARS)}\n… (diff truncated)` : text;
}
