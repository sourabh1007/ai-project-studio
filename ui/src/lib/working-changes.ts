import { structuredPatch } from 'diff';
import type { PullRequestPreview, WorkingChangeFile, WorkingChangeKind, WorkingHunk } from './types.js';

/** Short status letter and readable label per change kind (VS Code-style). */
export const CHANGE_KIND: Record<WorkingChangeKind, { letter: string; label: string }> = {
  modified: { letter: 'M', label: 'Modified' },
  added: { letter: 'A', label: 'Added' },
  deleted: { letter: 'D', label: 'Deleted' },
  untracked: { letter: 'U', label: 'New file' },
  typechange: { letter: 'T', label: 'Type changed' },
  conflicted: { letter: '!', label: 'Conflict' },
  submodule: { letter: 'S', label: 'Submodule' },
};

/** Text documents get word-level highlighting, which reads better than line diffs for prose. */
const PROSE = /\.(md|mdx|markdown|txt|rst|adoc|asciidoc|org|tex|rtf|csv|docx)$/i;
export function isProse(path: string): boolean {
  return PROSE.test(path);
}

export function splitPath(path: string): { name: string; dir: string } {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? { name: path, dir: '' } : { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

export type ChangeScope = 'session' | 'all';

/** Files shown for a scope and search text; "session" keeps only files the session reported touching. */
export function filterChangeFiles(files: readonly WorkingChangeFile[], scope: ChangeScope, query = ''): WorkingChangeFile[] {
  const needle = query.trim().toLowerCase();
  return files.filter((file) =>
    (scope === 'all' || file.touchedBySession) && (!needle || file.path.toLowerCase().includes(needle)));
}

export interface ChangeCounts {
  total: number;
  staged: number;
  unstaged: number;
  session: number;
  additions: number;
  deletions: number;
}

export function changeCounts(files: readonly WorkingChangeFile[]): ChangeCounts {
  return files.reduce<ChangeCounts>((counts, file) => ({
    total: counts.total + 1,
    staged: counts.staged + Number(file.staged),
    unstaged: counts.unstaged + Number(file.unstaged),
    session: counts.session + Number(file.touchedBySession),
    additions: counts.additions + (file.additions ?? 0),
    deletions: counts.deletions + (file.deletions ?? 0),
  }), { total: 0, staged: 0, unstaged: 0, session: 0, additions: 0, deletions: 0 });
}

/**
 * A unified diff for one file built from the backend's hunks, so the viewer's
 * parsed hunks line up one-to-one (same order) with the hunk ids actions use.
 */
export function unifiedText(path: string, hunks: readonly WorkingHunk[]): string {
  if (hunks.length === 0) return '';
  const body = hunks.flatMap((hunk) => [hunk.header, ...hunk.lines]);
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...body].join('\n') + '\n';
}

/** Changed lines across hunks, used to keep word-level highlighting cheap. */
export function changedLineCount(hunks: readonly WorkingHunk[]): number {
  return hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line[0] === '+' || line[0] === '-').length, 0);
}

/** View-only hunks between two extracted document texts. */
export function documentHunks(before: string, after: string): WorkingHunk[] {
  const patch = structuredPatch('before', 'after', before, after, '', '', { context: 3 });
  return patch.hunks.map((hunk, index) => ({
    id: `document-${index}`,
    header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: hunk.lines,
  }));
}

/** "Commit 1 accepted file" / "Commit 3 accepted files". */
export function commitLabel(staged: number): string {
  return `Commit ${staged} accepted file${staged === 1 ? '' : 's'}`;
}

/** "1 file" / "3 files". */
export function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The preview without test files, with totals recomputed from what remains. */
export function previewWithoutTests(data: PullRequestPreview): PullRequestPreview {
  const files = data.files.filter((file) => !file.test);
  if (files.length === data.files.length) return data;
  return {
    ...data,
    files,
    additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
  };
}
