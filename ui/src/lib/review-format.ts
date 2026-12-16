/**
 * Pure helpers for presenting Review Board findings: turning the reviewer's
 * prose into scannable bullet points, and tracking the human "resolve / ignore"
 * decision layered over each finding.
 *
 * Kept free of React and IO so the UI coverage gate can exercise every branch;
 * the stateful shell (persistence, subscriptions) lives in the run store.
 */

/** A human decision about a finding: fixed/accepted, or deliberately dismissed. */
export type FindingResolution = 'resolved' | 'ignored';

/** findingId → the reviewer's decision. Absent means "open / needs attention". */
export type FindingResolutionMap = Record<string, FindingResolution>;

/** Browse the repository pinned to the reviewed SHA, never the moving branch. */
export function reviewCommitUrl(pullUrl: string, sha: string): string | null {
  if (!/^[a-f0-9]{7,64}$/i.test(sha)) return null;
  try {
    const url = new URL(pullUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const github = /^(\/[^/]+\/[^/]+)\/pull\/\d+\/?$/.exec(url.pathname);
    const azure = /^(.*\/_git\/[^/]+)\/pullrequest\/\d+\/?$/i.exec(url.pathname);
    url.search = '';
    url.hash = '';
    if (github) url.pathname = `${github[1]}/tree/${sha}`;
    else if (azure) {
      url.pathname = azure[1]!;
      url.searchParams.set('_a', 'contents');
      url.searchParams.set('version', `GC${sha}`);
    } else return null;
    return url.toString();
  } catch { return null; }
}

/**
 * Split a block of reviewer prose into short bullet points. Splits on sentence
 * boundaries while protecting the common `A → B → C` fallback arrows and
 * decimal/version dots from being treated as sentence ends. Semicolons also
 * start a new bullet so long, clause-heavy sentences break up sensibly. Returns
 * a single-item list for short text, and an empty list for blank input.
 */
export function splitIntoBullets(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  // Break after sentence punctuation followed by whitespace + a capital/opening,
  // and after semicolons. Protect decimals (e.g. 3.5) via the capital lookahead.
  // Trimming guarantees a non-empty trailing piece, so `parts` is never empty.
  return trimmed
    .split(/(?<=[.!?])\s+(?=[A-Z(])|;\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** The reviewer's decision for a finding, or null when still open. */
export function resolutionOf(
  map: FindingResolutionMap,
  findingId: string,
): FindingResolution | null {
  return map[findingId] ?? null;
}

/** How many of the given findings are still open (no resolve/ignore decision). */
export function openFindingCount(
  map: FindingResolutionMap,
  findingIds: readonly string[],
): number {
  return findingIds.filter((id) => !map[id]).length;
}

/**
 * Return a new map with a finding's resolution set, or cleared when `resolution`
 * is null (re-opening it). Never mutates the input.
 */
export function withResolution(
  map: FindingResolutionMap,
  findingId: string,
  resolution: FindingResolution | null,
): FindingResolutionMap {
  const next = { ...map };
  if (resolution) next[findingId] = resolution;
  else delete next[findingId];
  return next;
}

/**
 * Parse a persisted resolution blob defensively — anything malformed is dropped
 * so a corrupt localStorage entry can never crash the board.
 */
export function parseResolutions(raw: unknown): FindingResolutionMap {
  if (!raw || typeof raw !== 'object') return {};
  const out: FindingResolutionMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === 'resolved' || value === 'ignored') out[key] = value;
  }
  return out;
}

/**
 * Extract the changed-file path an evidence entry points at. Evidence sources
 * are authored as `"<path> — <symbol/region>"` (em-dash, en-dash or hyphen
 * separated), so the path is the leading segment. Returns null when the source
 * carries no file-like path (e.g. a bare symbol or prose), so callers can fall
 * back to opening the Code Review at the top instead of a specific file.
 */
export function evidencePath(source: string): string | null {
  const head = source.split(/\s[—–-]\s/)[0].trim();
  // Strip a trailing `:line` / `:line:col` locator and surrounding backticks.
  const cleaned = head.replace(/^`|`$/g, '').replace(/:\d+(?::\d+)?$/, '').trim();
  if (cleaned.length === 0) return null;
  // Must look like a real path: a slash, or a file with an extension.
  const looksLikePath = /[\\/]/.test(cleaned) || /\.[A-Za-z0-9]{1,8}$/.test(cleaned);
  if (!looksLikePath) return null;
  // Reject obvious prose (spaces mean it isn't a single path token).
  if (/\s/.test(cleaned)) return null;
  return cleaned;
}

/** Where a review comment points: file, line and symbol, as precisely as the finding allows. */
export interface FindingLocation {
  path: string;
  line: number | null;
  symbol: string | null;
  /** The line was matched from the code the comment names, not reported. */
  matched: boolean;
}

const LINE_PATTERN = /(?::(\d+)(?::\d+)?\b|\b(?:line|ln|L)\s*#?\s*(\d+)\b)/i;

function lineIn(text: string | undefined): number | null {
  const match = text ? LINE_PATTERN.exec(text) : null;
  const value = match ? Number(match[1] ?? match[2]) : NaN;
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * The file, line and symbol a finding is about. An explicit evidence location
 * wins; otherwise the path and symbol come from the evidence source
 * ("path — Symbol"), and the line from a `path:42` / "line 42" mention in the
 * source, its reason, or the finding's "Where" section.
 */
export function findingLocation(
  evidence: readonly { source: string; reason?: string; location?: { path: string; line: number; derived?: true } }[],
  where?: string,
): FindingLocation | null {
  const located = evidence.find((entry) => entry.location);
  const withPath = located ?? evidence.find((entry) => evidencePath(entry.source));
  if (!withPath) return null;
  const path = located?.location?.path ?? evidencePath(withPath.source)!;
  const symbol = withPath.source.split(/\s[—–-]\s/).slice(1).join(' — ').replace(/^`|`$/g, '').trim() || null;
  const line = located?.location?.line
    ?? lineIn(withPath.source.split(/\s[—–-]\s/)[0]) ?? lineIn(withPath.reason) ?? lineIn(where);
  return { path, line: line ?? null, symbol, matched: Boolean(located?.location?.derived) };
}

/**
 * Collects the distinct per-file diffs captured in a change graph, in node
 * order. Used to build the whole-change diff view when an evidence source names
 * the change graph itself (e.g. "change graph") rather than a single file, so
 * clicking that evidence still surfaces the relevant diffs instead of a dead
 * click. Nodes without a captured diff (e.g. boundary callers) are skipped, and
 * duplicate paths collapse to their first occurrence.
 */
export function changeGraphDiffFiles(
  nodes: readonly { path: string; diff: string | null }[],
): { path: string; diff: string }[] {
  const seen = new Set<string>();
  const files: { path: string; diff: string }[] = [];
  for (const node of nodes) {
    if (node.diff && !seen.has(node.path)) {
      seen.add(node.path);
      files.push({ path: node.path, diff: node.diff });
    }
  }
  return files;
}
