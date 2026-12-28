import { useState } from 'react';
import { progressFill } from '../../lib/progress.js';
import { useVisibleInterval } from '../../hooks/use-visible-interval.js';
import { useApi } from '../../app/api-context.js';
import { Button, ErrorText, Modal } from '../../components/ui.js';
import { CheckIcon, CopyIcon, RefreshIcon, WarningIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { GithubSignInModal } from '../github/github-signin.js';
import { copyText } from '../../hooks/clipboard-write.js';
import { useAsync } from '../../hooks/use-async.js';
import { refreshMetasessionHealth, useMetasessionHealth } from '../../hooks/use-metasession-health.js';
import {
  ACTION_LABEL, HEALTH_TITLE, HEALTH_TONE, SOURCE_LABEL, attemptLine, capacityPaths, cliLoginCommand, compactNumber,
  serviceColor, usageBars, type UsageMetric,
} from '../../lib/metasession-view.js';
import { formatDuration } from '../../lib/metasession-format.js';
import type { MetaCredentialSource, MetaHealth, MetaPoolsStatus, MetaRecoveryAction } from '../../lib/types.js';
import './metasession-health.css';

const SINCE = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Step-by-step help for signing the CLI in when its own login is required. */
export function CliLoginModal({ providerId, onClose, onDone }: {
  providerId: string | undefined;
  onClose: () => void;
  onDone: () => void;
}) {
  const command = cliLoginCommand(providerId);
  const [copied, setCopied] = useState(false);
  return (
    <Modal title="Sign in to the CLI" size="sm" onClose={onClose}>
      <ol className="mh-steps">
        <li>Open a terminal (or a console tab in the IDE).</li>
        <li>
          Run <code>{command}</code>
          <button type="button" className="mh-copy" aria-label={`Copy ${command}`} onClick={() => {
            void copyText(command).then((result) => setCopied(result.ok));
          }}>{copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}</button>
        </li>
        <li>Type <code>/login</code> and finish signing in, then close it.</li>
      </ol>
      <p className="muted">Metasessions then use the CLI’s own sign-in. The IDE remembers it for new metasessions.</p>
      <div className="row modal-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={onDone}>I’ve signed in — retry</Button>
      </div>
    </Modal>
  );
}

function useHealthRunner(onChanged: (next?: MetaPoolsStatus) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, work: () => Promise<MetaPoolsStatus>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      onChanged(await work());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

/** The one-click fixes the health state asks for — sign-in, retry, restart — with their dialogs. */
export function MetasessionHealthActions({ health, providerId, onChanged }: {
  health: MetaHealth;
  providerId: string | undefined;
  onChanged: (next?: MetaPoolsStatus) => void;
}) {
  const api = useApi();
  const { busy, error, run } = useHealthRunner(onChanged);
  const [signIn, setSignIn] = useState<'github' | 'cli' | null>(null);
  const act = (action: MetaRecoveryAction) => {
    if (action === 'sign-in-github') setSignIn('github');
    else if (action === 'open-cli-login') setSignIn('cli');
    else if (action === 'restart') void run(action, () => api.restartMetaPool());
    else void run(action, () => api.recoverMetaPool());
  };
  return (
    <>
      {health.actions.map((action) => (
        <Button key={action} variant={action === 'retry' || action === 'restart' ? 'ghost' : 'primary'}
          loading={busy === action} disabled={busy !== null} onClick={() => act(action)}>
          {ACTION_LABEL[action]}
        </Button>
      ))}
      <ErrorText error={error} />
      {signIn === 'github' && (
        <GithubSignInModal onClose={() => setSignIn(null)} onAuthenticated={() => {
          setSignIn(null);
          void run('recover', () => api.recoverMetaPool());
        }} />
      )}
      {signIn === 'cli' && (
        <CliLoginModal providerId={providerId} onClose={() => setSignIn(null)} onDone={() => {
          setSignIn(null);
          void run('recover', () => api.recoverMetaPool());
        }} />
      )}
    </>
  );
}

/**
 * The pool's self-healing state: what is wrong (if anything), what the IDE
 * already tried, and the one-click fixes — sign-in, retry, restart — plus the
 * credential the metasessions use.
 */
export function MetasessionHealthPanel({ health, providerId, compact = false, onChanged }: {
  health: MetaHealth | undefined;
  providerId: string | undefined;
  /** Banner and actions only (for surfaces outside Settings). */
  compact?: boolean;
  onChanged: (next?: MetaPoolsStatus) => void;
}) {
  const api = useApi();
  const { busy, error, run } = useHealthRunner(onChanged);

  if (!health) return null;
  const tone = HEALTH_TONE[health.state];
  const incidents = health.incidents.slice(0, 5);
  return (
    <section className={`mh-panel mh-tone-${tone}`} aria-label="Metasession health">
      <div className="mh-banner" role={health.state === 'needs-action' ? 'alert' : 'status'}>
        <span className={`mh-orb mh-orb-${health.state}`} aria-hidden="true">
          {health.state === 'recovering' ? <Spinner size={14} label="Recovering" />
            : health.state === 'healthy' ? <CheckIcon size={14} /> : <WarningIcon size={14} />}
        </span>
        <div className="mh-banner-text">
          <strong>{HEALTH_TITLE[health.state]}</strong>
          <span>{health.message} <span className="muted">· since {SINCE(health.since)}</span></span>
          {health.lastFailure && health.state !== 'healthy' && (
            <span className="mh-cause" title={health.lastFailure.summary}>Last error ({health.lastFailure.kind}): {health.lastFailure.summary}</span>
          )}
        </div>
        <div className="mh-actions">
          <MetasessionHealthActions health={health} providerId={providerId} onChanged={onChanged} />
          {health.state === 'healthy' && (
            <>
              <Button variant="ghost" loading={busy === 'recover'} disabled={busy !== null}
                title="Verify the sessions and credentials now" onClick={() => void run('recover', () => api.recoverMetaPool())}>
                <RefreshIcon size={12} /> Verify now
              </Button>
              <Button variant="ghost" loading={busy === 'restart'} disabled={busy !== null}
                title="Replace every session with a fresh one" onClick={() => void run('restart', () => api.restartMetaPool())}>
                Restart sessions
              </Button>
            </>
          )}
        </div>
      </div>
      <ErrorText error={error} />

      {!compact && <div className="mh-source">
        <label htmlFor="mh-source-select">Credential</label>
        <select id="mh-source-select" className="select" value={health.pinnedSource} disabled={busy !== null}
          onChange={(event) => void run('source', () => api.setMetaCredentialSource(event.target.value as 'auto' | MetaCredentialSource))}>
          <option value="auto">Automatic — use what works ({SOURCE_LABEL[health.activeSource]})</option>
          <option value="ide-token">{SOURCE_LABEL['ide-token']}</option>
          <option value="provider-default">{SOURCE_LABEL['provider-default']}</option>
        </select>
        {health.rememberedSource && (
          <span className="muted">Remembered: {SOURCE_LABEL[health.rememberedSource]}</span>
        )}
      </div>}

      {!compact && incidents.length > 0 && (
        <details className="mh-incidents" open={health.state !== 'healthy'}>
          <summary>Recent incidents ({health.incidents.length})</summary>
          <ol>
            {incidents.map((incident) => (
              <li key={incident.id} className={incident.resolvedAt ? 'is-resolved' : 'is-open'}>
                <span className="mh-incident-kind">{incident.kind}</span>
                <span className="mh-incident-summary">{incident.summary}</span>
                <span className="muted">
                  {SINCE(incident.openedAt)} · {incident.resolvedAt ? incident.resolution : 'open'}
                </span>
                {incident.attempts.length > 0 && (
                  <ul className="mh-attempts">
                    {incident.attempts.map((attempt) => (
                      <li key={`${attempt.at}-${attempt.source}`} className={attempt.ok ? 'is-ok' : 'is-failed'}>
                        {attemptLine(attempt)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

const WINDOWS: Array<{ hours: number; label: string }> = [
  { hours: 24, label: '24 h' }, { hours: 168, label: '7 days' }, { hours: 720, label: '30 days' },
];
const METRICS: Array<{ id: UsageMetric; label: string }> = [
  { id: 'turns', label: 'Turns' }, { id: 'tokens', label: 'Tokens' }, { id: 'credits', label: 'Credits' },
];

/** Which IDE services use metasessions, and how much — animated bars per service. */
export function MetasessionUsagePanel() {
  const api = useApi();
  const [hours, setHours] = useState(24);
  const [metric, setMetric] = useState<UsageMetric>('turns');
  const usage = useAsync(() => api.getMetaUsage(hours), [hours]);
  useVisibleInterval(usage.reload, 30_000);
  const bars = usage.data ? usageBars(usage.data.services, metric) : [];
  return (
    <section className="mh-usage" aria-label="Metasession usage by service">
      <div className="mh-usage-head">
        <h3>Usage by service</h3>
        <div className="segmented" role="radiogroup" aria-label="Measure">
          {METRICS.map((entry) => (
            <button key={entry.id} type="button" role="radio" aria-checked={metric === entry.id}
              className={`segmented-item${metric === entry.id ? ' is-active' : ''}`} onClick={() => setMetric(entry.id)}>{entry.label}</button>
          ))}
        </div>
        <select className="select" aria-label="Window" value={hours} onChange={(event) => setHours(Number(event.target.value))}>
          {WINDOWS.map((entry) => <option key={entry.hours} value={entry.hours}>{entry.label}</option>)}
        </select>
      </div>
      <ErrorText error={usage.error} />
      {usage.data && (
        <>
          <p className="muted mh-usage-totals">
            {usage.data.totals.turns} turns · {usage.data.totals.warm} warm · {usage.data.totals.cold} cold ·{' '}
            {usage.data.totals.failed} failed · {compactNumber(usage.data.totals.inputTokens + usage.data.totals.outputTokens)} tokens ·{' '}
            {compactNumber(usage.data.totals.credits)} credits
          </p>
          {bars.length === 0 && <p className="muted">No metasession work in this window.</p>}
          <ul className="mh-usage-bars">
            {bars.map(({ service, value, percent }, index) => (
              <li key={service.service} style={{ ['--bar-delay' as string]: `${index * 40}ms` }}>
                <span className="mh-usage-name"><i style={{ background: serviceColor(service.service) }} />{service.service}</span>
                <span className="mh-usage-track">
                  <span className="mh-usage-fill" style={{ ...progressFill(percent), background: serviceColor(service.service) }} />
                </span>
                <span className="mh-usage-value">{compactNumber(value)}</span>
                <span className="mh-usage-meta muted">
                  {service.warm} warm · {service.cold} cold{service.failed ? ` · ${service.failed} failed` : ''}
                  {service.avgDurationMs !== null ? ` · avg ${formatDuration(service.avgDurationMs)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Busy / idle / warming sessions over time, with the queue as a line. */
export function MetasessionCapacityChart({ history }: { history: MetaPoolsStatus['history'] }) {
  const samples = history?.samples ?? [];
  const paths = capacityPaths(samples, 600, 120);
  if (!paths.max) return null;
  return (
    <section className="mh-capacity" aria-label="Metasession capacity over time">
      <h3>Capacity over time</h3>
      <svg viewBox="0 0 600 120" preserveAspectRatio="none" role="img"
        aria-label={`Up to ${paths.max} sessions or queued requests over the last ${samples.length} samples`}>
        <path className="mh-cap-busy" d={paths.busy} />
        <path className="mh-cap-idle" d={paths.idle} />
        <path className="mh-cap-warming" d={paths.warming} />
        <path className="mh-cap-queued" d={paths.queued} />
      </svg>
      <div className="mh-capacity-legend muted">
        <span><i className="mh-cap-busy" /> busy</span>
        <span><i className="mh-cap-idle" /> idle</span>
        <span><i className="mh-cap-warming" /> warming</span>
        <span><i className="mh-cap-queued" /> queued</span>
        <span>peak {paths.max}</span>
      </div>
    </section>
  );
}

/**
 * Inline banner for surfaces that depend on metasessions (e.g. the Review
 * Board): appears only while they are not healthy, with the same one-click fixes.
 */
export function MetasessionHealthBanner() {
  const { health, providerId } = useMetasessionHealth();
  if (!health || health.state === 'healthy') return null;
  return (
    <div className="mh-inline-banner">
      <MetasessionHealthPanel compact health={health} providerId={providerId}
        onChanged={() => void refreshMetasessionHealth()} />
    </div>
  );
}