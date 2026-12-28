import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { progressFill } from '../../lib/progress.js';
import { useApi } from '../../app/api-context.js';
import { Insights, ExecutionTimeline } from '../monitoring/insights.js';
import { OperationInsights } from '../meta-operations/operation-insights.js';
import { useAutomationReadiness } from '../../app/automation-readiness.js';
import type { LiveState } from '../../lib/stream.js';
import { useAutomations } from '../../hooks/use-automations.js';
import type {
  Automation,
  AutomationRun,
  RunAutomationInput,
  Subagent,
} from '../../lib/types.js';
import {
  groupAutomations,
  sortSubagents,
  statusLabel,
  modeLabel,
  monitorMotion,
  subagentStatusLabel,
  describeCheck,
  intervalLabel,
  nextRunLabel,
  runCountLabel,
  originLabel,
  canPause,
  canResume,
  canCancel,
  canRunNow,
  needsAuth,
  progressPercent,
  etaLabel,
  activeStepLabel,
  intervalOptions,
  snapIntervalMs,
  runStatusLabel,
  runSummary,
  describeCheckFailure,
  isOverdue,
  inFlightPhase,
  inFlightLabel,
  outputPreview,
  latestOutputRun,
  runDurationLabel,
} from '../../lib/automation-view.js';
import { useVisibleInterval } from '../../hooks/use-visible-interval.js';
import { NewMonitorDialog } from './new-monitor-dialog.js';
import {
  Card,
  EmptyState,
  ErrorText,
  IconBadge,
  StatusBadge,
  ConfirmDialog,
} from '../../components/ui.js';
import { BrandedLoader, LoadingStatus } from '../../components/loading.js';
import {
  AutomationIcon,
  RefreshIcon,
  TrashIcon,
  ClockIcon,
  ActivityIcon,
  HistoryIcon,
  AiChatIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  StopIcon,
  ChevronIcon,
  LogsIcon,
  WarningIcon,
  SignInIcon,
} from '../../components/icons.js';
import { GithubSignInModal } from '../github/github-signin.js';
import {
  AZURE_AUTH_CHANGED_EVENT,
  useMicrosoftSignedIn,
} from '../../hooks/use-microsoft-identity.js';

type LifecycleAction = 'pause' | 'resume' | 'cancel' | 'run' | 'delete';
type CardAction = LifecycleAction | 'interval';
type MonitorSignInKind = 'github' | 'azure';

/** How often the page clock ticks so countdowns stay live. */
const CLOCK_TICK_MS = 1_000;
/** Minimum gap between automatic refreshes while a check is overdue or running. */
const OVERDUE_RELOAD_MS = 5_000;
const BUSY_TITLE = 'Wait for the current action on this monitor to finish.';

function isAiAction(automation: Automation): boolean {
  return (
    automation.action.type === 'metasession' ||
    automation.action.type === 'report' ||
    automation.action.type === 'subagent'
  );
}

function automationText(automation: Automation): string {
  return [
    automation.failure ?? '',
    automation.progress ?? '',
    describeCheck(automation.check),
    automation.action.type,
  ].join(' ');
}

function signInKindForAutomation(
  automation: Automation,
  microsoftSignedIn: boolean | undefined,
): MonitorSignInKind {
  if (
    automation.check.type === 'ci-pipeline' &&
    automation.check.provider === 'azure'
  ) {
    return 'azure';
  }
  const text = automationText(automation);
  if (
    /azure|devops|microsoft|entra|agency|login\.microsoftonline\.com/i.test(
      text,
    )
  ) {
    return 'azure';
  }
  if (microsoftSignedIn === false && isAiAction(automation)) {
    return 'azure';
  }
  return 'github';
}

function azureSignInTarget(automation: Automation): string | undefined {
  if (automation.check.type !== 'ci-pipeline') {
    return undefined;
  }
  if (automation.check.provider !== 'azure') {
    return undefined;
  }
  const repo = typeof automation.check.repo === 'string'
    ? automation.check.repo.trim()
    : '';
  if (!repo) {
    return undefined;
  }
  if (repo.includes('://') || repo.includes('.visualstudio.com')) {
    return repo;
  }
  return repo.split('/')[0] || undefined;
}

export function AutomationsView({ live }: { live?: LiveState } = {}) {
  const api = useApi();
  const { automations, subagents, loading, error, reload } =
    useAutomations(live);
  const [busy, setBusy] = useState<Record<string, CardAction>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastAutoReload = useRef(nowMs);
  useVisibleInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);

  // SSE normally delivers each check's result; this throttled silent refresh
  // keeps an overdue or in-flight monitor moving even if an event was missed.
  useEffect(() => {
    if (loading || nowMs - lastAutoReload.current < OVERDUE_RELOAD_MS) {
      return;
    }
    if (!automations.some((entry) => isOverdue(entry, nowMs) || inFlightPhase(entry) !== null)) {
      return;
    }
    lastAutoReload.current = nowMs;
    reload({ silent: true });
  }, [automations, loading, nowMs, reload]);

  function setCardBusy(id: string, action: CardAction | null) {
    setBusy((current) => {
      const next = { ...current };
      if (action === null) {
        delete next[id];
      } else {
        next[id] = action;
      }
      return next;
    });
  }

  async function act(
    id: string,
    action: LifecycleAction,
    options?: RunAutomationInput,
  ): Promise<string | null> {
    setCardBusy(id, action);
    setActionError(null);
    let message: string | null = null;
    try {
      if (action === 'pause') {
        await api.pauseAutomation(id);
      } else if (action === 'resume') {
        await api.resumeAutomation(id);
      } else if (action === 'cancel') {
        await api.cancelAutomation(id);
      } else if (action === 'run') {
        await api.runAutomation(id, options);
      } else {
        await api.deleteAutomation(id);
      }
      reload();
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
      setActionError(message);
    } finally {
      setCardBusy(id, null);
    }
    return message;
  }

  async function changeInterval(id: string, intervalMs: number) {
    setCardBusy(id, 'interval');
    setActionError(null);
    try {
      await api.updateAutomationInterval(id, intervalMs);
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCardBusy(id, null);
    }
  }

  const groups = groupAutomations(automations);
  const sortedSubagents = sortSubagents(subagents);

  const sections: {
    key: string;
    title: string;
    icon: JSX.Element;
    items: Automation[];
  }[] = [
    {
      key: 'running',
      title: 'Watching',
      icon: <ActivityIcon size={14} />,
      items: groups.running,
    },
    {
      key: 'attention',
      title: 'Needs sign-in',
      icon: <ClockIcon size={14} />,
      items: groups.attention,
    },
    {
      key: 'paused',
      title: 'Paused',
      icon: <PauseIcon size={14} />,
      items: groups.paused,
    },
    {
      key: 'finished',
      title: 'Finished',
      icon: <HistoryIcon size={14} />,
      items: groups.finished,
    },
  ];

  return (
    <>
      <div className="page-header page-header-bar">
        <div className="page-header-main">
          <IconBadge
            icon={<AutomationIcon size={24} />}
            tone="ai"
            size="lg"
            glow
          />
          <div>
            <h1 className="page-title">Monitors</h1>
            <p className="page-subtitle">
              Background monitors that watch a check on an interval and run an
              action when a condition matches. Short monitors fire once; long
              monitors keep watching. Register them from any session, or manage
              them here.
            </p>
          </div>
        </div>
        <div className="automation-header-actions">
          <button
            type="button"
            className="ghost-button"
            onClick={() => reload()}
            title="Refresh"
          >
            <RefreshIcon size={14} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => setCreating(true)}
          >
            <PlusIcon size={14} /> New monitor
          </button>
        </div>
      </div>
    <Card>

      <ErrorText error={actionError ?? error} />
      {error && <p role="status">Monitors could not be loaded. The list is unknown, not empty. Refresh to try again.</p>}

      {loading && (automations.length || sortedSubagents.length
        ? <LoadingStatus label="Refreshing monitors; showing saved snapshot" />
        : <BrandedLoader title="Loading monitors" detail="Reading monitors and subagents" />)}

      {!loading && !error && automations.length === 0 && sortedSubagents.length === 0 && (
        <EmptyState
          icon={<AutomationIcon size={20} />}
          title="No monitors yet"
          description="Monitors run background checks and report back. Start from a template, or ask the in-session assistant to set one up, e.g. “monitor my CI pipeline and report when it finishes.”"
          action={{ label: 'Create from a template', onClick: () => setCreating(true) }}
        />
      )}

      {sections.map((section) =>
        section.items.length > 0 ? (
          <section key={section.key} className="automation-section">
            <h3
              className="automation-section-title"
              data-section={section.key}
            >
              {section.icon} {section.title}
              <span className="automation-section-count">
                {section.items.length}
              </span>
            </h3>
            <div className="automation-list">
              {section.items.map((automation) => (
                <AutomationCard
                  key={automation.id}
                  automation={automation}
                  nowMs={nowMs}
                  busyAction={busy[automation.id] ?? null}
                  onAction={act}
                  onInterval={changeInterval}
                />
              ))}
            </div>
          </section>
        ) : null,
      )}

      {sortedSubagents.length > 0 && (
        <section className="automation-section">
          <h3 className="automation-section-title">
            <AiChatIcon size={14} /> Subagents
            <span className="automation-section-count">
              {sortedSubagents.length}
            </span>
          </h3>
          <div className="automation-list">
            {sortedSubagents.map((subagent) => (
              <SubagentCard key={subagent.id} subagent={subagent} />
            ))}
          </div>
        </section>
      )}
    </Card>
    {creating && (
      <NewMonitorDialog
        onClose={() => setCreating(false)}
        onCreated={() => {
          setCreating(false);
          reload();
        }}
      />
    )}
    </>
  );
}

/** An animated status indicator: pulses while running, steady/dim otherwise. */
function MonitorStatusDot({ automation }: { automation: Automation }) {
  const motion = monitorMotion(automation.status);
  return (
    <span
      className="monitor-status-dot"
      data-motion={motion}
      role="img"
      aria-label={`${statusLabel(automation.status)} monitor`}
      title={statusLabel(automation.status)}
    >
      <span className="monitor-status-core" aria-hidden="true" />
    </span>
  );
}

function AutomationCard({
  automation,
  nowMs,
  busyAction,
  onAction,
  onInterval,
}: {
  automation: Automation;
  nowMs: number;
  busyAction: CardAction | null;
  onAction: (
    id: string,
    action: LifecycleAction,
    options?: RunAutomationInput,
  ) => Promise<string | null>;
  onInterval: (id: string, intervalMs: number) => void;
}) {
  const api = useApi();
  const readiness = useAutomationReadiness();
  const canExecute = (!isAiAction(automation) && automation.condition.type !== 'ai-verdict') || readiness?.canAttempt !== false;
  const [logsOpen, setLogsOpen] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [confirmingRetry, setConfirmingRetry] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'cancel' | 'delete' | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const logsRequestId = useRef(0);

  const countdown = nextRunLabel(automation, nowMs);
  const phase = inFlightPhase(automation);
  const checkingPhase = phase ?? (isOverdue(automation, nowMs) ? 'checking' : null);
  const cardBusy = busyAction !== null;
  const latestOutput = latestOutputRun(runs);
  const preview = outputPreview(latestOutput?.output);
  const steps = automation.plannedSteps;
  const percent = progressPercent(automation);
  const eta = etaLabel(automation);
  const currentCall = activeStepLabel(automation);
  const checkFailed = automation.progress?.startsWith('Check failed:') === true;
  const editable = canCancel(automation.status);
  const runnable = canExecute && canRunNow(automation);
  const microsoftSignedIn = useMicrosoftSignedIn();
  const signInKind = signInKindForAutomation(automation, microsoftSignedIn);
  const busyTitle = cardBusy ? BUSY_TITLE : undefined;
  const runNowTitle = cardBusy
    ? BUSY_TITLE
    : phase
      ? 'A check is already in progress; its result will appear here.'
      : 'Check now instead of waiting for the next scheduled check.';
  const logsVersion = useMemo(
    () =>
      JSON.stringify({
        status: automation.status,
        progress: automation.progress,
        runCount: automation.runCount,
        lastCheckedAt: automation.lastCheckedAt,
        nextRunAt: automation.nextRunAt,
        updatedAt: automation.updatedAt,
      }),
    [
      automation.lastCheckedAt,
      automation.nextRunAt,
      automation.progress,
      automation.runCount,
      automation.status,
      automation.updatedAt,
    ],
  );

  const loadLogs = useCallback(async () => {
    const requestId = logsRequestId.current + 1;
    logsRequestId.current = requestId;
    setLogsLoading(true);
    setLogsError(null);
    try {
      const detail = await api.getAutomation(automation.id);
      if (logsRequestId.current === requestId) {
        setRuns(detail.runs);
      }
    } catch (err) {
      if (logsRequestId.current === requestId) {
        setLogsError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (logsRequestId.current === requestId) {
        setLogsLoading(false);
      }
    }
  }, [api, automation.id]);

  // Open logs follow every state change; a closed card only refetches its
  // output preview when a new check result lands.
  const runsKey = logsOpen
    ? logsVersion
    : automation.lastCheckedAt
      ? `${automation.lastCheckedAt}|${automation.runCount}|${automation.status}`
      : null;

  useEffect(() => {
    if (runsKey === null) {
      return;
    }
    void loadLogs();
  }, [loadLogs, runsKey]);

  function toggleLogs() {
    setLogsOpen((current) => !current);
  }

  function confirmLifecycle(action: 'cancel' | 'delete') {
    void onAction(automation.id, action).then((failure) => {
      if (failure === null) {
        setConfirming(null);
        return;
      }
      setConfirmError(failure);
    });
  }

  const retryAcknowledgement =
    automation.uncertainty == null
      ? undefined
      : {
          uncertaintyAcknowledgement: {
            snapshotRunIds: automation.uncertainty.unresolvedRunIds,
            targetRunIds: automation.uncertainty.unresolvedRunIds,
          },
        };

  function requestRunNow() {
    if (automation.uncertainty) {
      setRetryError(null);
      setConfirmingRetry(true);
      return;
    }
    void onAction(automation.id, 'run');
  }

  async function signInAndResume() {
    setSignInError(null);
    if (signInKind === 'github') {
      setSignInOpen(true);
      return;
    }
    setSigningIn(true);
    try {
      const result = await api.azureSignIn(azureSignInTarget(automation));
      if (!result.authenticated) {
        setSignInError(
          result.message ?? 'Sign-in did not complete. Please try again.',
        );
        return;
      }
      window.dispatchEvent(new Event(AZURE_AUTH_CHANGED_EVENT));
      await onAction(automation.id, 'resume');
    } catch (err) {
      setSignInError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <div
      className="automation-card"
      data-motion={monitorMotion(automation.status)}
    >
      <div className="automation-card-head">
        <MonitorStatusDot automation={automation} />
        <span className="automation-mode" data-mode={automation.mode}>
          {modeLabel(automation.mode)}
        </span>
        <span className="automation-card-name" title={automation.name}>
          {automation.name}
        </span>
        <StatusBadge status={statusLabel(automation.status)}
          label={automation.status === 'active' ? 'Watching' : statusLabel(automation.status)} />
      </div>

      <p className="automation-check" title={describeCheck(automation.check)}>
        {describeCheck(automation.check)}
      </p>

      {percent !== null && (
        <div className="automation-progressbar" title={`${percent}% of runs`}>
          <div
            className="automation-progressbar-fill"
            data-motion={monitorMotion(automation.status)}
            style={progressFill(percent)}
          />
        </div>
      )}

      <div className="automation-meta">
        <span title="Origin">{originLabel(automation.origin)}</span>
        <span>{intervalLabel(automation.intervalMs)}</span>
        <span>{runCountLabel(automation)}</span>
        {eta && <span title="Estimated time to finish">{eta}</span>}
        {automation.lastCheckedAt && (
          <span>
            Last checked{' '}
            {new Date(automation.lastCheckedAt).toLocaleTimeString()}
          </span>
        )}
        {checkingPhase ? (
          <span className="automation-countdown automation-checking" role="status">
            <span className="automation-checking-dot" aria-hidden="true" />
            {inFlightLabel(checkingPhase)}
          </span>
        ) : countdown && (
          <span className="automation-countdown" title="Time until the next check">
            <ClockIcon size={12} /> Next check {countdown}
          </span>
        )}
      </div>

      {currentCall && (
        <p className="automation-current-call">
          <ActivityIcon size={12} /> Now: {currentCall}
        </p>
      )}

      {automation.progress && !needsAuth(automation.status) && (
        checkFailed ? (
          <div className="automation-auth" role="status">
            <strong>Last check failed</strong>
            <span>{describeCheckFailure(automation.progress)}</span>
            {automation.status === 'active' && <span>
              The monitor is still watching; this is not a result for the task being monitored.
              {automation.nextRunAt ? ' Another check is scheduled.' : ''}
            </span>}
            <details>
              <summary>Technical details</summary>
              <p>{automation.progress}</p>
            </details>
          </div>
        ) : <p className="automation-progress">{automation.progress}</p>
      )}

      {automation.uncertainty && (
        <div className="automation-auth" role="alert">
          <strong>Possible duplicate action</strong>
          <span>{automation.uncertainty.summary}</span>
        </div>
      )}

      {needsAuth(automation.status) ? (
        <div className="automation-auth" role="alert">
          <strong>Sign-in required</strong>
          <span>
            {automation.failure ??
              `This monitor reuses the same ${
                signInKind === 'azure' ? 'Microsoft' : 'GitHub'
              } sign-in as the IDE. If it lost access, sign in below to authorize in a browser window — no terminal needed. If you already signed in elsewhere, just resume.`}
          </span>
          {signInError && <ErrorText error={signInError} />}
          <div className="automation-auth-actions">
            {canExecute && <button
              type="button"
              className="primary-button"
              onClick={() => void signInAndResume()}
              disabled={signingIn}
              title={
                signInKind === 'azure'
                  ? 'Sign in with your Microsoft identity, then resume this monitor.'
                  : 'Sign in to GitHub, then resume this monitor.'
              }
            >
              <SignInIcon size={14} /> {signingIn ? 'Signing in…' : 'Sign in'}
            </button>}
          </div>
        </div>
      ) : (
        automation.failure && !automation.uncertainty && (
          <p className="automation-failure">{automation.failure}</p>
        )
      )}

      {preview && !logsOpen && (
        <div className="automation-output-preview">
          <div className="automation-output-head">
            <span className="automation-output-label">Last output</span>
            <span className="automation-output-time">
              {new Date(latestOutput!.startedAt).toLocaleTimeString()}
            </span>
            <button
              type="button"
              className="automation-output-link"
              onClick={() => setLogsOpen(true)}
            >
              View output
            </button>
          </div>
          <pre className="automation-output-text">{preview}</pre>
        </div>
      )}

      {steps.length > 0 && (
        <ol className="automation-steps">
          {steps.map((step) => (
            <li key={step.id} data-status={step.status}>
              <span className="automation-step-label">{step.label}</span>
              {step.detail && (
                <span className="automation-step-detail">{step.detail}</span>
              )}
            </li>
          ))}
        </ol>
      )}

      <div className="automation-actions">
        {editable && (
          <label className="automation-freq" title={busyTitle ?? 'Change poll frequency'}>
            <ClockIcon size={12} />
            <select
              className="automation-freq-select"
              aria-label={`Poll frequency for ${automation.name}`}
              value={snapIntervalMs(automation.intervalMs)}
              disabled={cardBusy}
              onChange={(event) =>
                onInterval(automation.id, Number(event.target.value))
              }
            >
              {intervalOptions.map((option) => (
                <option key={option.ms} value={option.ms}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {canPause(automation.status) && (
          <button
            type="button"
            className="ghost-button tone-pause"
            disabled={cardBusy}
            title={busyTitle ?? 'Stop scheduling checks until you resume.'}
            onClick={() => {
              void onAction(automation.id, 'pause');
            }}
          >
            <PauseIcon size={14} /> {busyAction === 'pause' ? 'Pausing…' : 'Pause'}
          </button>
        )}
        {canExecute && canResume(automation.status) && (
          <button
            type="button"
            className="ghost-button tone-resume"
            disabled={cardBusy}
            title={
              busyTitle ?? (needsAuth(automation.status)
                ? 'Use this only if you have already signed in elsewhere; otherwise use Sign in above.'
                : 'Resume scheduled checks.')
            }
            onClick={() => {
              void onAction(automation.id, 'resume');
            }}
          >
            <PlayIcon size={14} />{' '}
            {needsAuth(automation.status) ? 'Already signed in — resume' : 'Resume'}
          </button>
        )}
        {runnable && (
          <button
            type="button"
            className="ghost-button tone-run"
            disabled={cardBusy || phase !== null}
            title={runNowTitle}
            onClick={requestRunNow}
          >
            <PlayIcon size={14} /> {phase ? inFlightLabel(phase) : 'Run now'}
          </button>
        )}
        {canCancel(automation.status) && (
          <button
            type="button"
            className="ghost-button tone-stop"
            disabled={cardBusy}
            title={busyTitle ?? 'Stop this monitor for good.'}
            onClick={() => {
              setConfirmError(null);
              setConfirming('cancel');
            }}
          >
            <StopIcon size={14} /> Stop
          </button>
        )}
        <button
          type="button"
          className="ghost-button"
          aria-expanded={logsOpen}
          onClick={() => void toggleLogs()}
        >
          <LogsIcon size={14} /> Logs <ChevronIcon size={12} open={logsOpen} />
        </button>
        <button
          type="button"
          className="tree-action tree-action-danger"
          title={busyTitle ?? 'Delete monitor'}
          aria-label={`Delete ${automation.name}`}
          disabled={cardBusy}
          onClick={() => {
            setConfirmError(null);
            setConfirming('delete');
          }}
        >
          <TrashIcon size={14} />
        </button>
      </div>

      {logsOpen && (
        <div className="automation-logs">
          <Insights title="Execution insights">{() => <>
            <ExecutionTimeline title="Automation occurrences" items={(runs ?? []).map((run) => ({
              id: run.id, label: new Date(run.startedAt).toLocaleString(), status: run.phase === 'finished' ? run.status : run.phase,
              start: Date.parse(run.startedAt), end: run.endedAt ? Date.parse(run.endedAt) : null,
            }))} />
            <OperationInsights scope={{ automationId: automation.id }} />
          </>}</Insights>
          <ErrorText error={logsError} />
          {logsLoading && runs === null && (
            <p className="automation-logs-empty">Loading logs…</p>
          )}
          {runs !== null && runs.length === 0 && (
            <p className="automation-logs-empty">No runs recorded yet.</p>
          )}
          {runs !== null && runs.length > 0 && (
            <ol className="automation-run-list">
              {runs.map((run, index) => {
                const finished = run.phase === 'finished';
                const duration = runDurationLabel(run);
                return (
                <li
                  key={run.id}
                  className="automation-run"
                  data-status={finished ? run.status : run.phase}
                >
                  <span className="automation-run-status">
                    {runStatusLabel(run)}
                  </span>
                  <span className="automation-run-time">
                    {new Date(run.startedAt).toLocaleString()}
                    {duration && <span className="automation-run-duration"> · {duration}</span>}
                  </span>
                  <div className="automation-run-body">
                    <span
                      className="automation-run-detail"
                      title={runSummary(run)}
                    >
                      {runSummary(run)}
                    </span>
                    {run.report && (
                      <pre className="automation-run-report">{run.report}</pre>
                    )}
                    {finished && run.status === 'failed' && run.detail && (
                      <details>
                        <summary>Technical details</summary>
                        <pre className="automation-run-report">{run.detail}</pre>
                      </details>
                    )}
                    {run.output ? (
                      <details className="automation-run-output-details" open={index === 0}>
                        <summary>Output</summary>
                        <pre className="automation-run-output">{run.output}</pre>
                      </details>
                    ) : finished && (
                      <span className="automation-run-no-output">No output captured</span>
                    )}
                  </div>
                </li>
                );
              })}
            </ol>
          )}
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          title={confirming === 'delete' ? 'Delete this monitor?' : 'Stop this monitor?'}
          confirmLabel={confirming === 'delete' ? 'Delete' : 'Stop monitor'}
          icon={confirming === 'delete' ? <TrashIcon size={18} /> : <StopIcon size={18} />}
          busy={busyAction === confirming}
          error={confirmError}
          message={
            <p className="confirm-dialog-lead">
              {confirming === 'delete' ? (
                <><strong>{automation.name}</strong> and its run history will be removed.</>
              ) : (
                <><strong>{automation.name}</strong> will stop checking. It stays in the list as cancelled; this cannot be resumed.</>
              )}
            </p>
          }
          onCancel={() => setConfirming(null)}
          onConfirm={() => confirmLifecycle(confirming)}
        />
      )}

      {canExecute && confirmingRetry && automation.uncertainty && (
        <ConfirmDialog
          title="Retry a possibly duplicated action?"
          icon={<WarningIcon size={18} />}
          danger={false}
          confirmLabel="Retry anyway"
          message={
            <>
              <p className="confirm-dialog-lead">
                <strong>{automation.name}</strong> may already have completed
                this action.
              </p>
              <p className="confirm-dialog-note">
                {automation.uncertainty.summary}
              </p>
              <ErrorText error={retryError} />
            </>
          }
          onCancel={() => {
            setRetryError(null);
            setConfirmingRetry(false);
          }}
          onConfirm={() => {
            void onAction(automation.id, 'run', retryAcknowledgement).then(
              (error) => {
                if (error === null) {
                  setRetryError(null);
                  setConfirmingRetry(false);
                  return;
                }
                setRetryError(error);
              },
            );
          }}
        />
      )}

      {canExecute && signInOpen && (
        <GithubSignInModal
          onClose={() => setSignInOpen(false)}
          onAuthenticated={() => {
            setSignInOpen(false);
            void onAction(automation.id, 'resume');
          }}
        />
      )}
    </div>
  );
}

function SubagentCard({ subagent }: { subagent: Subagent }) {
  return (
    <div className="automation-card">
      <div className="automation-card-head">
        <span className="automation-card-name" title={subagent.task}>
          {subagent.task}
        </span>
        <StatusBadge status={subagentStatusLabel(subagent.status)} />
      </div>
      {subagent.progress && (
        <p className="automation-progress">{subagent.progress}</p>
      )}
      {subagent.result && (
        <p className="automation-check" title={subagent.result}>
          {subagent.result}
        </p>
      )}
    </div>
  );
}
