/**
 * Pure helpers for the New Task plan studio: cleaning the planning console's
 * transcript for the live preview, deciding when the live-plan metasession
 * should run, splitting plan markdown around Mermaid diagrams and building the
 * downloadable, agent-ready plan document.
 */

/** Lines made only of TUI chrome (box drawing, spinners, rules, prompts). */
const CHROME_LINE = /^[\s─━│┃┌┐└┘├┤┬┴┼╭╮╯╰═║╔╗╚╝▏▕█▌▐░▒▓⠁-⣿•·…>❯$%#|+\-_=*~]*$/u;

/**
 * Readable tail of a console transcript: drops TUI chrome lines, collapses
 * blank runs and keeps at most `maxLines` of the newest lines.
 */
export function consolePreview(transcript: string, maxLines = 60): string[] {
  const lines: string[] = [];
  for (const raw of transcript.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/u, '');
    if (line.trim() !== '' && CHROME_LINE.test(line)) continue;
    if (line.trim() === '' && (lines.length === 0 || lines[lines.length - 1] === '')) continue;
    lines.push(line.trim() === '' ? '' : line);
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-maxLines);
}

export interface LivePlanTiming {
  /** Console text length now and at the last plan update (null = never planned). */
  length: number;
  plannedLength: number | null;
  /** When the console text last changed, and now (ms). */
  changedAt: number;
  now: number;
  inFlight: boolean;
  /** Quiet time after the latest change before re-planning. */
  idleMs?: number;
  /** Minimum new console characters worth a re-plan. */
  minDelta?: number;
}

/**
 * True when the live plan should be refreshed: the discussion moved on by a
 * meaningful amount and has been quiet long enough (the user/CLI paused), with
 * no turn already in flight — one metasession turn at a time, never per keystroke.
 */
export function shouldRefreshLivePlan(timing: LivePlanTiming): boolean {
  const { idleMs = 2_500, minDelta = 40 } = timing;
  if (timing.inFlight || timing.length === 0) return false;
  if (timing.now - timing.changedAt < idleMs) return false;
  return timing.plannedLength === null || Math.abs(timing.length - timing.plannedLength) >= minDelta;
}

export type PlanSegment = { kind: 'markdown'; text: string } | { kind: 'mermaid'; code: string };

/** Splits markdown into prose and ```mermaid blocks so diagrams render as SVG. */
export function splitMermaid(markdown: string): PlanSegment[] {
  const segments: PlanSegment[] = [];
  const fence = /```mermaid[^\n]*\n([\s\S]*?)```/g;
  let last = 0;
  for (const match of markdown.matchAll(fence)) {
    const before = markdown.slice(last, match.index).trim();
    if (before) segments.push({ kind: 'markdown', text: before });
    const code = match[1].trim();
    if (code) segments.push({ kind: 'mermaid', code });
    last = match.index + match[0].length;
  }
  const rest = markdown.slice(last).trim();
  if (rest) segments.push({ kind: 'markdown', text: rest });
  return segments;
}

const yamlString = (value: string): string => JSON.stringify(value.replace(/\s+/g, ' ').trim());

export interface AgentReadyPlanInput {
  title: string;
  summary?: string | null;
  problem?: string | null;
  plan: string;
  repository?: string | null;
  baseBranch?: string | null;
  generatedAt: string;
}

/**
 * The downloadable plan: YAML front matter an agent can parse, the problem,
 * the plan itself and explicit execution instructions, so the file can be
 * handed to any coding agent (or committed as a task file) as-is.
 */
export function buildAgentReadyPlan(input: AgentReadyPlanInput): string {
  const title = input.title.trim() || 'New task';
  const front = [
    '---',
    'kind: agent-task-plan',
    'version: 1',
    `title: ${yamlString(title)}`,
    ...(input.summary?.trim() ? [`summary: ${yamlString(input.summary)}`] : []),
    ...(input.repository?.trim() ? [`repository: ${yamlString(input.repository)}`] : []),
    ...(input.baseBranch?.trim() ? [`base_branch: ${yamlString(input.baseBranch)}`] : []),
    `generated: ${yamlString(input.generatedAt)}`,
    '---',
  ];
  const body = [
    `# ${title}`,
    ...(input.summary?.trim() ? ['', `> ${input.summary.trim()}`] : []),
    ...(input.problem?.trim() ? ['', '## Problem', input.problem.trim()] : []),
    '',
    input.plan.trim(),
    '',
    '## Agent instructions',
    '- Execute the Steps in order; keep each change scoped to the listed files.',
    '- Stop and ask when an Open question blocks a step instead of guessing.',
    '- Verify every Acceptance criterion and run the affected tests before finishing.',
  ];
  return `${[...front, ...body].join('\n')}\n`;
}

/** File name for the downloaded agent-ready plan. */
export function agentPlanFilename(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${slug || 'task'}.plan.md`;
}

interface LivePlanFields {
  title: string | null;
  summary: string | null;
  problem: string | null;
  plan: string;
}

/**
 * Folds a new live-plan turn into the current one. A thin discussion returns
 * no plan (or no title/summary): the last good values stay visible.
 */
export function mergeLivePlan<T extends LivePlanFields>(previous: T | null, next: T): T {
  return {
    ...next,
    plan: next.plan || previous?.plan || '',
    title: next.title ?? previous?.title ?? null,
    summary: next.summary ?? previous?.summary ?? null,
    problem: next.problem ?? previous?.problem ?? null,
  };
}

/** The problem statement saved when a live plan is adopted. */
export function adoptedProblem(plan: LivePlanFields, fallbackTitle: string): string {
  return plan.problem?.trim() || plan.summary?.trim() || plan.title?.trim() || fallbackTitle;
}
