import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVisibleInterval } from '../../hooks/use-visible-interval.js';
import { useApi } from '../../app/api-context.js';
import { TerminalView } from '../../components/terminal-view.js';
import { MermaidDiagram } from '../../components/mermaid-diagram.js';
import { Button } from '../../components/ui.js';
import { ActivityIcon, AiMagicIcon, CheckIcon, ExportIcon, LaunchIcon, RestoreIcon } from '../../components/icons.js';
import { ApiError } from '../../lib/api.js';
import { renderMarkdownComment } from '../../lib/markdown.js';
import { withOperationKey } from '../../lib/operation-keys.js';
import {
  adoptedProblem,
  agentPlanFilename,
  buildAgentReadyPlan,
  consolePreview,
  mergeLivePlan,
  shouldRefreshLivePlan,
  splitMermaid,
} from '../../lib/plan-studio.js';
import { requestTerminalInsert } from '../../lib/terminal-insert.js';
import type { Feature, NewTaskLivePlan, NewTaskLivePlanSuggestion, NewTaskRun } from '../../lib/types.js';

const CONSOLE_KEY_PREFIX = 'cw-new-task-console';
const POLL_MS = 1_500;
const PLAN_TICK_MS = 1_000;

/** First message the planning console receives: plan only, no edits. */
export const PLANNING_CONSOLE_PROMPT = [
  'We are planning a change in this repository together; do not edit any files yet.',
  'Ask what I want to build, explore the relevant code, point out risks and gaps,',
  'and help me reach a concrete, agreed plan.',
].join(' ');

const KIND_META: Record<NewTaskLivePlanSuggestion['kind'], { glyph: string; label: string }> = {
  question: { glyph: '?', label: 'Question' },
  'next-step': { glyph: '→', label: 'Next step' },
  risk: { glyph: '!', label: 'Risk' },
};

function readSavedSession(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveSession(key: string, sessionId: string): void {
  try {
    window.localStorage.setItem(key, sessionId);
  } catch {
    // Storage is optional: the console still works for this visit.
  }
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

function PlanPreview({ plan }: { plan: string }) {
  const segments = useMemo(() => splitMermaid(plan), [plan]);
  return (
    <div className="plan-studio-plan-body">
      {segments.map((segment, index) => segment.kind === 'mermaid'
        ? <MermaidDiagram key={`m${index}`} code={segment.code} label="Plan flow" />
        : <div key={`t${index}`} className="markdown-body" dangerouslySetInnerHTML={{ __html: renderMarkdownComment(segment.text) }} />)}
    </div>
  );
}

/**
 * The New Task plan studio: the planning console on the left; on the right a
 * live preview of the discussion, the agent-ready plan a metasession keeps in
 * sync with it, and suggested next questions that type into the console.
 */
export function PlanStudio({ feature, attachmentId, autoStart, disabled, onAdopted }: {
  feature: Feature;
  attachmentId: string;
  /** Start the console automatically when none is saved (a freshly added task). */
  autoStart: boolean;
  disabled?: boolean;
  onAdopted: (run: NewTaskRun) => void;
}) {
  const api = useApi();
  const storageKey = `${CONSOLE_KEY_PREFIX}:${feature.id}:${attachmentId}`;
  const [sessionId, setSessionId] = useState<string | null>(() => readSavedSession(storageKey));
  const [starting, setStarting] = useState(false);
  const [consoleText, setConsoleText] = useState('');
  const [consoleEnded, setConsoleEnded] = useState(false);
  const [livePlan, setLivePlan] = useState<NewTaskLivePlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planUpdatedAt, setPlanUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adopting, setAdopting] = useState(false);
  const changedAtRef = useRef(Date.now());
  const plannedLengthRef = useRef<number | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const autoStartedRef = useRef(false);

  const startConsole = useCallback(async () => {
    setStarting(true);
    setError(null);
    try {
      const input = { kind: 'dev' as const, prompt: PLANNING_CONSOLE_PROMPT };
      const session = await withOperationKey(`session.create:${feature.id}`, input, 'session', (operation) =>
        api.createTerminalSession(feature.id, input, operation));
      saveSession(storageKey, session.id);
      setSessionId(session.id);
      setConsoleEnded(false);
      setConsoleText('');
      plannedLengthRef.current = null;
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setStarting(false);
    }
  }, [api, feature.id, storageKey]);

  useEffect(() => {
    if (!autoStart || sessionId || autoStartedRef.current || disabled) return;
    autoStartedRef.current = true;
    void startConsole();
  }, [autoStart, sessionId, disabled, startConsole]);

  // Real-time preview: poll the console's recent text (cheap, no AI).
  const consolePollRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!sessionId || consoleEnded) return;
    let controller: AbortController | null = null;
    const poll = async () => {
      if (document.visibilityState === 'hidden') return;
      controller = new AbortController();
      try {
        const { text } = await api.getNewTaskConsole(feature.id, attachmentId, sessionId, controller.signal);
        setConsoleText((previous) => {
          if (previous !== text) changedAtRef.current = Date.now();
          return text;
        });
      } catch (err: unknown) {
        // Only "not running" ends the console; transient failures retry on the next poll.
        if (err instanceof ApiError && err.status === 400) setConsoleEnded(true);
      }
    };
    void poll();
    consolePollRef.current = poll;
    return () => {
      controller?.abort();
    };
  }, [api, feature.id, attachmentId, sessionId, consoleEnded]);
  useVisibleInterval(() => void consolePollRef.current!(), sessionId && !consoleEnded ? POLL_MS : null);

  const runLivePlan = useCallback(async () => {
    const controller = new AbortController();
    planAbortRef.current = controller;
    const length = consoleText.length;
    setPlanning(true);
    setError(null);
    try {
      const result = await api.livePlanNewTask(feature.id, attachmentId, {
        sessionId,
        previousPlan: livePlan?.plan || undefined,
      }, controller.signal);
      plannedLengthRef.current = length;
      setLivePlan((previous) => mergeLivePlan(previous, result));
      setPlanUpdatedAt(Date.now());
    } catch (err: unknown) {
      plannedLengthRef.current = length;
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      planAbortRef.current = null;
      setPlanning(false);
    }
  }, [api, feature.id, attachmentId, sessionId, consoleText.length, livePlan?.plan]);

  // One metasession turn at a time, after the discussion pauses.
  useEffect(() => {
    if (!sessionId || disabled) return;
    const timer = window.setInterval(() => {
      if (shouldRefreshLivePlan({
        length: consoleText.length,
        plannedLength: plannedLengthRef.current,
        changedAt: changedAtRef.current,
        now: Date.now(),
        inFlight: planAbortRef.current !== null,
      })) void runLivePlan();
    }, PLAN_TICK_MS);
    return () => window.clearInterval(timer);
  }, [sessionId, disabled, consoleText.length, runLivePlan]);

  useEffect(() => () => planAbortRef.current?.abort(), []);

  const insertSuggestion = (suggestion: NewTaskLivePlanSuggestion) => {
    if (sessionId && requestTerminalInsert(sessionId, suggestion.prompt)) {
      setNotice('Added to the console — edit it or press Enter to send.');
    } else {
      setNotice('The console is not ready yet; the suggestion was not inserted.');
    }
  };

  const title = livePlan?.title?.trim() || `${feature.name} — New Task`;
  // Download and adopt are only enabled once a plan exists.
  const download = () => {
    const current = livePlan!;
    const markdown = buildAgentReadyPlan({
      title, summary: current.summary, problem: current.problem, plan: current.plan,
      generatedAt: new Date().toISOString(),
    });
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = agentPlanFilename(title);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const adopt = async () => {
    const current = livePlan!;
    setAdopting(true);
    setError(null);
    try {
      const { run } = await api.adoptNewTaskPlan(feature.id, attachmentId, {
        problem: adoptedProblem(current, title),
        context: current.summary ?? '',
        plan: current.plan,
        title: current.title,
        summary: current.summary,
      });
      onAdopted(run);
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setAdopting(false);
    }
  };

  const preview = useMemo(() => consolePreview(consoleText, 14), [consoleText]);
  const hasPlan = !!livePlan?.plan;
  const suggestions = livePlan?.suggestions ?? [];

  return (
    <section className="plan-studio" aria-label="Plan studio">
      <div className="plan-studio-console">
        <header className="plan-studio-pane-head">
          <span className="plan-studio-pane-title"><LaunchIcon size={14} /> Planning console</span>
          {sessionId && !consoleEnded && <span className="plan-studio-live-dot" aria-label="Console live" />}
        </header>
        {sessionId && !consoleEnded ? (
          <div className="plan-studio-terminal">
            <TerminalView key={sessionId} sessionId={sessionId} onExit={() => setConsoleEnded(true)} />
          </div>
        ) : (
          <div className="plan-studio-empty">
            <p>
              {consoleEnded
                ? 'The planning console has ended. Start a new one to keep discussing; your plan stays here.'
                : 'Discuss the task with the CLI here. The plan on the right updates as you talk.'}
            </p>
            <Button onClick={() => void startConsole()} disabled={starting || disabled}>
              {consoleEnded ? <RestoreIcon size={14} /> : <LaunchIcon size={14} />}
              {starting ? 'Starting console…' : consoleEnded ? 'Start a new console' : 'Start planning console'}
            </Button>
          </div>
        )}
      </div>

      <div className="plan-studio-side">
        <section className="plan-studio-card plan-studio-live" aria-label="Live discussion">
          <header className="plan-studio-pane-head">
            <span className="plan-studio-pane-title"><ActivityIcon size={14} /> Live discussion</span>
          </header>
          {preview.length > 0 ? (
            <pre className="plan-studio-live-text" aria-live="polite">{preview.join('\n')}</pre>
          ) : (
            <p className="muted plan-studio-hint">What you and the CLI write appears here in real time.</p>
          )}
        </section>

        <section className={`plan-studio-card plan-studio-plan${planning ? ' is-updating' : ''}`} aria-label="Plan" aria-busy={planning}>
          <header className="plan-studio-pane-head">
            <span className="plan-studio-pane-title"><AiMagicIcon size={14} /> {hasPlan ? title : 'Plan'}</span>
            <span className="plan-studio-status" role="status">
              {planning ? 'Updating…' : planUpdatedAt ? 'Up to date' : ''}
            </span>
          </header>
          {hasPlan
            ? <PlanPreview plan={livePlan!.plan} />
            : <p className="muted plan-studio-hint">{planning ? 'Drafting the first plan from your discussion…' : 'The plan appears once there is enough discussion to plan from.'}</p>}
          <div className="plan-studio-actions">
            <Button variant="secondary" onClick={() => void runLivePlan()} disabled={planning || disabled || (!sessionId && !hasPlan)}>
              <RestoreIcon size={14} /> Update now
            </Button>
            <Button variant="secondary" onClick={download} disabled={!hasPlan}>
              <ExportIcon size={14} /> Download plan
            </Button>
            <Button onClick={() => void adopt()} disabled={!hasPlan || adopting || planning || disabled}>
              <CheckIcon size={14} /> {adopting ? 'Preparing…' : 'Use this plan'}
            </Button>
          </div>
        </section>

        <section className="plan-studio-card plan-studio-suggestions" aria-label="Suggested next">
          <header className="plan-studio-pane-head">
            <span className="plan-studio-pane-title">Suggested next</span>
          </header>
          {suggestions.length > 0 ? (
            <ul className="plan-studio-chips">
              {suggestions.map((suggestion) => (
                <li key={suggestion.text}>
                  <button
                    type="button"
                    className={`plan-studio-chip is-${suggestion.kind}`}
                    onClick={() => insertSuggestion(suggestion)}
                    disabled={!sessionId || consoleEnded}
                    title={`${KIND_META[suggestion.kind].label}: insert into the console`}
                  >
                    <span className="plan-studio-chip-kind" aria-hidden="true">{KIND_META[suggestion.kind].glyph}</span>
                    {suggestion.text}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted plan-studio-hint">Questions and next steps appear here as the discussion evolves.</p>
          )}
          {notice && <p className="plan-studio-notice" role="status">{notice}</p>}
        </section>
        {error && <p className="plan-studio-error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
