import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useApi } from '../../app/api-context.js';
import { useAsync } from '../../hooks/use-async.js';
import { BrandedLoader, LoadingStatus } from '../../components/loading.js';
import { useDraft } from '../../hooks/use-draft.js';
import { useViewSection } from '../../hooks/use-view-section.js';
import { useUiPreferences } from '../../hooks/use-ui-preferences.js';
import { Button, ConfirmDialog, EmptyState, ErrorText, IconBadge, Modal } from '../../components/ui.js';
import { AutomationReadinessNotice, useAutomationReadiness } from '../../app/automation-readiness.js';
import {
  AiIcon,
  AiMagicIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadHtmlIcon,
  DownloadMarkdownIcon,
  ExportIcon,
  ImportIcon,
  PencilIcon,
  PlannerIcon,
  PlusIcon,
  PrReviewIcon,
  SessionIcon,
  TrashIcon,
  RefreshIcon,
} from '../../components/icons.js';
import { renderMarkdownComment } from '../../lib/markdown.js';
import { promptForScope, type PlannerSummaryGuidance } from '../../lib/planner-summary-prompt.js';
import { PlannerImportDialog } from './planner-import-dialog.js';
import { PlannerTaskEvidence, PlannerTrackingControl } from './planner-tracking.js';
import {
  addDays,
  formatDayLabel,
  formatDayParts,
  isIsoDate,
  plannerSlideDirection,
  relativeDayLabel,
  todayIso,
} from '../../lib/planner-dates.js';
import { detectIntent, type PlannerIntent } from '../../lib/planner-detect.js';
import { autocorrect, autoformatTitle, suggestTitles } from '../../lib/planner-text.js';
import { browserOperationKeyStore, KEY_RESET_WARNING, releaseAfterOutcome } from '../../lib/operation-keys.js';
import {
  exportPlannerTasks,
  trackedWorkForExport,
  type PlannerExportFormat,
  type TrackedWorkExportPeriod,
} from '../../lib/planner-export.js';
import {
  humanizeLaunchError,
  isMissingLaunchTarget,
  launchNewTask,
  launchReview,
  launchSession,
  linkFromIntent,
  reopenTask,
  acquireRetention,
  launchKeysFor,
  type LaunchRetention,
  claimLaunchSlot,
  launchRegistryFor,
  releaseLaunchSlot,
  setLaunchError,
  setLaunchPhase,
  UnknownLaunchOutcomeError,
  type PlannerLaunchApi,
  type WorkspaceLaunchIntent,
  type LaunchPhaseReporter,
} from '../../lib/planner-launch.js';
import type {
  PlannerSummaryResult,
  PlannerSummaryScope,
  PlannerTask,
} from '../../lib/types.js';

/** AI-summary scopes, in selector order. */
const SUMMARY_SCOPES: Array<{ scope: PlannerSummaryScope; label: string }> = [
  { scope: 'day', label: 'Day' },
  { scope: 'month', label: 'Month' },
  { scope: 'year', label: 'Year' },
];

const PlannerMeetings = lazy(() => import('./planner-meetings.js').then((module) => ({ default: module.PlannerMeetings })));

/** Switches the Task Tracker between its task list and Teams meeting involvement. */
function PlannerTabs({ value, onChange }: { value: 'tasks' | 'meetings'; onChange: (value: 'tasks' | 'meetings') => void }) {
  return (
    <div className="usage-tabs planner-tabs" role="tablist" aria-label="Task Tracker view">
      {(['tasks', 'meetings'] as const).map((tab) => (
        <button key={tab} type="button" role="tab" aria-selected={value === tab}
          className={`usage-tab ${value === tab ? 'is-active' : ''}`.trim()} onClick={() => onChange(tab)}>
          {tab === 'tasks' ? <><PlannerIcon size={13} /> Tasks</> : <><CalendarIcon size={13} /> Meetings</>}
        </button>
      ))}
    </div>
  );
}

/** Local-storage keys for the quick-add draft, so it survives view switches. */
const TITLE_DRAFT_KEY = 'cw-planner-draft:title';
const NOTES_DRAFT_KEY = 'cw-planner-draft:notes';

/** Most launch retentions kept for retry; older attempts are dropped. */

/** True for the Enter/Arrow/Escape keydowns an IME emits while composing. */
function isImeKey(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

/** Static presentation (icon, label, accent) for each launch action. */
const INTENTS: Record<
  PlannerIntent,
  { label: string; verb: string; Icon: typeof SessionIcon }
> = {
  review: { label: 'Review Board', verb: 'Review the pull request', Icon: PrReviewIcon },
  agent: { label: 'New Task', verb: 'Plan with the New Task agent', Icon: AiMagicIcon },
  session: { label: 'Session', verb: 'Start a working session', Icon: SessionIcon },
};

/** The three downloadable export formats, in menu order. */
const EXPORT_FORMATS: Array<{ format: PlannerExportFormat; label: string }> = [
  { format: 'md', label: 'Markdown' },
  { format: 'json', label: 'JSON' },
  { format: 'csv', label: 'CSV' },
];

/** Triggers a browser download of a generated text document. */
function downloadTextFile(content: string, mime: string, filename: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** Selects the non-backlogged tasks whose date falls in the summary scope. */
function tasksForScope(
  tasks: readonly PlannerTask[],
  scope: PlannerSummaryScope,
  date: string,
): PlannerTask[] {
  const prefix =
    scope === 'year' ? date.slice(0, 4) : scope === 'month' ? date.slice(0, 7) : date;
  return tasks
    .filter((task) => !task.backloggedAt && task.date.startsWith(prefix))
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

/** Builds the downloadable Markdown doc: the AI summary plus the dated tasks. */
function buildSummaryMarkdown(
  result: PlannerSummaryResult,
  tasks: readonly PlannerTask[],
): string {
  const lines = [`# Task Tracker summary — ${result.range}`, '', result.content.trim(), ''];
  if (tasks.length > 0) {
    lines.push(`## Tasks (${tasks.length})`, '');
    for (const task of tasks) {
      const mark = task.status === 'done' ? '[x]' : '[ ]';
      lines.push(`- ${mark} \`${task.date}\` — ${task.title}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Wraps rendered Markdown in a standalone HTML document for download. */
function buildSummaryHtml(markdown: string, range: string): string {
  const body = renderMarkdownComment(markdown);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8" />',
    `<title>Task Tracker summary — ${range}</title>`,
    '<style>body{font:15px/1.6 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#1f2328}code{background:#eff1f3;padding:1px 5px;border-radius:5px}h1,h2{line-height:1.25}</style>',
    '</head>',
    `<body>${body}</body>`,
    '</html>',
  ].join('\n');
}

/** Dispatches to the launch helper for a given intent. */
function launcherFor(
  intent: PlannerIntent,
): (
  api: PlannerLaunchApi,
  task: PlannerTask,
  repoId: string | null,
  onPhase?: LaunchPhaseReporter,
  retained?: LaunchRetention,
) => Promise<WorkspaceLaunchIntent> {
  if (intent === 'review') {
    return launchReview;
  }
  if (intent === 'agent') {
    return launchNewTask;
  }
  return launchSession;
}

/**
 * Orders the launch actions for a task: the detected primary first, then the
 * rest. The Review action is only offered when a pull request can be resolved.
 */
export function actionsForTask(task: PlannerTask): PlannerIntent[] {
  const detected = detectIntent(task.prUrl || task.title);
  const canReview = detected.pullNumber !== null || task.kind === 'pr';
  const ordered: PlannerIntent[] = [detected.primary];
  for (const intent of ['review', 'agent', 'session'] as PlannerIntent[]) {
    if (intent === detected.primary) {
      continue;
    }
    if (intent === 'review' && !canReview) {
      continue;
    }
    ordered.push(intent);
  }
  return ordered;
}

export function PlannerView({
  onLaunch,
}: {
  onLaunch: (intent: WorkspaceLaunchIntent) => void;
}) {
  const api = useApi();
  const automation = useAutomationReadiness();
  const { prefs } = useUiPreferences();
  const tasks = useAsync(() => api.listPlannerTasks(), [], 'planner:tasks');
  const repos = useAsync(() => api.listRepos(), [], 'repos');

  const [mode, setMode] = useState<'planner' | 'backlog' | 'meetings'>('planner');
  useViewSection('planner', (section) => { if (section === 'meetings') setMode('meetings'); });
  const [day, setDay] = useState(() => todayIso());
  const previousDayRef = useRef(day);
  const titleDraft = useDraft(TITLE_DRAFT_KEY, '');
  const notesDraft = useDraft(NOTES_DRAFT_KEY, '');
  const title = titleDraft.value;
  const notes = notesDraft.value;
  const draftBackupError =
    (titleDraft.isDirty ? titleDraft.persistenceError : null) ??
    (notesDraft.isDirty ? notesDraft.persistenceError : null);
  const setTitle = titleDraft.setValue;
  const setNotes = notesDraft.setValue;
  const latestDraft = useRef({ title, notes });
  latestDraft.current = { title, notes };
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const [showNotes, setShowNotes] = useState(notes !== '');
  const [titleFocused, setTitleFocused] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [adding, setAdding] = useState(false);
  // Keys of mutations in flight; checked synchronously so a fast double
  // activation cannot start the same change twice before React re-renders.
  const inflight = useRef(new Set<string>());
  // Launch ownership lives outside this keyed view so remounting cannot bypass it.
  const launchRegistry = useMemo(() => launchRegistryFor(api), [api]);
  const launchState = useSyncExternalStore(
    launchRegistry.subscribe,
    launchRegistry.getSnapshot,
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const seenCompletions = useRef(launchState.completions);
  useEffect(() => {
    if (seenCompletions.current !== launchState.completions) {
      seenCompletions.current = launchState.completions;
      tasks.reload();
    }
  }, [launchState.completions, tasks]);
  const [deleteTarget, setDeleteTarget] = useState<PlannerTask | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [repoId, setRepoId] = useState('');
  const busyTaskId = launchState.active?.taskId ?? null;
  const busyPhase = launchState.active?.phase || null;
  const [mutationError, setMutationError] = useState<string | null>(null);
  const launchError = launchState.error ?? mutationError;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [movingAll, setMovingAll] = useState(false);

  const [summaryScope, setSummaryScope] =
    useState<PlannerSummaryScope>('day');
  const [summaryPrompt, setSummaryPrompt] = useState('');
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summary, setSummary] = useState<PlannerSummaryResult | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryGuidance, setSummaryGuidance] = useState<PlannerSummaryGuidance | null>(null);

  // Pre-fill the prompt with the scope's recommended guidance the first time
  // the dialog opens; the user can edit it freely.
  useEffect(() => {
    if (!summaryOpen || summaryGuidance) return;
    let cancelled = false;
    api.getPlannerSummaryGuidance().then(
      (guidance) => {
        if (cancelled) return;
        setSummaryGuidance(guidance);
        setSummaryPrompt((current) => (current.trim() === '' ? guidance[summaryScope] : current));
      },
      () => undefined,
    );
    return () => { cancelled = true; };
  }, [api, summaryOpen, summaryGuidance, summaryScope]);

  function changeSummaryScope(scope: PlannerSummaryScope) {
    setSummaryPrompt((current) => promptForScope(current, summaryGuidance, summaryScope, scope));
    setSummaryScope(scope);
  }
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [trackedExportOpen, setTrackedExportOpen] = useState(false);
  const [trackedExportPeriod, setTrackedExportPeriod] = useState<TrackedWorkExportPeriod>('day');
  const [trackedExportDate, setTrackedExportDate] = useState(day);
  const exportRef = useRef<HTMLDivElement>(null);

  // Close the export menu on any outside click so it behaves like a popover.
  useEffect(() => {
    if (!exportOpen) {
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [exportOpen]);

  const repoList = repos.data ?? [];
  const effectiveRepoId = repoId || repoList[0]?.id || null;
  const allTasks = tasks.data ?? [];
  const trackedExport = useMemo(() => isIsoDate(trackedExportDate)
    ? trackedWorkForExport(allTasks, trackedExportPeriod, trackedExportDate) : null,
  [allTasks, trackedExportPeriod, trackedExportDate]);

  const dayTasks = useMemo(
    () => allTasks.filter((task) => task.date === day && !task.backloggedAt),
    [allTasks, day],
  );
  const backlogTasks = useMemo(
    () =>
      allTasks
        .filter((task) => task.backloggedAt)
        .sort((a, b) => (b.backloggedAt ?? '').localeCompare(a.backloggedAt ?? '')),
    [allTasks],
  );
  const titleHistory = useMemo(() => allTasks.map((task) => task.title), [allTasks]);
  const suggestions = useMemo(
    () => (prefs.plannerAutosuggest ? suggestTitles(title, titleHistory) : []),
    [prefs.plannerAutosuggest, title, titleHistory],
  );
  const suggestOpen = titleFocused && !suggestionsDismissed && suggestions.length > 0;
  const activeSuggestionId =
    suggestOpen && activeSuggestion >= 0 && activeSuggestion < suggestions.length
      ? `planner-suggest-${activeSuggestion}`
      : undefined;
  const detected = useMemo(() => detectIntent(title.trim()), [title]);
  const daySlideDirection = plannerSlideDirection(previousDayRef.current, day);
  const dayContentClass =
    daySlideDirection === 'none'
      ? 'planner-day-content'
      : `planner-day-content slide-${daySlideDirection}`;
  const dayParts = formatDayParts(day);
  const dayRelative = relativeDayLabel(day);
  const isToday = day === todayIso();
  const dateTitleClass =
    daySlideDirection === 'none'
      ? 'planner-date-title'
      : `planner-date-title slide-${daySlideDirection}`;

  useEffect(() => {
    previousDayRef.current = day;
  }, [day]);

  // Grow the quick-add textarea to fit its content so multi-line tasks are
  // fully visible while typing, then shrink back as content is removed.
  useEffect(() => {
    // The title only changes while the quick-add textarea is mounted.
    const el = titleRef.current!;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  const unfinishedCount = dayTasks.filter((t) => t.status !== 'done').length;

  function changeTitle(value: string) {
    setActiveSuggestion(-1);
    setSuggestionsDismissed(false);
    // Autocorrect the just-completed word once a word boundary is typed.
    if (prefs.plannerAutocorrect && /\s$/.test(value)) {
      setTitle(autocorrect(value));
      return;
    }
    setTitle(value);
  }

  async function addTask() {
    const raw = title.trim();
    if (!raw) {
      setFormError('Type a task to get started.');
      return;
    }
    if (inflight.current.has('add')) {
      return;
    }
    inflight.current.add('add');
    const finalTitle = prefs.plannerAutoformat ? autoformatTitle(raw) : raw;
    const submitted = { title, notes };
    setAdding(true);
    setFormError(null);
    try {
      const intent = detectIntent(finalTitle);
      await api.createPlannerTask({
        title: finalTitle,
        date: day,
        notes: notes.trim(),
        kind: intent.primary === 'review' ? 'pr' : 'task',
        prUrl: intent.primary === 'review' ? finalTitle : '',
        repoId: effectiveRepoId,
      });
      // Keep anything typed while the request was in flight.
      if (latestDraft.current.title === submitted.title) {
        titleDraft.discard();
      }
      if (latestDraft.current.notes === submitted.notes) {
        notesDraft.discard();
        setShowNotes(false);
      }
      tasks.reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not add the task.');
    } finally {
      inflight.current.delete('add');
      setAdding(false);
    }
  }

  /** Picks a suggestion into the quick-add box and closes the list. */
  function pickSuggestion(suggestion: string) {
    setTitle(suggestion);
    setActiveSuggestion(-1);
    setSuggestionsDismissed(true);
  }

  function onTitleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeKey(e)) {
      return;
    }
    if (suggestOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActiveSuggestion((i) =>
          i < 0
            ? step === 1 ? 0 : suggestions.length - 1
            : (i + step + suggestions.length) % suggestions.length,
        );
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSuggestionsDismissed(true);
        setActiveSuggestion(-1);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && activeSuggestionId) {
        e.preventDefault();
        pickSuggestion(suggestions[activeSuggestion]);
        return;
      }
    }
    // Enter adds the task; Shift+Enter inserts a newline so tasks can span
    // multiple lines with their formatting preserved.
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void addTask();
    }
  }

  /**
   * Runs one task mutation with synchronous duplicate admission. Failures are
   * surfaced and reported as `false` so callers keep editors and drafts open.
   */
  async function mutate(key: string, run: () => Promise<unknown>): Promise<boolean> {
    if (inflight.current.has(key)) {
      return false;
    }
    inflight.current.add(key);
    setMutationError(null);
    let saved = true;
    try {
      await run();
    } catch (err) {
      setMutationError(
        err instanceof Error && err.message ? err.message : 'That change could not be saved.',
      );
      saved = false;
    } finally {
      inflight.current.delete(key);
      tasks.reload();
    }
    return saved;
  }

  function patchTask(
    id: string,
    patch: Parameters<typeof api.updatePlannerTask>[1],
  ): Promise<boolean> {
    return mutate(`task:${id}`, () => api.updatePlannerTask(id, patch));
  }

  async function confirmDelete() {
    // The confirmation dialog only exists while a delete target is set.
    const target = deleteTarget!;
    const key = `task:${target.id}`;
    if (inflight.current.has(key)) {
      return;
    }
    inflight.current.add(key);
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.removePlannerTask(target.id);
      setDeleteTarget(null);
      tasks.reload();
      window.setTimeout(() => titleRef.current?.focus(), 0);
    } catch (err) {
      setDeleteError(
        err instanceof Error && err.message ? err.message : 'Could not delete the task.',
      );
    } finally {
      inflight.current.delete(key);
      setDeleteBusy(false);
    }
  }

  /** Opens the inline editor for a task's title and notes. */
  function startEdit(task: PlannerTask) {
    setEditingId(task.id);
    setEditTitle(task.title);
    setEditNotes(task.notes);
  }

  /** Saves the edited title/notes, or discards the edit when the title is blank. */
  async function commitEdit(task: PlannerTask) {
    const title = editTitle.trim();
    if (!title) {
      setEditingId(null);
      return;
    }
    const finalTitle = prefs.plannerAutoformat ? autoformatTitle(title) : title;
    const saved = await patchTask(task.id, { title: finalTitle, notes: editNotes.trim() });
    if (saved) {
      setEditingId(null);
    }
  }

  /** Moves every unfinished task on the viewed day to the next day. */
  async function moveUnfinishedToNextDay() {
    const next = addDays(day, 1);
    // The action is disabled while every task on the day is done.
    const pending = dayTasks.filter((task) => task.status !== 'done');
    setMovingAll(true);
    try {
      await mutate('move', () =>
        Promise.all(pending.map((task) => api.updatePlannerTask(task.id, { date: next }))),
      );
    } finally {
      setMovingAll(false);
    }
  }

  /** Sends a task to the backlog, stamped with today's date. */
  async function deferToBacklog(task: PlannerTask) {
    await patchTask(task.id, { backloggedAt: todayIso() });
  }

  /** Restores a backlogged task to a chosen day and clears its backlog stamp. */
  async function restoreFromBacklog(task: PlannerTask, date: string) {
    await patchTask(task.id, { backloggedAt: null, date });
  }

  function exportDay(format: PlannerExportFormat) {
    const doc = exportPlannerTasks(dayTasks, format, formatDayLabel(day));
    downloadTextFile(doc.content, doc.mime, doc.filename);
  }

  /** Requests an AI summary of the current scope (day/month/year). */
  async function generateSummary() {
    if (automation?.canAttempt === false) return;
    setSummaryBusy(true);
    setSummaryError(null);
    try {
      const result = await api.generatePlannerSummary({
        scope: summaryScope,
        date: day,
        prompt: summaryPrompt.trim(),
      });
      setSummary(result);
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : 'Could not generate the summary.',
      );
    } finally {
      setSummaryBusy(false);
    }
  }

  /** The dated tasks that back the most recent summary (for display/export). */
  const summaryTasks = useMemo(
    () =>
      summary ? tasksForScope(allTasks, summary.scope, summary.date) : [],
    [allTasks, summary],
  );

  /** Downloads the current summary (with its dated task list) as Markdown. */
  function downloadSummaryMarkdown(result: PlannerSummaryResult) {
    downloadTextFile(
      buildSummaryMarkdown(result, tasksForScope(allTasks, result.scope, result.date)),
      'text/markdown',
      `task-tracker-summary-${result.range}.md`,
    );
  }

  /** Downloads the current summary (with its dated task list) as HTML. */
  function downloadSummaryHtml(result: PlannerSummaryResult) {
    const markdown = buildSummaryMarkdown(
      result,
      tasksForScope(allTasks, result.scope, result.date),
    );
    downloadTextFile(
      buildSummaryHtml(markdown, result.range),
      'text/html',
      `task-tracker-summary-${result.range}.html`,
    );
  }

  /** Creates the launch target, records the link on the task, and opens it. */
  async function performLaunch(task: PlannerTask, intent: PlannerIntent) {
    if (intent !== 'session' && automation?.canAttempt === false) return;
    const repo = task.repoId || effectiveRepoId;
    const retention = acquireRetention(launchRegistry, task, intent, repo);
    if (!retention) {
      setLaunchError(
        launchRegistry,
        'Too many earlier launches have an unconfirmed result. Check the workspace for them, then reload the planner.',
      );
      return;
    }
    const { key, keep } = retention;
    keep.keys ??= launchKeysFor(browserOperationKeyStore(), task, intent, repo);
    const report = (phase: string) => setLaunchPhase(launchRegistry, phase);
    report(`Starting ${INTENTS[intent].label}…`);
    try {
      const result = await launcherFor(intent)(api, task, repo, report, keep);
      report('Opening…');
      const link = linkFromIntent(result);
      await api.updatePlannerTask(task.id, { ...link, repoId: repo });
      launchRegistry.retained.delete(key);
      releaseAfterOutcome(() => keep.keys?.release());
      if (mounted.current) {
        onLaunch(result);
      }
    } catch (err) {
      if (isMissingLaunchTarget(err)) {
        launchRegistry.retained.delete(key);
        releaseAfterOutcome(() => keep.keys?.release(), KEY_RESET_WARNING);
      }
      const reuse =
        keep.feature && !(err instanceof UnknownLaunchOutcomeError)
          ? ' Retrying continues with what was already created.'
          : '';
      setLaunchError(launchRegistry, `${humanizeLaunchError(err)}${reuse}`);
    }
  }

  /** Runs `work` for `task` holding the registry's single launch slot. */
  async function withLaunchSlot(task: PlannerTask, work: () => Promise<void>) {
    if (!claimLaunchSlot(launchRegistry, task.id)) {
      return;
    }
    try {
      await work();
    } finally {
      releaseLaunchSlot(launchRegistry);
    }
  }

  function launchTask(task: PlannerTask, intent: PlannerIntent) {
    // Rows hide automated intents while blocked; performLaunch re-checks readiness.
    return withLaunchSlot(task, () => performLaunch(task, intent));
  }

  /** Re-opens a launched task, recreating its target only if it is proven gone. */
  function openTask(task: PlannerTask) {
    // Only launched tasks offer Open.
    const launchKind = task.launchKind!;
    return withLaunchSlot(task, async () => {
      setLaunchPhase(launchRegistry, 'Opening…');
      try {
        const intent = await reopenTask(api, task);
        if (mounted.current) {
          onLaunch(intent);
        }
      } catch (err) {
        if (isMissingLaunchTarget(err)) {
          // Its feature/session is gone: rebuild it standalone from the task.
          await performLaunch({ ...task, featureId: null, sessionId: null }, launchKind);
        } else {
          setLaunchError(launchRegistry, humanizeLaunchError(err));
        }
      }
    });
  }

  /** Renames the launch target; resolves true once nothing is left to retry. */
  async function renameLaunch(task: PlannerTask): Promise<boolean> {
    const name = renameValue.trim();
    if (!name || name === (task.launchLabel ?? task.title)) {
      setRenamingId(null);
      return true;
    }
    const saved = await mutate(`task:${task.id}`, async () => {
      try {
        if (task.launchKind === 'session' && task.sessionId) {
          await api.renameSession(task.sessionId, name);
        } else if (task.featureId) {
          await api.renameFeature(task.featureId, name);
        }
      } catch (err) {
        // A deleted target only needs the task's own label kept in sync.
        if (!isMissingLaunchTarget(err)) {
          throw err;
        }
      }
      await api.updatePlannerTask(task.id, { launchLabel: name });
    });
    if (saved) {
      setRenamingId(null);
    }
    return saved;
  }

  function unlink(task: PlannerTask) {
    return mutate(`task:${task.id}`, () =>
      api.updatePlannerTask(task.id, {
        launchKind: null,
        featureId: null,
        sessionId: null,
        launchLabel: null,
      }),
    );
  }

  const DetectedIcon = INTENTS[detected.primary].Icon;

  const deleteDialog = deleteTarget ? (
    <ConfirmDialog
      title="Delete task?"
      message={
        <p>
          &ldquo;{deleteTarget.title}&rdquo; will be permanently deleted. This
          cannot be undone.
          {deleteTarget.launchKind || deleteTarget.featureId || deleteTarget.sessionId
            ? ' Its linked workspace feature and sessions are not deleted and stay in the workspace.'
            : ''}
        </p>
      }
      busy={deleteBusy}
      error={deleteError}
      onConfirm={() => void confirmDelete()}
      onCancel={() => setDeleteTarget(null)}
    />
  ) : null;

  if (mode === 'backlog') {
    return (
      <>
        <BacklogView
          tasks={backlogTasks}
          onBack={() => setMode('planner')}
          onRestore={(task, date) => void restoreFromBacklog(task, date)}
          onDelete={(task) => {
            setDeleteError(null);
            setDeleteTarget(task);
          }}
          error={tasks.error}
        />
        <ErrorText error={launchError} />
        {deleteDialog}
      </>
    );
  }

  if (mode === 'meetings') {
    return (
      <div className="planner planner-meetings-mode">
        <header className="planner-masthead">
          <div className="planner-brandbar">
            <div className="page-header-main">
              <IconBadge icon={<PlannerIcon size={22} />} tone="ai" size="md" glow />
              <h1 className="page-title planner-brand-title">Task Tracker</h1>
              <PlannerTabs value="meetings" onChange={(tab) => setMode(tab === 'meetings' ? 'meetings' : 'planner')} />
            </div>
          </div>
        </header>
        <Suspense fallback={<p role="status" className="muted">Loading meetings…</p>}>
          <PlannerMeetings onOpenTask={(date) => {
            setDay(date);
            setMode('planner');
            tasks.reload();
          }} />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="planner">
      <AutomationReadinessNotice />
      <header className="planner-masthead">
        <div className="planner-brandbar">
          <div className="page-header-main">
            <IconBadge icon={<PlannerIcon size={22} />} tone="ai" size="md" glow />
            <h1 className="page-title planner-brand-title">Task Tracker</h1>
            <PlannerTabs value="tasks" onChange={(tab) => setMode(tab === 'meetings' ? 'meetings' : 'planner')} />
          </div>
          <div className="planner-toolbar-actions">
            <PlannerTrackingControl onUpdated={tasks.reload} />
            <label className="planner-repo">
              Repository
              <select
                value={effectiveRepoId ?? ''}
                onChange={(e) => setRepoId(e.target.value)}
                aria-label="Repository for launches"
              >
                <option value="">None</option>
                {repoList.map((repo) => (
                  <option key={repo.id} value={repo.id}>
                    {repo.name}
                  </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="planner-tool-btn"
            onClick={() => void moveUnfinishedToNextDay()}
            disabled={movingAll || unfinishedCount === 0}
            title="Move every unfinished task to tomorrow"
          >
            <ChevronRightIcon size={14} /> Move unfinished
          </button>
          <div className="planner-export" ref={exportRef}>
            <button
              type="button"
              className="planner-tool-btn"
              onClick={() => setExportOpen((open) => !open)}
              disabled={allTasks.length === 0}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              title="Export work"
            >
              <ExportIcon size={14} /> Export
              <ChevronDownIcon size={13} />
            </button>
            {exportOpen && (
              <div className="planner-export-menu" role="menu">
                {EXPORT_FORMATS.map(({ format, label }) => (
                  <button
                    key={format}
                    type="button"
                    role="menuitem"
                    className="planner-export-item"
                    disabled={dayTasks.length === 0}
                    onClick={() => {
                      exportDay(format);
                      setExportOpen(false);
                    }}
                    title={`Export this day as ${label}`}
                  >
                    {label}
                  </button>
                ))}
                <button type="button" role="menuitem" className="planner-export-item" onClick={() => {
                  setTrackedExportDate(day);
                  setTrackedExportOpen(true);
                  setExportOpen(false);
                }}>Tracked work by period...</button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="planner-tool-btn"
            onClick={() => setMode('backlog')}
            title="Open the backlog"
          >
            Backlog
            {backlogTasks.length > 0 && (
              <span className="planner-backlog-count">{backlogTasks.length}</span>
            )}
          </button>
          <button
            type="button"
            className="planner-tool-btn"
            onClick={() => setImportOpen(true)}
            title="Import tasks from Azure DevOps or GitHub"
          >
            <ImportIcon size={14} />
            <span>Import</span>
          </button>
          {automation?.canAttempt !== false && <button
            type="button"
            className="planner-ai-trigger"
            onClick={() => setSummaryOpen(true)}
            aria-label="AI summary"
            title="Summarize these tasks with AI"
          >
            <AiIcon size={15} />
            <span>AI summary</span>
          </button>}
          </div>
        </div>
        <div className="planner-date-nav">
          <button
            type="button"
            className="icon-button planner-date-arrow"
            onClick={() => setDay((d) => addDays(d, -1))}
            aria-label="Previous day"
            title="Previous day"
          >
            <ChevronLeftIcon size={20} />
          </button>
          <div className="planner-date-hero">
            <span className="planner-date-weekday">{dayParts.weekday}</span>
            <h2 className={dateTitleClass} key={day}>
              {dayParts.date}
            </h2>
            <span className={`planner-date-rel${isToday ? ' is-today' : ''}`}>
              {dayRelative}
            </span>
            <input
              type="date"
              className="planner-date-picker"
              value={day}
              onChange={(e) => {
                if (isIsoDate(e.target.value)) {
                  setDay(e.target.value);
                }
              }}
              aria-label="Jump to date"
            />
          </div>
          <button
            type="button"
            className="icon-button planner-date-arrow"
            onClick={() => setDay((d) => addDays(d, 1))}
            aria-label="Next day"
            title="Next day"
          >
            <ChevronRightIcon size={20} />
          </button>
          {!isToday && (
            <button
              type="button"
              className="planner-today-btn"
              onClick={() => setDay(todayIso())}
            >
              Today
            </button>
          )}
        </div>
      </header>

      <section className="planner-hero">
        <div className="planner-hero-row">
          <PlannerIcon size={18} className="planner-hero-icon" />
          <div className="planner-hero-field">
            <textarea
              ref={titleRef}
              rows={1}
              className="planner-hero-input"
              placeholder="What are you working on?"
              value={title}
              onChange={(e) => changeTitle(e.target.value)}
              onFocus={() => setTitleFocused(true)}
              onBlur={() => window.setTimeout(() => setTitleFocused(false), 120)}
              onKeyDown={onTitleKeyDown}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={suggestOpen}
              aria-controls="planner-suggest-list"
              aria-activedescendant={activeSuggestionId}
              aria-label="New task"
            />
            {suggestOpen && (
              <ul className="planner-suggest" role="listbox" id="planner-suggest-list" aria-label="Suggestions">
                {suggestions.map((suggestion, index) => (
                  <li key={suggestion} role="presentation">
                    <button
                      type="button"
                      role="option"
                      id={`planner-suggest-${index}`}
                      aria-selected={index === activeSuggestion}
                      tabIndex={-1}
                      className={`planner-suggest-item${index === activeSuggestion ? ' is-active' : ''}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickSuggestion(suggestion);
                      }}
                    >
                      {suggestion}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            className="primary planner-hero-add"
            onClick={() => void addTask()}
            disabled={adding}
          >
            <PlusIcon size={16} /> Add
          </button>
          <button
            type="button"
            className="planner-hero-import"
            onClick={() => setImportOpen(true)}
            title="Import tasks from Azure DevOps or GitHub"
          >
            <ImportIcon size={16} /> Import
          </button>
        </div>
        <div className="planner-hero-foot">
          {title.trim() ? (
            <span className={`planner-chip kind-${detected.primary}`}>
              <DetectedIcon size={13} /> {INTENTS[detected.primary].verb}
            </span>
          ) : (
            <span className="planner-chip is-ghost">
              Type a task — I&rsquo;ll suggest the best way to start it
            </span>
          )}
          <button
            type="button"
            className="planner-notes-toggle"
            onClick={() => setShowNotes((v) => !v)}
          >
            {showNotes ? 'Hide details' : '+ Add details'}
          </button>
        </div>
        {showNotes && (
          <textarea
            className="planner-notes-input"
            placeholder="Extra context, links, acceptance criteria…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            aria-label="Task details"
          />
        )}
        <ErrorText error={formError} />
        <ErrorText error={draftBackupError} />
      </section>

      <ErrorText error={tasks.error} />
      <ErrorText error={launchError} />

      <div className="planner-day-viewport">
      {tasks.loading && tasks.data && <LoadingStatus label="Refreshing planner; showing saved snapshot" />}
      <div className={dayContentClass} key={day}>
        {dayTasks.length === 0 ? tasks.error ? (
          <p role="status">Tasks could not be loaded. The list is unknown, not empty. You can still add a task above. <Button variant="ghost" onClick={tasks.reload}><RefreshIcon size={13} /> Retry loading tasks</Button></p>
        ) : tasks.loading && !tasks.data ? <BrandedLoader title="Loading planner" detail="Reading planned tasks and repositories"
          progress={{ completed: Number(!tasks.loading) + Number(!repos.loading), total: 2 }} /> : (
        <EmptyState
          title="Nothing planned for this day"
          description="Add a task above. Use the arrows to plan ahead or backfill a past day."
          icon={<PlannerIcon size={28} />}
        />
      ) : (
        <ul className="planner-list">
          {dayTasks.map((task) => (
            <PlannerRow
              key={task.id}
              task={task}
              busy={busyTaskId === task.id}
              launchLocked={busyTaskId !== null}
              automationBlocked={automation?.canAttempt === false}
              busyPhase={busyTaskId === task.id ? busyPhase : null}
              renaming={renamingId === task.id}
              renameValue={renameValue}
              onRenameValue={setRenameValue}
              editing={editingId === task.id}
              editTitle={editTitle}
              editNotes={editNotes}
              onEditTitle={setEditTitle}
              onEditNotes={setEditNotes}
              onStartEdit={() => startEdit(task)}
              onCommitEdit={() => void commitEdit(task)}
              onCancelEdit={() => setEditingId(null)}
              onToggleDone={() =>
                void patchTask(task.id, {
                  status: task.status === 'done' ? 'open' : 'done',
                })
              }
              onDefer={() => void deferToBacklog(task)}
              onLaunch={(intent) => void launchTask(task, intent)}
              onOpen={() => void openTask(task)}
              onStartRename={() => {
                setRenamingId(task.id);
                setRenameValue(task.launchLabel ?? task.title);
              }}
              onCommitRename={() => renameLaunch(task)}
              onCancelRename={() => setRenamingId(null)}
              onUnlink={() => void unlink(task)}
              onDelete={() => {
                setDeleteError(null);
                setDeleteTarget(task);
              }}
            />
          ))}
        </ul>
      )}
      </div>
      </div>

      {importOpen && (
        <PlannerImportDialog
          api={api}
          repos={repoList}
          date={day}
          onClose={() => setImportOpen(false)}
          onProgress={() => tasks.reload()}
          onImported={() => {
            setImportOpen(false);
          }}
        />
      )}

      {trackedExportOpen && <Modal title="Export tracked work" onClose={() => setTrackedExportOpen(false)}>
        <p>Download generated tracked work without another AI request. Uses the assigned Planner date across all repositories,
          including open and completed tasks. Backlogged and deleted tasks are excluded.</p>
        <label>Export period
          <select className="input" value={trackedExportPeriod}
            onChange={(event) => setTrackedExportPeriod(event.target.value as TrackedWorkExportPeriod)}>
            <option value="day">Day</option><option value="week">Week (Monday-Sunday)</option><option value="year">Year</option>
          </select>
        </label>
        <label>Reference date
          <input className="input" type="date" value={trackedExportDate}
            onChange={(event) => setTrackedExportDate(event.target.value)} />
        </label>
        {!trackedExport ? <p role="alert">Choose a valid reference date.</p> : <p role="status">
          {trackedExport.from === trackedExport.through ? trackedExport.from : `${trackedExport.from} through ${trackedExport.through}`}
          {' · '}{trackedExport.tasks.length} tracked task{trackedExport.tasks.length === 1 ? '' : 's'}.
          {!trackedExport.tasks.length && ' No tracked work in this period.'}
        </p>}
        <p className="field-hint">Exports include task notes and current status. Reported completion is not independently verified.
          Raw session transcripts and tracking evidence are not included.</p>
        <div className="planner-summary-downloads">
          {EXPORT_FORMATS.map(({ format, label }) => <button key={format} type="button" className="planner-export-btn"
            disabled={!trackedExport?.tasks.length} onClick={() => {
              const doc = exportPlannerTasks(trackedExport!.tasks, format, `Tracked work ${trackedExport!.label}`);
              downloadTextFile(doc.content, doc.mime, doc.filename);
            }}>Download {label}</button>)}
        </div>
      </Modal>}
      {summaryOpen && (
        <Modal title="AI task summary" size="lg" onClose={() => setSummaryOpen(false)}>
          <div className="planner-summary-head">
            <div className="planner-summary-scope" role="tablist" aria-label="Summary scope">
              {SUMMARY_SCOPES.map(({ scope, label }) => (
                <button
                  key={scope}
                  type="button"
                  role="tab"
                  aria-selected={summaryScope === scope}
                  className={
                    summaryScope === scope
                      ? 'planner-summary-scope-btn is-active'
                      : 'planner-summary-scope-btn'
                  }
                  onClick={() => changeSummaryScope(scope)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        <label
          className="planner-summary-prompt-label"
          htmlFor="planner-summary-prompt"
        >
          Ask the AI how to summarize these tasks
        </label>
        <textarea
          id="planner-summary-prompt"
          className="planner-summary-prompt"
          value={summaryPrompt}
          onChange={(e) => setSummaryPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isImeKey(e) && !summaryBusy) {
              e.preventDefault();
              void generateSummary();
            }
          }}
          placeholder="e.g. focus on blockers, group by repo, highlight what shipped…"
          rows={8}
          aria-label="Summary guidance"
        />
        {summaryGuidance && summaryPrompt !== summaryGuidance[summaryScope] && (
          <button type="button" className="planner-summary-reset"
            onClick={() => setSummaryPrompt(summaryGuidance[summaryScope])}>
            Reset to the recommended prompt
          </button>
        )}
        <div className="planner-summary-actions">
          <button
            type="button"
            className="planner-ai-trigger is-generate"
            onClick={() => void generateSummary()}
            disabled={summaryBusy}
          >
            <AiMagicIcon size={15} />
            {summaryBusy ? 'Generating…' : 'Generate summary'}
          </button>
          {summary && (
            <div className="planner-summary-downloads">
              <button
                type="button"
                className="history-detail-tool is-icon tone-markdown"
                onClick={() => downloadSummaryMarkdown(summary)}
                title="Download the summary as Markdown"
                aria-label="Download the summary as Markdown"
              >
                <DownloadMarkdownIcon size={15} />
              </button>
              <button
                type="button"
                className="history-detail-tool is-icon tone-html"
                onClick={() => downloadSummaryHtml(summary)}
                title="Download the summary as HTML"
                aria-label="Download the summary as HTML"
              >
                <DownloadHtmlIcon size={15} />
              </button>
            </div>
          )}
        </div>
        <ErrorText error={summaryError} />
        {summary && (
          <div className="planner-summary-result">
            <div className="planner-summary-meta">
              {summary.range} · {summary.taskCount} task
              {summary.taskCount === 1 ? '' : 's'}
            </div>
            <div
              className="planner-summary-rendered"
              dangerouslySetInnerHTML={{
                __html: renderMarkdownComment(summary.content),
              }}
            />
            {summaryTasks.length > 0 && (
              <div className="planner-summary-tasks">
                <div className="planner-summary-tasks-head">Task list</div>
                <ul>
                  {summaryTasks.map((t) => (
                    <li
                      key={t.id}
                      className={t.status === 'done' ? 'is-done' : ''}
                    >
                      <span className="planner-summary-task-date">{t.date}</span>
                      <span className="planner-summary-task-title">{t.title}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        </Modal>
      )}
      {deleteDialog}
    </div>
  );
}

function BacklogView({
  tasks,
  onBack,
  onRestore,
  onDelete,
  error,
}: {
  tasks: PlannerTask[];
  onBack: () => void;
  onRestore: (task: PlannerTask, date: string) => void;
  onDelete: (task: PlannerTask) => void;
  error: string | null;
}) {
  return (
    <div className="planner">
      <header className="planner-header">
        <h1>
          <button
            type="button"
            className="icon-button"
            onClick={onBack}
            aria-label="Back to planner"
            title="Back to planner"
          >
            <ChevronLeftIcon size={18} />
          </button>
          Backlog
        </h1>
        <p className="muted">
          Tasks you deferred, stamped with the day they were parked. Restore one
          to today or pick any other day to bring it back into the plan.
        </p>
      </header>

      <ErrorText error={error} />

      {tasks.length === 0 ? (
        <EmptyState
          title="The backlog is empty"
          description="Defer a task from the planner to park it here for later."
          icon={<PlannerIcon size={28} />}
        />
      ) : (
        <ul className="planner-list">
          {tasks.map((task) => (
            <BacklogRow
              key={task.id}
              task={task}
              onRestore={(date) => onRestore(task, date)}
              onDelete={() => onDelete(task)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function BacklogRow({
  task,
  onRestore,
  onDelete,
}: {
  task: PlannerTask;
  onRestore: (date: string) => void;
  onDelete: () => void;
}) {
  const [date, setDate] = useState(() => todayIso());

  return (
    <li className="planner-item">
      <div className="planner-item-body">
        <span className="planner-item-title">{task.title}</span>
        {task.automaticallyTracked && <PlannerTaskEvidence taskId={task.id} />}
        <span className="planner-item-notes">Backlogged {task.backloggedAt}</span>
      </div>
      <div className="planner-item-side">
        <input
          type="date"
          className="planner-item-date"
          value={date}
          onChange={(e) => {
            if (isIsoDate(e.target.value)) {
              setDate(e.target.value);
            }
          }}
          aria-label={`Restore date for "${task.title}"`}
          title="Pick the day to restore to"
        />
        <button
          type="button"
          className="planner-tool-btn"
          onClick={() => onRestore(date)}
          title="Restore to the chosen day"
        >
          Restore
        </button>
        <button
          type="button"
          className="icon-button planner-mini"
          onClick={onDelete}
          aria-label={`Delete "${task.title}"`}
          title="Delete"
        >
          <TrashIcon size={14} />
        </button>
      </div>
    </li>
  );
}

function PlannerRow({
  task,
  busy,
  launchLocked,
  automationBlocked,
  busyPhase,
  renaming,
  renameValue,
  onRenameValue,
  editing,
  editTitle,
  editNotes,
  onEditTitle,
  onEditNotes,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onToggleDone,
  onDefer,
  onLaunch,
  onOpen,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onUnlink,
  onDelete,
}: {
  task: PlannerTask;
  busy: boolean;
  /** Another task's launch holds the single launch slot. */
  launchLocked: boolean;
  automationBlocked?: boolean;
  busyPhase: string | null;
  renaming: boolean;
  renameValue: string;
  onRenameValue: (value: string) => void;
  editing: boolean;
  editTitle: string;
  editNotes: string;
  onEditTitle: (value: string) => void;
  onEditNotes: (value: string) => void;
  onStartEdit: () => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onToggleDone: () => void;
  onDefer: () => void;
  onLaunch: (intent: PlannerIntent) => void;
  onOpen: () => void;
  onStartRename: () => void;
  onCommitRename: () => Promise<boolean>;
  onCancelRename: () => void;
  onUnlink: () => void;
  onDelete: () => void;
}) {
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const renameSettled = useRef(false);
  const wasEditing = useRef(false);
  const wasRenaming = useRef(false);
  // Return focus to the control that opened an editor once it closes.
  useEffect(() => {
    if (wasEditing.current && !editing) {
      editButtonRef.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);
  useEffect(() => {
    if (renaming) {
      renameSettled.current = false;
    } else if (wasRenaming.current) {
      renameButtonRef.current?.focus();
    }
    wasRenaming.current = renaming;
  }, [renaming]);
  const commitRename = () => {
    renameSettled.current = true;
    void onCommitRename().then((saved) => {
      if (!saved) {
        renameSettled.current = false;
      }
    });
  };
  const launched = task.launchKind;
  const LaunchedIcon = launched ? INTENTS[launched].Icon : SessionIcon;
  const statusNode =
    busy && busyPhase ? (
      <span className="planner-launch-status" role="status">
        <span className="planner-launch-spinner" aria-hidden="true" />
        <span className="planner-launch-status-text">{busyPhase}</span>
      </span>
    ) : null;

  if (editing) {
    return (
      <li className="planner-item is-editing">
        <div className="planner-item-edit">
          <input
            type="text"
            className="planner-edit-title"
            value={editTitle}
            autoFocus
            onChange={(e) => onEditTitle(e.target.value)}
            onKeyDown={(e) => {
              if (isImeKey(e)) {
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                onCommitEdit();
              } else if (e.key === 'Escape') {
                onCancelEdit();
              }
            }}
            aria-label="Edit task title"
            placeholder="Task title"
          />
          <textarea
            className="planner-edit-notes"
            value={editNotes}
            onChange={(e) => onEditNotes(e.target.value)}
            onKeyDown={(e) => {
              if (isImeKey(e)) {
                return;
              }
              if (e.key === 'Escape') {
                onCancelEdit();
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                onCommitEdit();
              }
            }}
            rows={2}
            aria-label="Edit task notes"
            placeholder="Notes (optional)"
          />
          <div className="planner-edit-actions">
            <button
              type="button"
              className="planner-ai-trigger is-generate"
              onClick={onCommitEdit}
            >
              <CheckIcon size={14} /> Save
            </button>
            <button
              type="button"
              className="planner-tool-btn"
              onClick={onCancelEdit}
            >
              Cancel
            </button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <li className={`planner-item ${task.status === 'done' ? 'is-done' : ''}`.trim()}>
      <input
        type="checkbox"
        className="planner-check"
        checked={task.status === 'done'}
        onChange={onToggleDone}
        aria-label={`Mark "${task.title}" done`}
      />
      <div className="planner-item-body">
        <button
          type="button"
          className="planner-item-title"
          onClick={onStartEdit}
          title="Click to edit this task"
        >
          {task.title}
        </button>
        {task.notes && <span className="planner-item-notes">{task.notes}</span>}
        {task.automaticallyTracked && <PlannerTaskEvidence taskId={task.id} />}
      </div>

      <div className="planner-item-side">
        {statusNode ? (
          statusNode
        ) : launched ? (
          <div className={`planner-launched kind-${launched}`}>
            {renaming ? (
              <input
                type="text"
                className="planner-rename"
                value={renameValue}
                autoFocus
                onChange={(e) => onRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeKey(e)) {
                    return;
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename();
                  } else if (e.key === 'Escape') {
                    renameSettled.current = true;
                    onCancelRename();
                  }
                }}
                onBlur={() => {
                  if (!renameSettled.current) {
                    commitRename();
                  }
                }}
                aria-label="Rename"
              />
            ) : (
              <button
                type="button"
                className="planner-open"
                onClick={onOpen}
                disabled={busy || launchLocked}
                title={`Open ${INTENTS[launched].label}`}
              >
                <LaunchedIcon size={14} />
                <span className="planner-open-label">
                  {task.launchLabel || INTENTS[launched].label}
                </span>
              </button>
            )}
            {!renaming && (
              <>
                <button
                  type="button"
                  ref={renameButtonRef}
                  className="icon-button planner-mini"
                  onClick={onStartRename}
                  aria-label="Rename"
                  title="Rename"
                >
                  <PencilIcon size={13} />
                </button>
                <button
                  type="button"
                  className="icon-button planner-mini"
                  onClick={onUnlink}
                  aria-label="Unlink"
                  title="Unlink"
                >
                  <CloseIcon size={13} />
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="planner-actions">
            {actionsForTask(task).filter((intent) => !automationBlocked || intent === 'session').map((intent, index) => {
              const { label, Icon } = INTENTS[intent];
              return (
                <button
                  key={intent}
                  type="button"
                  className={`planner-action kind-${intent} ${
                    index === 0 ? 'is-primary' : ''
                  }`.trim()}
                  onClick={() => onLaunch(intent)}
                  disabled={busy || launchLocked}
                  title={INTENTS[intent].verb}
                >
                  <Icon size={14} /> {label}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          ref={editButtonRef}
          className="icon-button planner-mini"
          onClick={onStartEdit}
          disabled={busy}
          aria-label={`Edit "${task.title}"`}
          title="Edit task"
        >
          <PencilIcon size={14} />
        </button>
        <button
          type="button"
          className="icon-button planner-mini"
          onClick={onDefer}
          disabled={busy}
          aria-label={`Defer "${task.title}" to backlog`}
          title="Defer to backlog"
        >
          <CalendarIcon size={14} />
        </button>
        <button
          type="button"
          className="icon-button planner-mini"
          onClick={onDelete}
          disabled={busy}
          aria-label={`Delete "${task.title}"`}
          title="Delete"
        >
          <TrashIcon size={14} />
        </button>
      </div>
    </li>
  );
}
