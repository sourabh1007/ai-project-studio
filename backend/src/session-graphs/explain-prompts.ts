/** Rules shared by every graph explanation so the panels stay scannable. */
const STYLE = [
  'Write for an engineer reviewing the change. Be concrete and concise.',
  'Each bullet: one short sentence, at most 18 words, no filler, no markdown.',
  'Use 2 to 4 bullets per list. Name real types, methods and projects from the evidence.',
  'Never guess beyond the evidence; say "unclear from the diff" instead.',
  'Reply with only the JSON object, nothing before or after it.',
].join('\n');

function bounded(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (truncated)` : text;
}

/** Prompt for one changed file's block in the Change graph. */
export function buildChangeExplanationPrompt(input: {
  path: string;
  status: string;
  patch: string;
  related: string[];
  maxChars: number;
}): string {
  return [
    `Explain one changed file of a pull request: ${input.path} (${input.status}).`,
    input.related.length > 0 ? `Files it is connected to in the change: ${input.related.join(', ')}.` : '',
    STYLE,
    'JSON shape: {"whatItDoes": ["…"], "whatChanged": ["…"]}',
    '- whatItDoes: what this file is responsible for.',
    '- whatChanged: what this change does and why it matters (behavior, risk).',
    '',
    'Diff:',
    bounded(input.patch.trim() || '(no textual diff: binary, renamed or too large)', input.maxChars),
  ].filter((line) => line !== '').join('\n');
}

/** Prompt for one project node in the Code graph. */
export function buildImpactExplanationPrompt(input: {
  project: string;
  role: 'changed' | 'impacted';
  chain: string[];
  dependents: number;
  test: boolean;
  /** Changed code (Type.Member) this project uses. */
  uses: string[];
  changes: Array<{ path: string; status: string; patch: string }>;
  maxChars: number;
}): string {
  const how = input.role === 'changed'
    ? `The project ${input.project} contains changed files.`
    : `The project ${input.project} is affected because it depends on changed code through: ${input.chain.join(' → ')}, and its code uses this changed code: ${input.uses.join(', ')}.`;
  let budget = input.maxChars;
  const evidence = input.changes.map((change) => {
    const text = bounded(change.patch.trim() || '(no textual diff)', Math.max(0, budget));
    budget -= text.length;
    return `### ${change.path} (${change.status})\n${text}`;
  });
  return [
    `Explain the impact of a pull request on one project of the repository. ${how}`,
    `${input.dependents} other project(s) reference ${input.project}.${input.test ? ' It is a test project.' : ''}`,
    STYLE,
    'JSON shape: {"impact": ["…"], "risks": ["…"], "verify": ["…"]}',
    '- Talk only about this change and how this project uses it. No general description of the project.',
    '- impact: how this project is affected (APIs, behavior, build).',
    '- risks: what could break here because of the change.',
    '- verify: concrete checks or tests to run for this project.',
    '',
    'Changed code:',
    ...evidence,
  ].join('\n');
}

/**
 * Bullet lists from an AI reply: the first JSON object's string arrays for
 * `keys`, trimmed and stripped of bullet markers (at most 5 each). Without
 * usable JSON, `- ` lines all go to the first key so the reply is not lost.
 */
export function parseBulletLists<K extends string>(text: string, keys: readonly K[]): Record<K, string[]> {
  const clean = (value: unknown): string[] => (Array.isArray(value) ? value : [])
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 5);
  const result = Object.fromEntries(keys.map((key) => [key, [] as string[]])) as Record<K, string[]>;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      for (const key of keys) result[key] = clean(raw[key]);
      if (keys.some((key) => result[key].length > 0)) return result;
    } catch {
      // Fall through to line-based bullets.
    }
  }
  result[keys[0]] = clean(text.split(/\r?\n/).filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line)));
  return result;
}
