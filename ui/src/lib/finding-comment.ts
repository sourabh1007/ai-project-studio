import { rightSideLines } from './diff-lines.js';
import { evidencePath } from './review-format.js';
import type { ReviewFinding } from './types.js';

export interface FindingCommentAnchor {
  path: string;
  line: number;
  text: string;
  legacy: boolean;
  /** Not reported by the reviewer: matched from the comment's code identifiers (or any changed line). */
  suggested?: boolean;
  /** Identifiers from the comment found on this line. */
  matched?: string[];
}

/** Only reported coordinates qualify; never substitute the first changed line. */
export function findingCommentAnchors(
  finding: ReviewFinding,
  files: readonly { path: string; diff: string | null }[],
): FindingCommentAnchor[] {
  const anchors = new Map<string, FindingCommentAnchor>();
  const locations = finding.evidence.flatMap((e) => e.location ? [e.location] : []);
  const derived = new Set(locations.filter((l) => l.derived).map((l) => `${l.path.replace(/\\/g, '/')}:${l.line}`));
  const add = (path: string, line: number, legacy: boolean) => {
    if (!Number.isSafeInteger(line) || line < 1) return;
    const normalized = path.replace(/\\/g, '/');
    const paths = [...new Set(files.map((f) => f.path))];
    // Older agents sometimes used a basename. Accept it only if unique across
    // the captured graph, not merely unique among files with an available diff.
    const matches = paths.filter((p) => p === normalized ||
      (legacy && !normalized.includes('/') && p.split('/').pop() === normalized));
    if (matches.length !== 1) return;
    const exactPath = matches[0];
    for (const file of files) {
      if (file.path !== exactPath || !file.diff) continue;
      const sourceLine = rightSideLines(file.diff).find((l) => l.line === line);
      if (sourceLine) {
        anchors.set(`${exactPath}:${line}`, { path: exactPath, line, text: sourceLine.text, legacy,
          ...(derived.has(`${normalized}:${line}`) ? { suggested: true } : {}) });
        return;
      }
    }
  };
  if (locations.length) {
    for (const location of locations) {
      if (location.side === 'RIGHT') add(location.path, location.line, false);
    }
  } else {
    const prose = [finding.title, finding.detail,
      ...finding.evidence.flatMap((e) => [e.source, e.reason])].join('\n');
    for (const match of prose.matchAll(/(?:^|[\s`('"[])((?:[\w.-]+[\\/])*[\w.-]+\.[\w]+):(\d+)(?![\d:])/g)) {
      add(match[1], Number(match[2]), true);
    }
  }
  return [...anchors.values()];
}

const SUGGESTION_LIMIT = 8;
const FALLBACK_LIMIT = 40;

/** Code-like names a comment mentions: `quoted` text and identifiers with an inner capital or underscore. */
export function commentIdentifiers(finding: ReviewFinding): string[] {
  const prose = [finding.title, finding.detail, ...finding.evidence.flatMap((e) => [e.source, e.reason])].join('\n');
  const names = new Set<string>();
  for (const match of prose.matchAll(/`([^`\n]{2,80})`/g)) {
    const quoted = match[1]!.trim();
    if (/^[\w./\\-]+\.[A-Za-z]{1,5}$/.test(quoted)) continue; // a file name, not code
    for (const part of quoted.split(/\W+/)) if (part.length >= 3) names.add(part);
  }
  for (const match of prose.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*(?:[A-Z_][A-Za-z0-9_]*)\b/g)) {
    if (match[0].length >= 4 && !/^[A-Z][a-z]+$/.test(match[0])) names.add(match[0]);
  }
  return [...names];
}

/**
 * Lines worth commenting on when the reviewer named a file but no line: the
 * file's changed lines that mention the comment's identifiers, best match
 * first, else its added lines. The user still confirms the choice; these are
 * offered, never posted on their own.
 */
export function suggestedCommentAnchors(
  finding: ReviewFinding,
  files: readonly { path: string; diff: string | null }[],
): FindingCommentAnchor[] {
  const paths = new Set(finding.evidence.flatMap((e) => {
    const path = e.location?.path ?? evidencePath(e.source);
    return path ? [path.replace(/\\/g, '/')] : [];
  }));
  const targets = files.filter((file) => file.diff && [...paths].some((path) =>
    file.path === path || (!path.includes('/') && file.path.split('/').pop() === path)));
  if (targets.length === 0) return [];
  const identifiers = commentIdentifiers(finding);
  const scored = targets.flatMap((file) => rightSideLines(file.diff!).map((line) => {
    const matched = identifiers.filter((name) => line.text.includes(name));
    return { path: file.path, line: line.line, text: line.text, added: line.kind === 'added', matched };
  }));
  const ranked = scored.filter((entry) => entry.matched.length > 0)
    .sort((a, b) => b.matched.length - a.matched.length || Number(b.added) - Number(a.added) || a.line - b.line)
    .slice(0, SUGGESTION_LIMIT);
  const chosen = ranked.length > 0 ? ranked : scored.filter((entry) => entry.added).slice(0, FALLBACK_LIMIT);
  return chosen.map((entry) => ({
    path: entry.path, line: entry.line, text: entry.text, legacy: false, suggested: true,
    ...(entry.matched.length ? { matched: entry.matched } : {}),
  }));
}

/** Reported lines when the reviewer gave them, otherwise suggested lines from the comment's file. */
export function commentAnchorsFor(
  finding: ReviewFinding,
  files: readonly { path: string; diff: string | null }[],
): FindingCommentAnchor[] {
  const reported = findingCommentAnchors(finding, files);
  return reported.length > 0 ? reported : suggestedCommentAnchors(finding, files);
}