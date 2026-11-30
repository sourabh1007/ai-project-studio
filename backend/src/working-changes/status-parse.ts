import { utf8 } from './diff-parse.js';

/** How a path differs from HEAD, as far as review actions are concerned. */
export type ChangeKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'untracked'
  | 'typechange'
  | 'conflicted'
  | 'submodule';

export interface StatusEntry {
  path: string;
  kind: ChangeKind;
  /** Has changes between HEAD and the index. */
  staged: boolean;
  /** Has changes between the index and the working tree (always for untracked). */
  unstaged: boolean;
}

export interface BranchStatus {
  head: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
}

export interface ParsedStatus {
  branch: BranchStatus;
  entries: StatusEntry[];
}

function kindOf(xy: string, sub: string): ChangeKind {
  if (sub.startsWith('S')) return 'submodule';
  if (xy.includes('T')) return 'typechange';
  if (xy.includes('D')) return 'deleted';
  if (xy[0] === 'A') return 'added';
  return 'modified';
}

/** Splits the first `count` space-separated fields, keeping the rest (the path) intact. */
function fields(record: string, count: number): { head: string[]; rest: string } {
  const head: string[] = [];
  let rest = record;
  for (let index = 0; index < count; index += 1) {
    const space = rest.indexOf(' ');
    head.push(rest.slice(0, space));
    rest = rest.slice(space + 1);
  }
  return { head, rest };
}

/**
 * Parses `git status --porcelain=v2 -z --branch` output (a latin1 byte string).
 * With `-z` paths are raw bytes, never quoted.
 */
export function parsePorcelainV2(output: string): ParsedStatus {
  const branch: BranchStatus = { head: null, branch: null, upstream: null, ahead: null, behind: null };
  const entries: StatusEntry[] = [];
  const records = output.split('\0');
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.startsWith('# ')) {
      const [key, ...value] = record.slice(2).split(' ');
      if (key === 'branch.oid') branch.head = value[0] === '(initial)' ? null : value[0];
      else if (key === 'branch.head') branch.branch = value[0] === '(detached)' ? null : utf8(value.join(' '));
      else if (key === 'branch.upstream') branch.upstream = utf8(value.join(' '));
      else if (key === 'branch.ab') {
        branch.ahead = Number(value[0].slice(1));
        branch.behind = Number(value[1].slice(1));
      }
    } else if (record.startsWith('1 ')) {
      const { head, rest } = fields(record, 8);
      entries.push({ path: utf8(rest), kind: kindOf(head[1], head[2]), staged: head[1][0] !== '.', unstaged: head[1][1] !== '.' });
    } else if (record.startsWith('2 ')) {
      const { head, rest } = fields(record, 9);
      entries.push({ path: utf8(rest), kind: kindOf(head[1], head[2]), staged: head[1][0] !== '.', unstaged: head[1][1] !== '.' });
      index += 1; // the original path follows as its own record
    } else if (record.startsWith('u ')) {
      const { rest } = fields(record, 10);
      entries.push({ path: utf8(rest), kind: 'conflicted', staged: false, unstaged: true });
    } else if (record.startsWith('? ')) {
      entries.push({ path: utf8(record.slice(2)), kind: 'untracked', staged: false, unstaged: true });
    }
  }
  return { branch, entries };
}

/** Parses `git diff --numstat -z` into per-path counts; binary files report null. */
export function parseNumstat(output: string): Map<string, { additions: number | null; deletions: number | null }> {
  const stats = new Map<string, { additions: number | null; deletions: number | null }>();
  for (const record of output.split('\0')) {
    const match = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(record);
    if (!match) continue;
    stats.set(utf8(match[3]), {
      additions: match[1] === '-' ? null : Number(match[1]),
      deletions: match[2] === '-' ? null : Number(match[2]),
    });
  }
  return stats;
}

const NAME_STATUS_KIND: Record<string, 'added' | 'modified' | 'deleted' | 'typechange'> = { A: 'added', D: 'deleted', T: 'typechange' };

/** Parses `git diff --name-status -z --no-renames` into path → change kind. */
export function parseNameStatus(output: string): Map<string, 'added' | 'modified' | 'deleted' | 'typechange'> {
  const kinds = new Map<string, 'added' | 'modified' | 'deleted' | 'typechange'>();
  const fields = output.split('\0');
  for (let index = 0; index + 1 < fields.length; index += 2) {
    if (!fields[index] || !fields[index + 1]) continue;
    kinds.set(utf8(fields[index + 1]), NAME_STATUS_KIND[fields[index][0]] ?? 'modified');
  }
  return kinds;
}
