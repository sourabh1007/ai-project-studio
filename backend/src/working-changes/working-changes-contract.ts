import type { WorkingChangesConfig } from './config.js';
import type { ChangeKind } from './status-parse.js';
import type { CompareLink } from './compare-link.js';

export type { ChangeKind } from './status-parse.js';
export type { CompareLink } from './compare-link.js';

/** Raw result of one git invocation; stdout stays bytes so patches round-trip exactly. */
export interface WorkingGitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface WorkingGitPort {
  /**
   * Runs `git <args>` in `cwd`. Reads must not take optional locks
   * (`GIT_OPTIONAL_LOCKS=0`) so polling never blocks the CLI's own git.
   */
  run(cwd: string, args: string[], options?: { stdin?: Buffer; write?: boolean; timeoutMs?: number }): Promise<WorkingGitResult>;
}

export interface WorkingFilesPort {
  /** File bytes, or null when the file does not exist. */
  read(path: string): Promise<Buffer | null>;
  /** Writes bytes, creating parent directories. */
  write(path: string, data: Buffer): Promise<void>;
  remove(path: string): Promise<void>;
  /** Canonical path (symlinks/junctions resolved), or null when missing. */
  realpath(path: string): Promise<string | null>;
}

/** Extracts readable text from documents so they can be diffed. */
export interface DocumentTextPort {
  docxText(data: Buffer): Promise<string>;
}

/** Where a session's work lives and which files the CLI reported touching. */
export interface SessionCheckout {
  cwd: string;
  /** Absolute paths the session created or edited (from its own output). */
  touched: string[];
}

export interface WorkingChangesDeps {
  git: WorkingGitPort;
  files: WorkingFilesPort;
  documents?: DocumentTextPort;
  checkout(sessionId: string): Promise<SessionCheckout | null>;
  config: WorkingChangesConfig;
  now(): Date;
  sleep(ms: number): Promise<void>;
  id(): string;
  /** Windows compares paths case-insensitively. */
  caseInsensitivePaths: boolean;
}

export interface FileActions {
  /** Per-hunk Accept/Revert/Unstage is available (text change to a tracked file). */
  hunks: boolean;
  stage: boolean;
  unstage: boolean;
  revert: boolean;
}

export interface WorkingChangeFile {
  path: string;
  kind: ChangeKind;
  staged: boolean;
  unstaged: boolean;
  /** Lines added/removed across staged and unstaged changes; null when unknown or binary. */
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /** The session's own output reported creating or editing this file. */
  touchedBySession: boolean;
  actions: FileActions;
  /** Why actions are limited (conflict, submodule…), when they are. */
  note: string | null;
}

export interface UndoEntry {
  id: string;
  label: string;
  at: string;
  paths: string[];
}

export interface WorkingChanges {
  /** Repository root the changes are relative to. */
  root: string;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  files: WorkingChangeFile[];
  /** More files changed than are listed. */
  truncated: boolean;
  /** Untracked files were scanned repository-wide (otherwise only the session's own). */
  untrackedScanned: boolean;
  /** Branch compare in Azure DevOps/GitHub, when the branch is pushed. */
  compare: CompareLink | null;
  undo: UndoEntry[];
}

export interface HunkView {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Diff body lines with their marker, as UTF-8 text. */
  lines: string[];
}

export interface WorkingFileDiff {
  path: string;
  kind: ChangeKind;
  /** Identifies the file's exact state; actions are rejected once it changes. */
  token: string;
  /** Index → working tree: Accept stages, Revert discards. */
  unstaged: HunkView[];
  /** HEAD → index: already accepted; Unstage returns them. */
  staged: HunkView[];
  binary: boolean;
  tooLarge: boolean;
  /** Extracted text for office documents, diffed as text in the viewer. */
  document: { format: 'docx'; before: string; after: string } | null;
  actions: FileActions;
  note: string | null;
}

export type HunkAction = 'stage' | 'unstage' | 'revert';
export type FileAction = 'stage' | 'unstage' | 'revert';

export interface ActionResult {
  diff: WorkingFileDiff;
  undo: UndoEntry | null;
}

export interface PreviewCommit {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

export interface PreviewFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'typechange';
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /** Has edits not yet committed (working tree or index). */
  uncommitted: boolean;
  touchedBySession: boolean;
  /** A test file by path convention (same rule as the change graph). */
  test: boolean;
}

/**
 * What a pull request from this checkout would contain right now: the branch
 * compared with its target from their merge base, including uncommitted edits.
 */
export interface PullRequestPreview {
  root: string;
  branch: string | null;
  /** The target branch (e.g. `origin/main`); null when none could be found. */
  base: string | null;
  mergeBase: string | null;
  commits: PreviewCommit[];
  commitCount: number;
  files: PreviewFile[];
  truncated: boolean;
  additions: number;
  deletions: number;
  compare: CompareLink | null;
}

/** A file the session created or edited. */
export interface SessionFile {
  /** Absolute path, `/`-separated. */
  path: string;
  name: string;
  /** Inside the session's folder (otherwise e.g. the CLI's own session-state folder). */
  insideFolder: boolean;
}

export interface SessionFileList {
  cwd: string;
  files: SessionFile[];
}

/** A file's current content for a rendered preview. */
export interface PreviewFileContent {
  path: string;
  /** False when the file does not exist in the working tree (deleted). */
  exists: boolean;
  tooLarge: boolean;
  /** UTF-8 text, or base64 when `encoding` is `base64` (images). Empty when missing or too large. */
  content: string;
  encoding: 'utf8' | 'base64';
}

export interface PreviewFileDiff {
  path: string;
  hunks: HunkView[];
  binary: boolean;
  tooLarge: boolean;
  /** A Word document's extracted text at the PR's base and now, so its change can be read. */
  document: WorkingFileDiff['document'];
}

/** One changed file of the pull request preview with its own bounded patch. */
export interface PreviewEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  /** Unified diff for just this file (empty for binary or oversized diffs). */
  patch: string;
}

/** The pull request preview as per-file patches, for analysis (e.g. graphs). */
export interface PreviewEntries {
  root: string;
  branch: string | null;
  base: string | null;
  entries: PreviewEntry[];
}

export interface WorkingChangesService {
  list(sessionId: string, options?: { scanUntracked?: boolean }): Promise<WorkingChanges>;
  diff(sessionId: string, path: string): Promise<WorkingFileDiff>;
  hunk(sessionId: string, input: { path: string; hunkId: string; token: string; action: HunkAction }): Promise<ActionResult>;
  file(sessionId: string, input: { path: string; token?: string; action: FileAction }): Promise<ActionResult>;
  /** Stages or reverts several files at once (revert keeps one undo entry). */
  files(sessionId: string, input: { paths: string[]; action: 'stage' | 'revert' }): Promise<{ undo: UndoEntry | null }>;
  undo(sessionId: string, undoId: string): Promise<{ restored: string[] }>;
  commit(sessionId: string, input: { message: string }): Promise<{ commit: string; files: number }>;
  /** The pull request this checkout would open now, including uncommitted edits. */
  preview(sessionId: string): Promise<PullRequestPreview>;
  previewDiff(sessionId: string, path: string): Promise<PreviewFileDiff>;
  /** The file's current content in the checkout, for rendering a preview (Markdown, HTML, images). */
  previewContent(sessionId: string, path: string): Promise<PreviewFileContent>;
  /** Files the session created or edited, wherever they are (inside the checkout or not). */
  sessionFiles(sessionId: string): Promise<SessionFileList>;
  /**
   * A file's current content, by absolute path or relative to the session's
   * folder. Only files inside the session's folder, or files the session itself
   * created or edited, can be read.
   */
  sessionFileContent(sessionId: string, path: string): Promise<PreviewFileContent>;
  /** The pull request preview split into per-file patches, for change analysis. */
  previewEntries(sessionId: string): Promise<PreviewEntries>;
}
