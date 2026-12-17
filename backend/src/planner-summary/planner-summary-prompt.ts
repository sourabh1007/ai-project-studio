import { fillPromptTemplate } from '../kernel/prompt-template.js';
import type { PlannerTask } from '../planner/planner-contract.js';
import type { PlannerSummaryConfig } from './config.js';
import type {
  PlannerSummaryRequest,
  PlannerSummaryScope,
} from './planner-summary-contract.js';
import { scopeRange } from './planner-summary-range.js';

/** Human noun for each scope, used in the prompt sentence. */
const SCOPE_NOUN: Record<PlannerSummaryScope, string> = {
  day: 'day',
  month: 'month',
  year: 'year',
};

/** Collapses whitespace and cuts text to `max` characters with an ellipsis. */
function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
}

/** Renders a single task line from the configured task template. */
function renderTask(task: PlannerTask, config: PlannerSummaryConfig): string {
  const done = task.status === 'done';
  const notes = clip(task.notes, config.maxNotesChars);
  const url = task.prUrl.trim();
  return fillPromptTemplate(config.taskTemplate, {
    mark: done ? config.doneMark : config.openMark,
    status: done ? 'done' : 'open',
    date: task.date,
    priority: task.priority,
    title: task.title,
    link: url ? fillPromptTemplate(config.linkTemplate, { url }) : '',
    notes: notes ? fillPromptTemplate(config.notesTemplate, { text: notes }) : '',
  });
}

/** Renders tasks in date order until the list budget is spent; the rest are counted. */
function renderTasks(tasks: readonly PlannerTask[], config: PlannerSummaryConfig): string {
  const ordered = [...tasks].sort((a, b) => a.date.localeCompare(b.date));
  const lines: string[] = [];
  let used = 0;
  for (const task of ordered) {
    const line = renderTask(task, config);
    if (lines.length > 0 && used + line.length > config.maxTaskListChars) break;
    lines.push(line);
    used += line.length + config.taskSeparator.length;
  }
  const omitted = ordered.length - lines.length;
  if (omitted > 0) lines.push(fillPromptTemplate(config.omittedTasksTemplate, { count: String(omitted) }));
  return lines.join(config.taskSeparator);
}

/** The guidance used when the caller sends none, per scope. */
export function defaultSummaryGuidance(
  config: PlannerSummaryConfig,
): Record<PlannerSummaryScope, string> {
  return { ...config.defaultGuidance };
}

/**
 * Builds the full meta-session prompt for a planner summary: fills the scope,
 * range, totals, caller guidance (or the scope's default), and the rendered
 * task list — or the no-tasks placeholder when the scope is empty — into the
 * configured template.
 */
export function buildPlannerSummaryPrompt(
  tasks: readonly PlannerTask[],
  request: PlannerSummaryRequest,
  config: PlannerSummaryConfig,
): string {
  const done = tasks.filter((task) => task.status === 'done').length;
  const stats = fillPromptTemplate(config.statsTemplate, {
    total: String(tasks.length),
    done: String(done),
    open: String(tasks.length - done),
  });
  const rendered = tasks.length === 0 ? config.noTasksPlaceholder : renderTasks(tasks, config);
  const guidance = request.prompt.trim() || config.defaultGuidance[request.scope];
  return fillPromptTemplate(config.promptTemplate, {
    scope: SCOPE_NOUN[request.scope],
    range: scopeRange(request.scope, request.date),
    stats,
    guidance,
    tasks: rendered,
  });
}