/** Something clickable in console output. */
export type ConsoleLink =
  | { kind: 'url'; target: string; start: number; end: number }
  | { kind: 'file'; target: string; line: number | null; start: number; end: number };

const URL_PATTERN = /\b(?:https?:\/\/|mailto:)[^\s"'<>`]+/g;
// Absolute Windows (C:\ or C:/), UNC (\\server\share), POSIX absolute, and relative
// paths with an extension (src/app.ts, .\deck.html, ../notes.md, deck.html).
const PATH_PATTERN = /(?:[A-Za-z]:[\\/]|\\\\[^\s\\/]+[\\/]|\.{1,2}[\\/]|\/(?=[\w.-]+\/))?(?:[\w.+-]+[\\/])*[\w+-][\w.+-]*\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d+(?::\d+)?)?/g;
const TRAILING = /[.,;:!?)\]}'"]+$/;

function trimTrailing(text: string): string {
  return text.replace(TRAILING, '');
}

function at<T extends { start: number; end: number }>(items: T[], column: number): T | null {
  return items.find((item) => column >= item.start && column < item.end) ?? null;
}

/** Every link in a line of console text, in order. */
export function findConsoleLinks(text: string): ConsoleLink[] {
  const links: ConsoleLink[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const target = trimTrailing(match[0]);
    links.push({ kind: 'url', target, start: match.index, end: match.index + target.length });
  }
  for (const match of text.matchAll(PATH_PATTERN)) {
    const start = match.index;
    if (links.some((link) => start < link.end && start + match[0].length > link.start)) continue;
    // Part of a URL or an e-mail address, not a path.
    if (start > 0 && /[\w@/:.-]/.test(text[start - 1]!) && !/[\s"'(<[=]/.test(text[start - 1]!)) continue;
    const raw = trimTrailing(match[0]);
    const position = /:(\d+)(?::\d+)?$/.exec(raw);
    const target = position ? raw.slice(0, position.index) : raw;
    links.push({ kind: 'file', target, line: position ? Number(position[1]) : null, start, end: start + raw.length });
  }
  return links.sort((a, b) => a.start - b.start);
}

/** The link under a column of a line, or null. */
export function consoleLinkAt(text: string, column: number): ConsoleLink | null {
  return at(findConsoleLinks(text), column);
}
