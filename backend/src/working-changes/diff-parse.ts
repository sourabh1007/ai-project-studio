import { createHash } from 'node:crypto';

/**
 * Pure parsing of `git diff` output into files and hunks, plus the
 * single-hunk patches that per-hunk accept/revert feed to `git apply`.
 *
 * Input is a *byte string*: git's raw stdout decoded as latin1, which maps every
 * byte to one char and back, so a rebuilt patch is byte-identical to git's own
 * output whatever the file's encoding or line endings (CRLF keeps its `\r`).
 * Paths and display text are converted to UTF-8 separately.
 */

export interface DiffHunk {
  /** Stable fingerprint of this hunk's content and position. */
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Body lines including their ` `/`+`/`-`/`\` marker (may end in `\r`). */
  lines: string[];
}

export interface ParsedFileDiff {
  /** Path before the change; null for an added file. */
  oldPath: string | null;
  /** Path after the change; null for a deleted file. */
  newPath: string | null;
  /** Header lines (`diff --git`, mode/rename/index, `---`, `+++`). */
  headerLines: string[];
  hunks: DiffHunk[];
  binary: boolean;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** UTF-8 text for a latin1 byte string. */
export function utf8(bytes: string): string {
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** Decodes a (possibly C-quoted) git path from a byte string to UTF-8. */
export function unquoteGitPath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) return utf8(value);
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  const escapes: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== '\\') {
      bytes.push(char.charCodeAt(0) & 0xff);
      continue;
    }
    const next = body[index + 1] ?? '\\';
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(index + 1, index + 4), 8) & 0xff);
      index += 3;
    } else {
      bytes.push(escapes[next] ?? next.charCodeAt(0) & 0xff);
      index += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function headerPath(value: string): string | null {
  const trimmed = value.replace(/\r$/, '').replace(/\t.*$/, '');
  if (trimmed === '/dev/null') return null;
  return unquoteGitPath(trimmed).replace(/^[ab]\//, '');
}

export function hunkFingerprint(path: string, header: string, lines: readonly string[]): string {
  return createHash('sha256').update(`${path}\n${header}\n${lines.join('\n')}`).digest('hex').slice(0, 16);
}

/** Parses a (possibly multi-file) unified diff produced by `git diff`. */
export function parseGitDiff(output: string): ParsedFileDiff[] {
  const files: ParsedFileDiff[] = [];
  let file: ParsedFileDiff | null = null;
  let hunk: Omit<DiffHunk, 'id'> | null = null;
  const closeHunk = (owner: ParsedFileDiff | null) => {
    if (owner && hunk) {
      const path = owner.newPath ?? owner.oldPath ?? '';
      owner.hunks.push({ ...hunk, id: hunkFingerprint(path, hunk.header, hunk.lines) });
    }
    hunk = null;
  };
  const lines = output.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const raw of lines) {
    if (raw.startsWith('diff --git ')) {
      closeHunk(file);
      file = { oldPath: null, newPath: null, headerLines: [raw], hunks: [], binary: false };
      files.push(file);
      const paths = /^diff --git ("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)\r?$/.exec(raw);
      if (paths) {
        file.oldPath = headerPath(paths[1]);
        file.newPath = headerPath(paths[2]);
      }
      continue;
    }
    if (!file) continue;
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      closeHunk(file);
      hunk = {
        header: raw.replace(/\r$/, ''),
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      continue;
    }
    if (hunk) {
      (hunk as Omit<DiffHunk, 'id'>).lines.push(raw);
      continue;
    }
    file.headerLines.push(raw);
    if (raw.startsWith('--- ')) file.oldPath = headerPath(raw.slice(4));
    else if (raw.startsWith('+++ ')) file.newPath = headerPath(raw.slice(4));
    else if (raw.startsWith('new file mode')) file.oldPath = null;
    else if (raw.startsWith('deleted file mode')) file.newPath = null;
    else if (raw.startsWith('rename from ')) file.oldPath = unquoteGitPath(raw.slice(12).replace(/\r$/, ''));
    else if (raw.startsWith('rename to ')) file.newPath = unquoteGitPath(raw.slice(10).replace(/\r$/, ''));
    else if (raw.startsWith('Binary files ') || raw.startsWith('GIT binary patch')) file.binary = true;
  }
  closeHunk(file);
  return files;
}

/** A patch containing only `hunk`, applicable with `git apply [--cached] [-R]`. */
export function singleHunkPatch(file: ParsedFileDiff, hunk: DiffHunk): string {
  return [...file.headerLines, hunk.header, ...hunk.lines].join('\n') + '\n';
}
