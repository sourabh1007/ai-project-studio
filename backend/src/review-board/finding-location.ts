import type { ReviewEvidence, ReviewFinding } from './review-board-contract.js';

interface CapturedLine {
  line: number;
  text: string;
  added: boolean;
}

/** New-side rows actually present in a captured diff (context and added). */
export function capturedRightLines(diff: string): CapturedLine[] {
  const rows: CapturedLine[] = [];
  let line = 0;
  let remaining = 0;
  for (const row of diff.split(/\r?\n/)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (hunk) {
      line = Number(hunk[1]);
      remaining = Number(hunk[2] ?? 1);
    } else if (remaining > 0) {
      if (row.startsWith('+') || row.startsWith(' ')) {
        rows.push({ line, text: row.slice(1), added: row.startsWith('+') });
        line += 1;
        remaining -= 1;
      } else if (!row.startsWith('-') && row !== '\\ No newline at end of file') {
        remaining = 0;
      }
    }
  }
  return rows;
}

/** The captured file an evidence entry's source names (the longest match wins). */
function citedPath(entry: ReviewEvidence, paths: ReadonlyMap<string, string>): string | null {
  const named = [...paths.keys()].filter((path) => entry.source.includes(path));
  return named.sort((a, b) => b.length - a.length)[0] ?? null;
}

/** Line numbers the text states for this file: `path:12`, `file.cs:12`, "line 12", "L12". */
function statedLines(text: string, path: string): number[] {
  const base = path.split('/').pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [new RegExp(`${base}:(\\d+)`, 'g'), /\b[Ll]ines? (\d+)/g, /\bL(\d+)\b/g];
  return patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1])));
}

/** Code names a finding mentions: the symbol after "path — ", `quoted` code and compound identifiers. */
export function codeNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/`([^`\n]{2,120})`/g)) {
    for (const part of match[1]!.split(/\W+/)) if (part.length >= 4) names.add(part);
  }
  for (const match of text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*[a-z0-9][A-Z_][A-Za-z0-9_]*\b/g)) names.add(match[0]);
  return [...names];
}

/**
 * Gives evidence that points at changed code a concrete new-side line.
 *
 * Agents usually cite "path — Symbol" and often state a line in prose, but
 * rarely return structured coordinates. Callers first drop agent locations
 * that are not captured rows (validateRunFindings). Missing ones are resolved deterministically against the captured diff — a line the
 * entry itself states, else the changed row that best matches the code names
 * it mentions — and marked `derived` so they are shown as matched, not
 * reported. Nothing is assigned when nothing in the diff matches.
 */
export function resolveEvidenceLocations(finding: ReviewFinding, paths: ReadonlyMap<string, string>): void {
  // File names say which file, not which line; they would match every row
  // that mentions the class.
  const stems = new Set([...paths.keys()].map((path) => path.split('/').pop()!.replace(/\.[^.]+$/, '')));
  const names = (text: string) => codeNames(text).filter((name) => !stems.has(name));
  const findingNames = names(`${finding.title}\n${finding.detail}`);
  for (const entry of finding.evidence) {
    if (entry.location) continue;
    const path = citedPath(entry, paths);
    if (!path) continue;
    const rows = capturedRightLines(paths.get(path)!);
    const own = `${entry.source}\n${entry.reason}`;
    const stated = statedLines(own, path).find((line) => rows.some((row) => row.line === line));
    if (stated !== undefined) {
      entry.location = { path, line: stated, side: 'RIGHT', derived: true };
      continue;
    }
    // The entry's own names outrank the finding's general wording.
    const entryNames = names(own.split(path).join(' '));
    const score = (row: CapturedLine) =>
      entryNames.filter((name) => row.text.includes(name)).length * 2 +
      findingNames.filter((name) => row.text.includes(name)).length;
    const best = rows.map((row) => ({ row, score: score(row) })).filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || Number(b.row.added) - Number(a.row.added) || a.row.line - b.row.line)[0];
    if (best) entry.location = { path, line: best.row.line, side: 'RIGHT', derived: true };
  }
}

/**
 * Read-time view of saved analyses with lines resolved for findings stored
 * before the board derived them. Works on a copy: stored reviews are not
 * rewritten, and identities never depended on derived lines.
 */
export function withDerivedLocations<T extends { perspective: { findings: ReviewFinding[] } }>(
  analyses: Record<string, T>,
  nodes: readonly { kind: string; path: string; diff?: string | null }[],
): Record<string, T> {
  const paths = new Map(nodes.flatMap((node) => node.kind === 'changed' && node.diff ? [[node.path, node.diff] as const] : []));
  const copy = structuredClone(analyses);
  for (const analysis of Object.values(copy)) {
    for (const finding of analysis.perspective.findings) {
      if (finding.id.includes('/ai-')) resolveEvidenceLocations(finding, paths);
    }
  }
  return copy;
}