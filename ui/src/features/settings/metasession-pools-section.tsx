import { useEffect, useMemo, useState } from 'react';
import { useVisibleInterval } from '../../hooks/use-visible-interval.js';
import { useApi } from '../../app/api-context.js';
import { HistoryChart, type HistoryPoint } from '../monitoring/insights.js';
import { useAsync } from '../../hooks/use-async.js';
import { useMicrosoftSignedIn } from '../../hooks/use-microsoft-identity.js';
import { installedProviders } from '../../lib/providers.js';
import { useActiveSessions } from '../active-sessions/use-active-sessions.js';
import type { ActiveSessionEntry } from '../active-sessions/active-session-types.js';
import '../active-sessions/active-sessions.css';
import { providerLabel } from '../../lib/meta-model.js';
import {
  Button,
  Card,
  EmptyState,
  ErrorText,
  IconBadge,
  Modal,
} from '../../components/ui.js';
import {
  ActivityIcon,
  ChevronIcon,
  RefreshIcon,
} from '../../components/icons.js';
import { Loader, Spinner } from '../../components/loading.js';
import { ErrorState } from '../../components/error-state.js';
import type {
  MetaModelOption,
  MetaSessionInfo,
  MetaSessionState,
  MetaSettings,
  ModelInfo,
  ProviderInfo,
} from '../../lib/types.js';
import {
  formatClock,
  formatDuration,
  formatTokens,
  MAX_RESERVED_SIZE,
  MAX_SESSION_MEMORY_MB,
  MIN_SESSION_MEMORY_MB,
  poolLimits,
  purposeLabel,
  savedWarmPool as readSavedWarmPool,
  turnWork,
  type WarmPoolConfig,
} from '../../lib/metasession-format.js';
import type { FlowFault } from '../../lib/metasession-flow.js';
import { desktopBridge } from '../../lib/desktop-bridge.js';
import {
  MetasessionCapacityChart, MetasessionHealthActions, MetasessionHealthPanel, MetasessionUsagePanel,
} from './metasession-health.js';
import { refreshMetasessionHealth } from '../../hooks/use-metasession-health.js';
import { MetasessionConsole } from './metasession-console.js';
import { MetasessionFlow } from './metasession-flow.js';
import { CliSelector } from '../bootstrap/cli-selector.js';

/** How often the live warm-pool status is refreshed while the page is open. */
const POLL_MS = 4000;

/** Faster status cadence while a pool is actively growing or shrinking. */
const CONVERGING_POLL_MS = 1000;

/** Agent sessions the lane stepper allows before it grows with a larger saved size. */
const AGENT_MAX_SLOTS = 12;

const STATE_LABEL: Record<MetaSessionState, string> = {
  warming: 'Warming',
  idle: 'Idle',
  busy: 'Busy',
};

/**
 * Whether a session can take a command right now, in plain terms. "Idle" reads
 * as ambiguous on its own, so the detail view spells out that it means ready to
 * lease, versus warming (booting) or busy (mid-turn).
 */
const STATE_READINESS: Record<
  MetaSessionState,
  { ready: 'yes' | 'no' | 'busy'; pill: string; note: string }
> = {
  warming: {
    ready: 'no',
    pill: 'Not ready yet',
    note: 'Booting up — it cannot take a command until it finishes warming.',
  },
  idle: {
    ready: 'yes',
    pill: 'Ready for a command',
    note: 'Warm and waiting — the IDE can lease this session for its next turn immediately.',
  },
  busy: {
    ready: 'busy',
    pill: 'Serving a command',
    note: 'Currently handling a turn — it takes the next command once this one finishes.',
  },
};

function SessionDetailsModal({
  info,
  model,
  now,
  onClose,
  onControl,
  onPrompt,
}: {
  info: MetaSessionInfo;
  model: string | undefined;
  now: number;
  onClose: () => void;
  /** Replaces the session (recycle) or cancels its turn and replaces it (stop). */
  onControl: (action: 'recycle' | 'stop') => Promise<void>;
  /** Runs one console prompt on this session and resolves with the reply. */
  onPrompt: (prompt: string) => Promise<string>;
}) {
  const [controlling, setControlling] = useState<'recycle' | 'stop' | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  // Both control buttons are disabled while an action is running.
  const control = async (action: 'recycle' | 'stop') => {
    setControlling(action);
    setControlError(null);
    try {
      await onControl(action);
    } catch (error) {
      setControlError(error instanceof Error ? error.message : String(error));
    } finally {
      setControlling(null);
    }
  };
  const [showHistory, setShowHistory] = useState(true);
  const [openTurn, setOpenTurn] = useState<number | null>(null);
  const [observations, setObservations] = useState<HistoryPoint[]>([]);
  useEffect(() => {
    const at = Date.now();
    setObservations((previous) => [...previous, {
      id: String(at), at, label: `${formatClock(at)} · ${STATE_LABEL[info.state]}`,
      value: info.state === 'idle' ? 1 : 0,
    }].slice(-60));
  }, [info]);
  const totalTokens = info.inputTokens + info.outputTokens;
  // Newest turn first so the most recent work is at the top of the history.
  const history = [...info.history].reverse();
  return (
    <Modal title={`Metasession ${info.id}`} onClose={onClose} size="lg">
      <div className="metasession-detail">
        <div className="metasession-detail-head">
          <span
            className={`metasession-chip-dot metasession-dot-${info.state}`}
          />
          <span className="metasession-detail-state">
            {STATE_LABEL[info.state]}
          </span>
          <span
            className={`metasession-ready-pill metasession-ready-${STATE_READINESS[info.state].ready}`}
          >
            {STATE_READINESS[info.state].pill}
          </span>
        </div>
        <p className="metasession-readiness-note">
          {STATE_READINESS[info.state].note}
        </p>
        {!info.retiring && (
          <div className="metasession-controls">
            <Button variant="ghost" loading={controlling === 'recycle'} disabled={controlling !== null}
              title={info.state === 'busy' ? 'Replace this session after its current turn' : 'Replace this session with a fresh one now'}
              onClick={() => void control('recycle')}>Recycle session</Button>
            {info.state === 'busy' && (
              <Button variant="danger" loading={controlling === 'stop'} disabled={controlling !== null}
                title="Cancel the running turn and replace the session" onClick={() => void control('stop')}>Stop turn</Button>
            )}
            <ErrorText error={controlError} />
          </div>
        )}
        {info.retiring && <p className="metasession-readiness-note">Being replaced — a fresh session takes its place.</p>}
        <dl className="metasession-detail-grid">
          <dt>Session id</dt>
          <dd>{info.id}</dd>
          <dt>State</dt>
          <dd>{STATE_LABEL[info.state]}</dd>
          <dt>Model</dt>
          <dd>{model ?? 'CLI default'}</dd>
          <dt>Turns served</dt>
          <dd>{info.served}</dd>
          <dt>Tokens used</dt>
          <dd>
            {formatTokens(totalTokens)}
            <span className="metasession-detail-sub">
              {' '}
              ({formatTokens(info.inputTokens)} in ·{' '}
              {formatTokens(info.outputTokens)} out)
            </span>
          </dd>
          <dt>Uptime</dt>
          <dd>{formatDuration(Math.max(0, now - info.startedAt))}</dd>
          <dt>Started</dt>
          <dd>{formatClock(info.startedAt)}</dd>
          <dt>Last active</dt>
          <dd>
            {info.lastActiveAt === null
              ? 'Never leased yet'
              : `${formatClock(info.lastActiveAt)} (${formatDuration(
                  Math.max(0, now - info.lastActiveAt),
                )} ago)`}
          </dd>
        </dl>

        <MetasessionConsole info={info} now={now} onPrompt={onPrompt} />

        <div className="metasession-history">
          <button
            type="button"
            className="metasession-history-toggle"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((v) => !v)}
          >
            <ChevronIcon size={14} open={showHistory} />
            Usage history
            <span className="metasession-history-count">
              {info.history.length}
            </span>
          </button>
          {showHistory &&
            (history.length === 0 ? (
              <p className="metasession-history-empty">
                No turns served yet. When the IDE leases this warm session,
                each turn appears here — click one to replay the prompt and
                response it exchanged, and its tokens.
              </p>
            ) : (
              <ol className="metasession-history-list">
                {history.map((turn, i) => {
                  const open = openTurn === i;
                  const where = purposeLabel(turn.purpose);
                  const work = turnWork(turn);
                  return (
                    <li key={`${turn.at}-${i}`} className="metasession-history-item">
                      <button
                        type="button"
                        className="metasession-history-row"
                        aria-expanded={open}
                        title="Show what this turn was used for"
                        onClick={() => setOpenTurn((v) => (v === i ? null : i))}
                      >
                        <ChevronIcon size={12} open={open} />
                        <span className="metasession-history-where">{work}</span>
                        <span className="metasession-history-when">
                          {formatClock(turn.at)}
                        </span>
                        <span className="metasession-history-tokens">
                          {formatTokens(turn.inputTokens + turn.outputTokens)} tok
                        </span>
                      </button>
                      {open && (
                        <dl className="metasession-turn-detail">
                          <dt>Work</dt>
                          <dd>{work}</dd>
                          <dt>Where in the IDE</dt>
                          <dd>
                            {where}
                            <span className="metasession-detail-sub">
                              {' '}
                              (purpose <code>{turn.purpose}</code>)
                            </span>
                          </dd>
                          <dt>When</dt>
                          <dd>{formatClock(turn.at)}</dd>
                          <dt>Tokens</dt>
                          <dd>
                            {formatTokens(turn.inputTokens + turn.outputTokens)}
                            <span className="metasession-detail-sub">
                              {' '}
                              ({formatTokens(turn.inputTokens)} in ·{' '}
                              {formatTokens(turn.outputTokens)} out)
                            </span>
                          </dd>
                          {turn.prompt !== undefined && (
                            <>
                              <dt>Prompt</dt>
                              <dd>
                                <pre className="metasession-turn-text">
                                  {turn.prompt}
                                </pre>
                              </dd>
                            </>
                          )}
                          {turn.response !== undefined && (
                            <>
                              <dt>Response</dt>
                              <dd>
                                <pre className="metasession-turn-text">
                                  {turn.response}
                                </pre>
                              </dd>
                            </>
                          )}
                        </dl>
                      )}
                    </li>
                  );
                })}
              </ol>
            ))}
        </div>

        <div className="metasession-detail-charts">
          <HistoryChart title="Session token usage" unit="tokens"
            explain="Provider-reported tokens for retained completed turns in this session, not shared process counts or lifetime billing."
            points={info.history.map((turn, index) => ({
              id: `${turn.at}-${index}`, at: turn.at,
              label: `${formatClock(turn.at)} · ${turnWork(turn)}`,
              value: turn.inputTokens + turn.outputTokens,
            }))} />
          <HistoryChart title="Session availability" unit="ready"
            explain="Live observations while this dialog is open: 1 = ready for a command, 0 = serving a command or warming. Busy is normal, not unhealthy. CPU, memory and failure health are unavailable without session-specific telemetry."
            maxGapMs={15_000} points={observations} />
        </div>
        <p className="metasession-detail-note">Usage and state belong to this session only. Missing charges or health telemetry are not inferred from a shared queue.</p>
      </div>
    </Modal>
  );
}

/**
 * On-demand IDE metasessions shown inside the agent lane while no warm pool
 * runs; each opens a read-only live view.
 */
function OnDemandSessions() {
  const api = useApi();
  const [selected, setSelected] = useState<ActiveSessionEntry | null>(null);
  const monitor = useActiveSessions(api, selected?.id ?? null);
  const entries = monitor.snapshot?.entries.filter((entry) => entry.kind === 'meta') ?? [];
  const current = entries.find((entry) => entry.id === selected?.id);
  return <>
    {monitor.error && <span role="status" className="mf-inline-error"><ErrorText error={monitor.error} /><Button variant="ghost"
      onClick={monitor.refresh}><RefreshIcon size={13} /> Retry sessions</Button></span>}
    {entries.map((entry) => <button key={entry.id} type="button" role="listitem"
      className={`mf-slot mf-slot-${entry.state === 'running' ? 'busy' : entry.state}`}
      aria-label={`Metasession ${entry.label}: ${entry.state}. View live details`}
      title={`${entry.sessionId ?? entry.id} · ${entry.provider ?? 'unknown provider'} · ${entry.label} · ${entry.state}`}
      aria-haspopup="dialog" onClick={() => setSelected(entry)}>
      <span className="mf-slot-n" aria-hidden="true">↯</span>
    </button>)}
    {selected && <Modal title={`IDE metasession · ${selected.label}`} size="xl" onClose={() => setSelected(null)}>
      <p className="muted">Read-only live activity; opening this view starts no AI work.</p>
      <dl className="active-session-details">
        <dt>Status</dt><dd>{current?.state ?? 'No longer active'}</dd>
        <dt>Provider / model</dt><dd>{selected.provider ?? 'Not reported'} / {selected.model ?? 'Not reported'}</dd>
        <dt>Project</dt><dd>{selected.projectName ?? 'Not associated'}</dd>
        <dt>Feature</dt><dd>{selected.featureName ?? selected.featureId ?? 'Not associated'}</dd>
        <dt>Task</dt><dd>{selected.purpose ?? selected.label}</dd>
      </dl>
      <ErrorText error={monitor.debugError} />
      <ErrorText error={monitor.debug?.error ?? null} />
      {monitor.debugError && <Button onClick={monitor.refresh}><RefreshIcon size={13} /> Retry live details</Button>}
      {!monitor.debug && !monitor.debugError && <Loader label="Loading live details" />}
      {monitor.debug && <>
        {monitor.debug.truncated && <p role="status">Showing the retained activity/output tail.</p>}
        <h3>Recent activity</h3>
        {monitor.debug.activity.length ? <ol>{monitor.debug.activity.map((line, index) => <li key={index}>{line}</li>)}</ol>
          : <p>No recorded activity.</p>}
        <h3>Live output</h3>
        <pre className="active-session-output">{monitor.debug.output || 'No output available.'}</pre>
      </>}
    </Modal>}
  </>;
}

/** Human label for a model's coarse price bucket. */
const PRICE_LABEL: Record<string, string> = {
  low: 'Low cost',
  medium: 'Medium cost',
  high: 'High cost',
};

/**
 * Picker for the AI model powering the IDE's metasessions (summaries, PR
 * review, repo context, monitors, …). The list is the live catalog the
 * Agency/Copilot CLI advertises, annotated with each model's premium-request
 * multiplier and price bucket so the cost of a choice is visible before it is
 * applied. A change takes effect for all *new* metasessions immediately.
 */
function MetaModelPicker(): JSX.Element {
  const api = useApi();
  const signedIn = useMicrosoftSignedIn();
  const [settings, setSettings] = useState<MetaSettings | null>(null);
  const [models, setModels] = useState<MetaModelOption[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [providerModels, setProviderModels] = useState<ModelInfo[]>([]);
  const [draftProvider, setDraftProvider] = useState('');
  const [draftModel, setDraftModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setSettingsError(false);
    void api
      .getMetaSettings()
      .then((value) => {
        if (!alive) return;
        setSettings(value);
        setDraftModel(value.model);
        setDraftProvider(value.providerId ?? '');
      })
      .catch(() => {
        // Don't swallow into a permanent spinner: surface a retryable error so
        // a transient hiccup (slow/hung backend) can be recovered by the user.
        if (alive) setSettingsError(true);
      });
    // The installed providers power the provider selector; Agency only appears
    // once a Microsoft identity is signed in, so this is re-read when `signedIn`
    // flips (see the dependency list).
    void Promise.resolve(api.listProviders?.())
      .then((list) => {
        if (alive) setProviders(list ? installedProviders(list) : []);
      })
      .catch(() => {
        if (alive) setProviders([]);
      });
    // The catalog is sourced from Agency over ACP; the very first request after
    // launch spawns the CLI and can briefly return an empty list while it warms
    // up. Poll with backoff until a populated catalog arrives so the picker
    // fills in on its own instead of getting stuck on the fallback model.
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const retry = (): void => {
      if (alive && attempt < 8) {
        attempt += 1;
        timer = setTimeout(load, 2000);
      }
    };
    const load = (): void => {
      void api
        .getMetaModels()
        .then((list) => {
          if (list.length > 0) {
            if (alive) setModels(list);
            return;
          }
          retry();
        })
        .catch(retry);
    };
    load();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, reloadKey, signedIn]);

  // Per-provider model list, loaded only when the draft provider differs from
  // the saved one (whose richer, cost-annotated catalog comes from getMetaModels
  // below). Tolerates a backend that can't list a provider's models.
  function loadProviderModels(providerId: string): void {
    void Promise.resolve(api.listModels?.(providerId))
      .then((list) => setProviderModels(list ?? []))
      .catch(() => setProviderModels([]));
  }

  function onProviderChange(providerId: string): void {
    setDraftProvider(providerId);
    setDraftModel('auto');
    setProviderModels([]);
    setSaved(false);
    if (settings && providerId !== settings.providerId) {
      loadProviderModels(providerId);
    }
  }

  // The current provider's cost-annotated catalog applies only while the draft
  // provider matches the saved one; after switching provider, fall back to that
  // provider's plain model list.
  const useCatalog =
    settings !== null &&
    (draftProvider === '' || draftProvider === settings.providerId);

  // Always keep the current selection choosable even if the live catalog omits
  // it (custom or legacy id): fall back to a synthetic option.
  const options = useMemo<MetaModelOption[]>(() => {
    const base: MetaModelOption[] = useCatalog
      ? models
      : [
          {
            id: 'auto',
            name: 'Auto',
            description: '',
            usageMultiplier: null,
            usageLabel: null,
            priceCategory: null,
            enabled: true,
          },
          ...providerModels
            .filter((m) => m.id !== 'auto')
            .map((m) => ({
              id: m.id,
              name: m.label,
              description: '',
              usageMultiplier: null,
              usageLabel: null,
              priceCategory: null,
              enabled: true,
            })),
        ];
    if (draftModel === '' || base.some((m) => m.id === draftModel)) {
      return base;
    }
    return [
      {
        id: draftModel,
        name: draftModel,
        description: '',
        usageMultiplier: null,
        usageLabel: null,
        priceCategory: null,
        enabled: true,
      },
      ...base,
    ];
  }, [models, providerModels, useCatalog, draftModel]);

  const selected = options.find((m) => m.id === draftModel) ?? null;
  const dirty =
    settings !== null &&
    (draftModel !== settings.model || draftProvider !== settings.providerId);

  // Apply is rendered only once the saved settings have loaded.
  async function apply(): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      const next = await api.updateMetaSettings({
        providerId: draftProvider || settings!.providerId,
        model: draftModel,
      });
      setSettings(next);
      setDraftModel(next.model);
      setDraftProvider(next.providerId);
      setSaved(true);
    } catch {
      setError('Could not update the AI model. Try again.');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    if (settingsError) {
      return (
        <div className="metamodel-picker metamodel-picker-error">
          <ErrorText error="Could not load the metasession model settings. The backend may be busy." />
          <Button
            variant="secondary"
            onClick={() => setReloadKey((n) => n + 1)}
          >
            Retry
          </Button>
        </div>
      );
    }
    return <Loader label="Loading model settings" />;
  }

  return (
    <div className="metamodel-picker">
      <div className="metamodel-head">
        <h3 className="metamodel-title">Metasession model</h3>
        <p className="metamodel-subtitle">
          The AI model powering the IDE's metasessions — summaries, PR review,
          repo context, review board and monitors. Applies to new metasessions
          immediately. Suggestions come from Agency with each model's
          premium-request cost.
        </p>
      </div>
      <div className="metamodel-row">
        <label className="metamodel-field">
          <span className="metapool-field-label">Provider</span>
          <select
            className="input"
            value={draftProvider}
            disabled={saving}
            onChange={(e) => onProviderChange(e.target.value)}
          >
            {providers.length === 0 && (
              <option value={draftProvider}>
                {providerLabel(draftProvider)}
              </option>
            )}
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {providerLabel(provider.id)}
              </option>
            ))}
          </select>
        </label>
        <label className="metamodel-field">
          <span className="metapool-field-label">Model</span>
          <select
            className="input"
            value={draftModel}
            disabled={saving}
            onChange={(e) => {
              setDraftModel(e.target.value);
              setSaved(false);
            }}
          >
            {options.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
                {model.usageLabel ? ` · ${model.usageLabel}` : ''}
                {model.priceCategory ? ` · ${model.priceCategory}` : ''}
                {model.enabled ? '' : ' · unavailable'}
              </option>
            ))}
          </select>
        </label>
        <Button onClick={() => void apply()} disabled={saving || !dirty}>
          {saving ? (
            <>
              <Spinner size={13} label="Applying" /> Applying…
            </>
          ) : (
            'Apply model'
          )}
        </Button>
      </div>

      {selected && (
        <div className="metamodel-details">
          {selected.description && selected.description !== selected.name && (
            <p className="metamodel-desc">{selected.description}</p>
          )}
          <div className="metamodel-meta">
            {selected.usageMultiplier !== null && (
              <span className="metamodel-badge">
                {selected.usageLabel} premium requests
              </span>
            )}
            {selected.priceCategory && (
              <span
                className={`metamodel-badge metamodel-badge-${selected.priceCategory}`}
              >
                {PRICE_LABEL[selected.priceCategory] ?? selected.priceCategory}
              </span>
            )}
            {selected.usageMultiplier === null &&
              !selected.priceCategory &&
              selected.id === 'auto' && (
                <span className="metamodel-badge">
                  Agency picks the best model per turn
                </span>
              )}
            {!selected.enabled && (
              <span className="metamodel-badge metamodel-badge-warn">
                Not available on your plan
              </span>
            )}
          </div>
        </div>
      )}

      {settings.warmPoolEnabled && draftModel !== 'auto' && (
        <p className="metamodel-note">
          Warm pools run the CLI default model, so a specific model routes new
          metasessions to the (slightly slower) cold path where the choice is
          honored.
        </p>
      )}
      {error && <ErrorText error={error} />}
      {saved && !dirty && (
        <span className="metamodel-saved">Saved — applied to new metasessions.</span>
      )}
    </div>
  );
}

/**
 * Settings ▸ Metasessions: one live flow diagram (requests → CLI → process
 * gate → IDE / agent pools) that is also the editor — power, lane targets and
 * session details live on the diagram; everything else sits under Advanced.
 */
export function MetasessionPoolsSection({ embedded }: { embedded?: boolean } = {}) {
  const api = useApi();
  const status = useAsync(() => api.getMetaPools(), []);
  const config = useAsync(() => api.getConfig(), []);

  const savedWarmPool = useMemo<WarmPoolConfig | null>(() => {
    const meta = config.data?.current.meta;
    if (!meta) return null;
    // What is stored wins over what the backend booted with; otherwise a saved
    // edit appears to revert as soon as the form reloads.
    return readSavedWarmPool(
      meta.warmPool,
      // Optional: a backend predating this field must not blank the page.
      config.data?.overrides?.meta?.warmPool ?? null,
    );
  }, [config.data]);

  const [enabled, setEnabled] = useState(false);
  const [size, setSize] = useState(5);
  const [reservedSize, setReservedSize] = useState(2);
  const [sessionMemoryMb, setSessionMemoryMb] = useState(400);
  const [choosingCli, setChoosingCli] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [appliedLive, setAppliedLive] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (savedWarmPool) {
      setEnabled(savedWarmPool.enabled);
      setSize(savedWarmPool.size);
      const limits = poolLimits(savedWarmPool);
      setReservedSize(limits.reservedSize);
      setSessionMemoryMb(limits.sessionMemoryMb);
      setError(null);
    }
  }, [savedWarmPool]);

  // Poll faster while a pool converges on a saved size or serves a turn, so the
  // diagram's traffic and slots move smoothly; calm cadence once settled.
  const live = status.data?.pool;
  const reserved = status.data?.reserved;
  const converging = status.data?.availability?.state === 'starting' || Boolean(
    live &&
      (live.live > live.size ||
        live.sessions.some((s) => s.state === 'warming' || s.state === 'busy')),
  ) || Boolean(reserved?.sessions.some((s) => s.state === 'busy'));

  useVisibleInterval(status.reload, converging ? CONVERGING_POLL_MS : POLL_MS);

  // Resolve the open session from live data each render so the dialog keeps
  // updating; it closes once the session leaves its pool.
  const detail: MetaSessionInfo | null = detailId === null ? null
    : live?.sessions.find((s) => s.id === detailId) ?? reserved?.sessions.find((s) => s.id === detailId) ?? null;

  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setSaved(false);
  };

  async function save() {
    setError(null);
    setSaved(false);
    const next = size;
    const nextReserved = reservedSize;
    const nextMemory = sessionMemoryMb;
    setBusy(true);
    try {
      // `pools` is a legacy key from when warm capacity was split across
      // several purpose pools; drop it so a stale override is not written back.
      // Save is only offered once a saved configuration has loaded.
      const { pools: _legacyPools, ...rest } = savedWarmPool as
        WarmPoolConfig & { pools?: unknown };
      await api.updateConfig('meta', {
        warmPool: { ...rest, enabled, size: next, reservedSize: nextReserved, sessionMemoryMb: nextMemory },
      });
      // Resize a running pool live; turning it on or off needs a restart.
      if (enabled && status.data?.enabled === true) {
        try {
          await api.resizeMetaPool(next, { reservedSize: nextReserved, sessionMemoryMb: nextMemory });
        } catch {
          status.reload();
          setError(
            'Configuration saved, but resizing the running pool failed. Your requested size is retained. Click Save changes to retry.',
          );
          return;
        }
        status.reload();
      }
      setAppliedLive(enabled && status.data?.enabled === true);
      // A running app without an IDE pool creates one only when it restarts.
      const reserveNeedsRestart = enabled && status.data?.enabled === true && !status.data.reserved && nextReserved > 0
        && nextReserved !== poolLimits(savedWarmPool!).reservedSize;
      setNeedsRestart(status.data?.availability?.state !== 'unavailable' &&
        (savedWarmPool?.enabled !== enabled || (enabled && status.data?.enabled !== true) || reserveNeedsRestart));
      setSaved(true);
      config.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const bridge = desktopBridge();
  const restart = async () => {
    try {
      if (await bridge?.relaunch?.() !== true) {
        throw new Error('Restart was not confirmed');
      }
    } catch {
      setError('Restart not confirmed. Wait for active work to finish, then try again.');
    }
  };
  const healthChanged = () => { status.reload(); void refreshMetasessionHealth(); };
  const faultAction = (fault: FlowFault) => {
    if (fault.action === 'choose-cli') return <Button onClick={() => setChoosingCli(true)}>Choose CLI</Button>;
    if (fault.action === 'retry-status') {
      return <Button variant="ghost" onClick={status.reload}><RefreshIcon size={13} /> Retry</Button>;
    }
    if (fault.action === 'health') {
      return <MetasessionHealthActions health={status.data!.health!} providerId={status.data!.availability?.providerId}
        onChanged={healthChanged} />;
    }
    return null;
  };
  const loading = config.loading && !config.data;

  const body = (
    <>
      {loading && <Loader label="Loading pool configuration" />}
      {config.error && (
        <ErrorState
          error={config.cause ?? config.error}
          onRetry={config.reload}
        />
      )}

      {config.data && !savedWarmPool && (
        <EmptyState message="Warm pool configuration is unavailable." />
      )}

      {savedWarmPool && (
        <div className="metapool-editor">
          {choosingCli && <CliSelector resumeSession={false} onClose={() => {
            setChoosingCli(false);
            status.reload();
          }} />}
          <MetasessionFlow
            status={status.data ?? null}
            failed={Boolean(status.error)}
            now={now}
            enabled={enabled}
            disabled={busy}
            onToggle={edit(setEnabled)}
            agent={{ value: size, min: 1, max: Math.max(AGENT_MAX_SLOTS, size), onChange: edit(setSize) }}
            ide={{ value: reservedSize, min: 0, max: MAX_RESERVED_SIZE, onChange: edit(setReservedSize) }}
            suggested={live?.suggestedSize}
            onOpenSession={setDetailId}
            faultAction={faultAction}
            onDemand={live ? undefined : <OnDemandSessions />}
          />

          <ErrorText error={error} />

          <div className="metapool-actions">
            <Button onClick={save} disabled={busy}>
              {busy ? (
                <>
                  <Spinner size={13} label="Saving" /> Saving…
                </>
              ) : (
                'Save changes'
              )}
            </Button>
            {saved && (
              <span className="metapool-saved">
                {needsRestart ? (
                  <>
                    Saved — restart to apply.
                    {bridge && (
                      <Button
                        variant="ghost"
                        onClick={restart}
                      >
                        Restart now
                      </Button>
                    )}
                  </>
                ) : (
                  appliedLive ? 'Saved — applied live.' : 'Saved — settings retained.'
                )}
              </span>
            )}
          </div>
        </div>
      )}

      <details className="settings-advanced" onToggle={(event) => setAdvanced(event.currentTarget.open)}>
        <summary>Advanced: memory, credentials, history &amp; model</summary>
        {advanced && <>
          {savedWarmPool && <label className="metapool-memory">
            <span className="metapool-field-label">Memory per session</span>
            <input type="range" aria-label="Memory per session (MB)" min={MIN_SESSION_MEMORY_MB} max={MAX_SESSION_MEMORY_MB}
              step={4} value={sessionMemoryMb} disabled={busy}
              onChange={(e) => edit(setSessionMemoryMb)(Number(e.target.value))} />
            <output>{sessionMemoryMb} MB</output>
          </label>}
          {status.data?.health && <MetasessionHealthPanel health={status.data.health}
            providerId={status.data.availability?.providerId} onChanged={healthChanged} />}
          {live && <MetasessionCapacityChart history={status.data!.history} />}
          {savedWarmPool && <MetasessionUsagePanel />}
          <details className="metapool-model-settings">
            <summary>Provider and model</summary><MetaModelPicker />
          </details>
        </>}
      </details>

      {detail && (
        <SessionDetailsModal
          info={detail}
          model={status.data?.model}
          now={now}
          onClose={() => setDetailId(null)}
          onControl={async (action) => {
            await (action === 'stop' ? api.stopMetaSession(detail.id) : api.recycleMetaSession(detail.id));
            status.reload();
          }}
          onPrompt={async (prompt) => {
            status.reload();
            try {
              return (await api.promptMetaSession(detail.id, prompt)).text;
            } finally {
              status.reload();
            }
          }}
        />
      )}
    </>
  );

  if (embedded) {
    return body;
  }

  return (
    <Card>
      <div className="page-header">
        <div className="page-header-main">
          <IconBadge icon={<ActivityIcon size={22} />} tone="accent" />
          <h2 className="page-title">Metasessions</h2>
        </div>
      </div>
      {body}
    </Card>
  );
}
