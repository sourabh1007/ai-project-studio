import { useEffect, useMemo, useState } from 'react';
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
  ringLayout, serviceHue, serviceName, usageBars, type UsageMetric,
} from '../../lib/metasession-view.js';
import { formatDuration } from '../../lib/metasession-format.js';
import type { MetaCredentialSource, MetaHealth, MetaPoolStat, MetaPoolsStatus, MetaRecoveryAction } from '../../lib/types.js';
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
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<'github' | 'cli' | null>(null);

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
  const act = (action: MetaRecoveryAction) => {
    if (action === 'sign-in-github') setSignIn('github');
    else if (action === 'open-cli-login') setSignIn('cli');
    else if (action === 'restart') void run(action, () => api.restartMetaPool());
    else void run(action, () => api.recoverMetaPool());
  };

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
          {health.actions.map((action) => (
            <Button key={action} variant={action === 'retry' || action === 'restart' ? 'ghost' : 'primary'}
              loading={busy === action} disabled={busy !== null} onClick={() => act(action)}>
              {ACTION_LABEL[action]}
            </Button>
          ))}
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
    </section>
  );
}

/**
 * The pool at a glance: the IDE at the centre, each warm session on a ring.
 * Busy sessions glow in the colour of the IDE service using them, with work
 * flowing along their link; warming sessions spin up; retiring ones fade.
 */
export function MetasessionPoolMap({ pool, health, onSelect }: {
  pool: MetaPoolStat;
  health?: MetaHealth;
  onSelect: (sessionId: string) => void;
}) {
  const size = 300;
  const center = size / 2;
  const radius = pool.sessions.length > 8 ? 112 : 98;
  const points = ringLayout(pool.sessions.length, radius, center, center);
  const services = useMemo(() => {
    const names = new Map<string, number>();
    for (const session of pool.sessions) {
      if (session.live) {
        const name = serviceName(session.live.purpose, session.live.label);
        names.set(name, (names.get(name) ?? 0) + 1);
      }
    }
    return [...names.entries()];
  }, [pool.sessions]);
  return (
    <div className={`mh-map${health ? ` mh-map-${health.state}` : ''}`}>
      <svg viewBox={`0 0 ${size} ${size}`} role="group"
        aria-label={`${pool.live} metasessions: ${pool.busy} busy, ${pool.idle} idle${pool.held ? ', paused for recovery' : ''}`}>
        <circle className="mh-ring" cx={center} cy={center} r={radius} />
        {pool.sessions.map((session, index) => {
          const point = points[index]!;
          const busy = session.state === 'busy' && session.live;
          const hue = busy ? serviceHue(serviceName(session.live!.purpose, session.live!.label)) : 0;
          return busy ? (
            <line key={`link-${session.id}`} className="mh-link" x1={center} y1={center} x2={point.x} y2={point.y}
              style={{ stroke: `hsl(${hue} 70% 55%)` }} />
          ) : null;
        })}
        <g className={`mh-core${pool.held ? ' is-held' : ''}`}>
          <circle cx={center} cy={center} r={30} />
          <text x={center} y={center - 2} textAnchor="middle">IDE</text>
          <text className="mh-core-sub" x={center} y={center + 12} textAnchor="middle">{pool.served} served</text>
        </g>
        {pool.sessions.map((session, index) => {
          const point = points[index]!;
          const live = session.live;
          const hue = live ? serviceHue(serviceName(live.purpose, live.label)) : undefined;
          return (
            <g key={session.id} className={`mh-node mh-node-${session.state}${session.retiring ? ' is-retiring' : ''}`}
              transform={`translate(${point.x} ${point.y})`} role="button" tabIndex={0}
              aria-label={`Metasession ${session.id}, ${session.state}${live ? `, serving ${serviceName(live.purpose, live.label)}` : ''}`}
              onClick={() => onSelect(session.id)}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(session.id); } }}
              style={hue === undefined ? undefined : { ['--node-hue' as string]: String(hue) }}>
              <circle className="mh-node-halo" r={17} />
              <circle className="mh-node-body" r={12} />
              <text y={4} textAnchor="middle">{session.id}</text>
            </g>
          );
        })}
      </svg>
      {services.length > 0 && (
        <ul className="mh-map-legend" aria-label="Services using metasessions now">
          {services.map(([name, count]) => (
            <li key={name}><i style={{ background: `hsl(${serviceHue(name)} 70% 55%)` }} />{name}{count > 1 ? ` ×${count}` : ''}</li>
          ))}
        </ul>
      )}
    </div>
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
  useEffect(() => {
    const timer = setInterval(usage.reload, 30_000);
    return () => clearInterval(timer);
  }, [usage.reload]);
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
                <span className="mh-usage-name"><i style={{ background: `hsl(${serviceHue(service.service)} 70% 55%)` }} />{service.service}</span>
                <span className="mh-usage-track">
                  <span className="mh-usage-fill" style={{ width: `${percent}%`, background: `hsl(${serviceHue(service.service)} 70% 55%)` }} />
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