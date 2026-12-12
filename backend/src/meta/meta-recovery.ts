import { ProviderError } from '../kernel/error-types.js';
import type { MetaCredentialSource } from '../github-auth/github-credential-env.js';
import { classifyMetaFailure, isCredentialFailure, type MetaFailureKind } from './meta-failure.js';
import { MetaAbortError } from './meta-runner.js';

/**
 * Keeps the warm metasession pool working on its own (the IDE's AI features
 * depend on it). When sessions fail on credentials it holds new work, refreshes
 * credentials, and tries each credential source with one small verification
 * turn on a fresh session. The source that works is remembered so new
 * metasessions start with it. When nothing works it stops churning, asks the
 * user for a concrete action, and keeps retrying in the background and on any
 * credential change.
 */

export type MetaHealthState = 'healthy' | 'recovering' | 'needs-action' | 'degraded';
export type MetaRecoveryAction = 'sign-in-github' | 'open-cli-login' | 'retry' | 'restart';
export type MetaRecoveryTrigger = 'auto' | 'manual' | 'credential-change' | 'scheduled';

export interface MetaRecoveryAttempt {
  source: MetaCredentialSource;
  at: number;
  ok: boolean;
  kind?: MetaFailureKind;
  summary?: string;
}

export interface MetaIncident {
  id: string;
  kind: MetaFailureKind;
  summary: string;
  trigger: MetaRecoveryTrigger;
  openedAt: number;
  resolvedAt?: number;
  /** How it ended, e.g. "Recovered using the CLI's own sign-in". */
  resolution?: string;
  attempts: MetaRecoveryAttempt[];
}

export interface MetaHealth {
  state: MetaHealthState;
  /** Epoch ms the current state began. */
  since: number;
  /** One readable sentence for banners. */
  message: string;
  actions: MetaRecoveryAction[];
  activeSource: MetaCredentialSource;
  pinnedSource: 'auto' | MetaCredentialSource;
  rememberedSource: MetaCredentialSource | null;
  lastFailure?: { kind: MetaFailureKind; summary: string; at: number };
  lastSuccessAt?: number;
  /** The open incident, if any. */
  incident?: MetaIncident;
  /** Recent incidents, newest first (including the open one). */
  incidents: MetaIncident[];
}

/** Strict-warm work cannot run until the user acts; carries what to do. */
export class MetaSessionsUnavailableError extends ProviderError {
  readonly health: MetaHealth;
  constructor(health: MetaHealth) {
    super(`Metasessions need attention: ${health.message}`);
    this.name = 'MetaSessionsUnavailableError';
    this.health = health;
  }
}

export interface MetaRecoveryDeps {
  pool: {
    hold(): void;
    releaseHold(): void;
    restart(reason: string): void;
    recycle(reason: string): void;
    generation(): number;
    /** Runs one tiny turn on a fresh session, bypassing the hold. */
    probe(timeoutMs: number): Promise<void>;
    /** Latest boot failure in the given generation, if a fresh session could not start. */
    bootFailure(generation: number): string | undefined;
  };
  credentials: { refresh(): Promise<unknown> };
  sources: {
    pinned(): 'auto' | MetaCredentialSource;
    remembered(): MetaCredentialSource | null;
    remember(source: MetaCredentialSource): void;
    active(): MetaCredentialSource;
    use(source: MetaCredentialSource): void;
    /** Bumped whenever the user changes the credential setting. */
    version(): number;
  };
  canOpenCliLogin(): boolean;
  config(): { probeTimeoutMs: number; retryNeedsActionMs: number };
  now(): number;
  schedule(run: () => void, ms: number): () => void;
  log: { info(message: string, data: object): void; warn(message: string, data: object): void };
  newId(): string;
}

export interface MetaRecovery {
  observeFailure(message: string, info: { generation: number; aborted: boolean; purpose: string }): void;
  observeSuccess(info: { generation: number; purpose: string }): void;
  recover(trigger: MetaRecoveryTrigger): Promise<MetaHealth>;
  /** The IDE's credentials changed (sign-in, refreshed token). */
  credentialsChanged(): void;
  /** Resolves when strict-warm work may run; waits (bounded) during recovery. */
  awaitUsable(waitMs: number, signal?: AbortSignal): Promise<void>;
  health(): MetaHealth;
  dispose(): void;
}

export const HEALTH_PROBE_PURPOSE = 'health-probe';
const MAX_INCIDENTS = 20;
const OTHER: Record<MetaCredentialSource, MetaCredentialSource> = {
  'ide-token': 'provider-default',
  'provider-default': 'ide-token',
};
const SOURCE_LABEL: Record<MetaCredentialSource, string> = {
  'ide-token': 'the IDE’s GitHub sign-in',
  'provider-default': 'the CLI’s own sign-in',
};

export function createMetaRecovery(deps: MetaRecoveryDeps): MetaRecovery {
  let state: MetaHealthState = 'healthy';
  let since = deps.now();
  let message = 'Metasessions are working.';
  let actions: MetaRecoveryAction[] = [];
  let lastFailure: MetaHealth['lastFailure'];
  let lastSuccessAt: number | undefined;
  let open: MetaIncident | undefined;
  const incidents: MetaIncident[] = [];
  let running: Promise<MetaHealth> | null = null;
  let cancelRetry: (() => void) | null = null;
  let disposed = false;

  const enter = (next: MetaHealthState, text: string, nextActions: MetaRecoveryAction[] = []) => {
    if (next !== state) since = deps.now();
    state = next;
    message = text;
    actions = nextActions;
  };

  const health = (): MetaHealth => ({
    state, since, message, actions: [...actions],
    activeSource: deps.sources.active(),
    pinnedSource: deps.sources.pinned(),
    rememberedSource: deps.sources.remembered(),
    ...(lastFailure ? { lastFailure: { ...lastFailure } } : {}),
    ...(lastSuccessAt !== undefined ? { lastSuccessAt } : {}),
    ...(open ? { incident: structuredClone(open) } : {}),
    incidents: incidents.map((incident) => structuredClone(incident)),
  });

  const openIncident = (trigger: MetaRecoveryTrigger): MetaIncident => {
    if (open) return open;
    open = {
      id: deps.newId(), trigger, openedAt: deps.now(), attempts: [],
      kind: lastFailure?.kind ?? 'unknown',
      summary: lastFailure?.summary ?? (trigger === 'manual' ? 'Recovery requested by the user.' : 'Metasessions stopped working.'),
    };
    incidents.unshift(open);
    incidents.splice(MAX_INCIDENTS);
    deps.log.warn('Metasession incident opened', { id: open.id, kind: open.kind, summary: open.summary, trigger });
    return open;
  };

  const resolve = (resolution: string) => {
    if (open) {
      open.resolvedAt = deps.now();
      open.resolution = resolution;
      deps.log.info('Metasession incident resolved', { id: open.id, resolution, attempts: open.attempts.length });
      open = undefined;
    }
  };

  // Only called from run(), which has already cleared any pending retry.
  const scheduleRetry = () => {
    cancelRetry = deps.schedule(() => {
      cancelRetry = null;
      if (state === 'needs-action') void recover('scheduled');
    }, deps.config().retryNeedsActionMs);
  };

  const attempt = async (source: MetaCredentialSource): Promise<MetaRecoveryAttempt> => {
    deps.sources.use(source);
    deps.pool.restart(`Recovery: trying ${SOURCE_LABEL[source]}`);
    const generation = deps.pool.generation();
    try {
      await deps.pool.probe(deps.config().probeTimeoutMs);
      return { source, at: deps.now(), ok: true };
    } catch (error) {
      // A fresh session that could not even start explains a probe timeout better.
      const text = deps.pool.bootFailure(generation) ?? (error instanceof Error ? error.message : String(error));
      const failure = classifyMetaFailure(text);
      return { source, at: deps.now(), ok: false, kind: failure.kind, summary: failure.summary };
    }
  };

  const tryCandidates = async (incident: MetaIncident): Promise<MetaRecoveryAttempt | undefined> => {
    const pinned = deps.sources.pinned();
    const first = pinned === 'auto' ? deps.sources.remembered() ?? deps.sources.active() : pinned;
    const candidates = pinned === 'auto' ? [first, OTHER[first]] : [first];
    let last: MetaRecoveryAttempt | undefined;
    for (const source of candidates) {
      if (disposed) break;
      last = await attempt(source);
      incident.attempts.push(last);
      deps.log.info('Metasession recovery attempt', { incident: incident.id, ...last });
      // Only a credential problem is worth trying another credential for.
      if (last.ok || !isCredentialFailure(last.kind!)) break;
    }
    return last;
  };

  const run = async (trigger: MetaRecoveryTrigger): Promise<MetaHealth> => {    cancelRetry?.();
    cancelRetry = null;
    const incident = openIncident(trigger);
    enter('recovering', 'Restoring metasessions…');
    deps.log.info('Metasession recovery started', { incident: incident.id, trigger });
    deps.pool.hold();
    try {
      try {
        await deps.credentials.refresh();
      } catch (error) {
        deps.log.warn('Credential refresh during recovery failed', { error: error instanceof Error ? error.message : String(error) });
      }
      // A credential setting changed by the user mid-recovery must be verified
      // itself; a result for the previous setting never counts.
      let last: MetaRecoveryAttempt | undefined;
      let version: number;
      do {
        version = deps.sources.version();
        last = await tryCandidates(incident);
      } while (!disposed && deps.sources.version() !== version);
      if (last?.ok) {
        if (deps.sources.pinned() === 'auto') deps.sources.remember(last.source);
        lastSuccessAt = last.at;
        resolve(`Recovered using ${SOURCE_LABEL[last.source]}.`);
        enter('healthy', 'Metasessions are working.');
        return health();
      }
      if (last && isCredentialFailure(last.kind!)) {
        const access = last.kind === 'access';
        enter('needs-action', access
          ? 'The signed-in account cannot use Copilot for metasessions. Sign in with an account that has Copilot access, then retry.'
          : 'Metasessions cannot sign in. Sign in again, then retry — the IDE retries automatically too.',
        [...(access ? [] : ['sign-in-github' as const]), ...(deps.canOpenCliLogin() ? ['open-cli-login' as const] : []), 'retry']);
        scheduleRetry();
      } else {
        enter('degraded', last?.summary
          ? `Metasessions are failing: ${last.summary}`
          : 'Metasessions are failing.', ['restart', 'retry']);
      }
      deps.log.warn('Metasession recovery needs attention', { incident: incident.id, state, message });
      return health();
    } finally {
      deps.pool.releaseHold();
    }
  };

  const recover = (trigger: MetaRecoveryTrigger): Promise<MetaHealth> => {
    if (disposed) return Promise.resolve(health());
    running ??= run(trigger).finally(() => { running = null; });
    return running;
  };

  return {
    observeFailure(text, info) {
      if (info.aborted || info.purpose === HEALTH_PROBE_PURPOSE || info.generation < deps.pool.generation()) return;
      const failure = classifyMetaFailure(text);
      lastFailure = { ...failure, at: deps.now() };
      if (isCredentialFailure(failure.kind)) {
        if (state === 'healthy' || state === 'degraded') void recover('auto');
      } else if (state === 'healthy') {
        enter('degraded', `Metasessions are failing: ${failure.summary}`, ['restart', 'retry']);
      }
    },
    observeSuccess(info) {
      if (info.purpose === HEALTH_PROBE_PURPOSE || info.generation < deps.pool.generation()) return;
      lastSuccessAt = deps.now();
      if (state === 'degraded') {
        resolve('Metasessions recovered on their own.');
        enter('healthy', 'Metasessions are working.');
      }
    },
    recover,
    credentialsChanged() {
      if (state === 'needs-action') {
        void recover('credential-change');
      } else if (state !== 'recovering') {
        // Running sessions hold the old token; replace them as they free up.
        deps.pool.recycle('GitHub credentials changed');
      }
    },
    async awaitUsable(waitMs, signal) {
      const cancelled = () => new MetaAbortError({ kind: 'aborted', termination: 'not-started' });
      if (signal?.aborted) throw cancelled();
      if (state === 'recovering' && running) {
        let stop!: () => void;
        const stopped = new Promise<void>((done) => { stop = done; });
        const cancel = deps.schedule(stop, waitMs);
        signal?.addEventListener('abort', stop, { once: true });
        try {
          await Promise.race([running, stopped]);
        } finally {
          cancel();
          signal?.removeEventListener('abort', stop);
        }
      }
      // A cancelled request ends as a cancellation, not as unavailability.
      if (signal?.aborted) throw cancelled();
      if (state === 'needs-action' || state === 'recovering') throw new MetaSessionsUnavailableError(health());
    },
    health,
    dispose() {
      disposed = true;
      cancelRetry?.();
      cancelRetry = null;
    },
  };
}
