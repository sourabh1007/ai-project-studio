import { describe, expect, it, vi } from 'vitest';
import { createMetaRecovery, HEALTH_PROBE_PURPOSE, MetaSessionsUnavailableError, type MetaRecoveryDeps } from './meta-recovery.js';
import type { MetaCredentialSource } from '../github-auth/github-credential-env.js';

const AUTH = 'ACP error -32603: 401 "unauthorized: token authentication failed": 🤖 Agency | Failed to reclaim scratch directory "x"';

function setup(options: {
  probe?: (source: MetaCredentialSource) => Promise<void>;
  pinned?: 'auto' | MetaCredentialSource;
  remembered?: MetaCredentialSource | null;
  refresh?: () => Promise<unknown>;
  bootFailure?: string;
  canOpenCliLogin?: boolean;
} = {}) {
  let active: MetaCredentialSource = 'ide-token';
  let remembered = options.remembered ?? null;
  let generation = 0;
  let now = 1000;
  const timers: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  const events: string[] = [];
  const deps: MetaRecoveryDeps = {
    pool: {
      hold: () => events.push('hold'),
      releaseHold: () => events.push('release'),
      restart: (reason) => { generation += 1; events.push(`restart:${reason}`); },
      recycle: (reason) => { generation += 1; events.push(`recycle:${reason}`); },
      generation: () => generation,
      probe: vi.fn(async () => { now += 10; await (options.probe ?? (async () => undefined))(active); }),
      bootFailure: () => options.bootFailure,
    },
    credentials: { refresh: options.refresh ?? (async () => events.push('refresh')) },
    sources: {
      pinned: () => options.pinned ?? 'auto',
      remembered: () => remembered,
      remember: (source) => { remembered = source; events.push(`remember:${source}`); },
      active: () => active,
      use: (source) => { active = source; },
      version: () => 0,
    },
    canOpenCliLogin: () => options.canOpenCliLogin ?? true,
    config: () => ({ probeTimeoutMs: 5000, retryNeedsActionMs: 60_000 }),
    now: () => now,
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    },
    log: { info: vi.fn(), warn: vi.fn() },
    newId: () => `incident-${timers.length}-${events.length}`,
  };
  const recovery = createMetaRecovery(deps);
  const failOnCurrent = (text = AUTH, extra: Partial<{ aborted: boolean; purpose: string; generation: number }> = {}) =>
    recovery.observeFailure(text, { generation, aborted: false, purpose: 'review-board', ...extra });
  return { recovery, deps, events, timers, failOnCurrent, get active() { return active; }, get generation() { return generation; } };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('meta recovery', () => {
  it('recovers a 401 by switching to the CLI’s own sign-in, remembering it, without touching other work', async () => {
    const t = setup({ probe: async (source) => { if (source === 'ide-token') throw new Error('401 unauthorized'); } });
    t.failOnCurrent();
    expect(t.recovery.health()).toMatchObject({ state: 'recovering', message: 'Restoring metasessions…' });
    await settle();
    const health = t.recovery.health();
    expect(health).toMatchObject({ state: 'healthy', activeSource: 'provider-default', rememberedSource: 'provider-default', actions: [] });
    expect(health.incidents[0]).toMatchObject({
      kind: 'auth', summary: 'ACP error -32603: 401 "unauthorized: token authentication failed"', trigger: 'auto',
      resolution: 'Recovered using the CLI’s own sign-in.',
      attempts: [{ source: 'ide-token', ok: false, kind: 'auth' }, { source: 'provider-default', ok: true }],
    });
    expect(t.events).toEqual(['hold', 'refresh', 'restart:Recovery: trying the IDE’s GitHub sign-in',
      'restart:Recovery: trying the CLI’s own sign-in', 'remember:provider-default', 'release']);
  });

  it('starts from the remembered source and asks the user when no source works, then retries on its own', async () => {
    const t = setup({ remembered: 'provider-default', probe: async () => { throw new Error('Bad credentials'); } });
    const result = await t.recovery.recover('manual');
    expect(result).toMatchObject({ state: 'needs-action', actions: ['sign-in-github', 'open-cli-login', 'retry'] });
    expect(result.incident?.attempts.map((attempt) => attempt.source)).toEqual(['provider-default', 'ide-token']);
    expect(result.incident).toMatchObject({ trigger: 'manual', summary: 'Recovery requested by the user.' });
    await expect(t.recovery.awaitUsable(0)).rejects.toBeInstanceOf(MetaSessionsUnavailableError);
    // No churn: further failures while waiting for the user start nothing.
    t.failOnCurrent();
    expect(t.recovery.health().state).toBe('needs-action');
    expect(t.timers.at(-1)).toMatchObject({ ms: 60_000, cancelled: false });
    t.timers.at(-1)!.run();
    expect(t.recovery.health().state).toBe('recovering');
    await settle();
    expect(t.recovery.health().state).toBe('needs-action');
  });

  it('honours a pinned source, explains missing Copilot access, and omits CLI login when unavailable', async () => {
    const t = setup({ pinned: 'ide-token', canOpenCliLogin: false, probe: async () => { throw new Error('HTTP 403 Forbidden'); } });
    const result = await t.recovery.recover('manual');
    expect(result.incident?.attempts.map((attempt) => attempt.source)).toEqual(['ide-token']);
    expect(result).toMatchObject({ state: 'needs-action', actions: ['retry'] });
    expect(result.message).toContain('cannot use Copilot');
    expect(t.events).not.toContain('remember:ide-token');
  });

  it('does not keep a pinned source in memory as the remembered remedy', async () => {
    const t = setup({ pinned: 'provider-default' });
    await t.recovery.recover('manual');
    expect(t.recovery.health()).toMatchObject({ state: 'healthy', rememberedSource: null, activeSource: 'provider-default' });
  });

  it('stops trying credentials on a non-credential failure and reports the boot failure behind a probe timeout', async () => {
    const t = setup({ bootFailure: 'spawn agency ENOENT', probe: async () => { throw new Error('timed out'); }, refresh: async () => { throw new Error('gh missing'); } });
    const result = await t.recovery.recover('manual');
    expect(result).toMatchObject({ state: 'degraded', actions: ['restart', 'retry'], message: 'Metasessions are failing: spawn agency ENOENT' });
    expect(result.incident?.attempts).toHaveLength(1);
    expect(t.deps.log.warn).toHaveBeenCalledWith('Credential refresh during recovery failed', { error: 'gh missing' });
  });

  it('reports a generic failure when the probe throws a non-error', async () => {
    const t = setup({ pinned: 'ide-token', probe: async () => { throw 'weird'; } });
    expect((await t.recovery.recover('manual')).message).toBe('Metasessions are failing: weird');
  });

  it('degrades on ordinary failures, heals on a later success, and ignores stale, aborted and probe results', () => {
    const t = setup();
    t.failOnCurrent('stale', { generation: -1 });
    t.failOnCurrent('stopped', { aborted: true });
    t.failOnCurrent('probe', { purpose: HEALTH_PROBE_PURPOSE });
    expect(t.recovery.health()).toMatchObject({ state: 'healthy' });
    expect(t.recovery.health().lastFailure).toBeUndefined();
    t.failOnCurrent('ACP process exited (code 1)');
    expect(t.recovery.health()).toMatchObject({ state: 'degraded', lastFailure: { kind: 'process' } });
    t.failOnCurrent('another crash');
    expect(t.recovery.health().state).toBe('degraded');
    t.recovery.observeSuccess({ generation: -1, purpose: 'x' });
    t.recovery.observeSuccess({ generation: 0, purpose: HEALTH_PROBE_PURPOSE });
    expect(t.recovery.health().state).toBe('degraded');
    t.recovery.observeSuccess({ generation: 0, purpose: 'review-board' });
    expect(t.recovery.health()).toMatchObject({ state: 'healthy', lastSuccessAt: 1000 });
  });

  it('a credential failure while degraded starts recovery; a success while healthy changes nothing', async () => {
    const t = setup();
    t.recovery.observeSuccess({ generation: 0, purpose: 'x' });
    t.failOnCurrent('exited');
    t.failOnCurrent();
    expect(t.recovery.health().state).toBe('recovering');
    await settle();
    expect(t.recovery.health().state).toBe('healthy');
  });

  it('shares one recovery between concurrent triggers', async () => {
    const t = setup();
    const first = t.recovery.recover('manual');
    const second = t.recovery.recover('auto');
    expect(await first).toEqual(await second);
    expect(t.deps.pool.probe).toHaveBeenCalledOnce();
  });

  it('recycles stale sessions on a credential change, or recovers when waiting for the user', async () => {
    const t = setup({ probe: async (source) => { if (source === 'ide-token') throw new Error('401'); } });
    t.recovery.credentialsChanged();
    expect(t.events).toEqual(['recycle:GitHub credentials changed']);
    const fail = setup({ pinned: 'ide-token', probe: async () => { throw new Error('401'); } });
    await fail.recovery.recover('manual');
    fail.recovery.credentialsChanged();
    expect(fail.recovery.health().state).toBe('recovering');
    fail.recovery.credentialsChanged();
    await settle();
    expect(fail.timers.filter((timer) => !timer.cancelled)).toHaveLength(1);
  });

  it('lets strict work wait for recovery in progress, bounded and cancellable', async () => {
    let finish!: () => void;
    const t = setup({ probe: () => new Promise((resolve) => { finish = resolve; }) });
    await t.recovery.awaitUsable(1000);
    void t.recovery.recover('manual');
    const waiting = t.recovery.awaitUsable(1000);
    await settle();
    finish();
    await expect(waiting).resolves.toBeUndefined();

    void t.recovery.recover('manual');
    const timedOut = t.recovery.awaitUsable(1000);
    t.timers.at(-1)!.run();
    await expect(timedOut).rejects.toBeInstanceOf(MetaSessionsUnavailableError);
    const controller = new AbortController();
    const aborted = t.recovery.awaitUsable(1000, controller.signal);
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ kind: 'aborted' });
    finish();
    await settle();
  });

  it('re-verifies when the user changes the credential setting during recovery', async () => {
    let version = 0;
    let pinned: 'auto' | MetaCredentialSource = 'auto';
    let release!: () => void;
    const probes: MetaCredentialSource[] = [];
    const t = setup({ probe: async (source) => {
      probes.push(source);
      if (probes.length === 1) await new Promise<void>((resolve) => { release = resolve; });
    } });
    t.deps.sources.version = () => version;
    t.deps.sources.pinned = () => pinned;
    const done = t.recovery.recover('manual');
    await settle();
    pinned = 'provider-default';
    version += 1;
    release();
    const result = await done;
    expect(probes).toEqual(['ide-token', 'provider-default']);
    expect(result).toMatchObject({ state: 'healthy', activeSource: 'provider-default', rememberedSource: null });
  });

  it('treats a cancelled request as a cancellation at the gate, before or during the wait', async () => {
    const before = new AbortController();
    before.abort();
    const t = setup({ probe: () => new Promise(() => {}) });
    await expect(t.recovery.awaitUsable(1000, before.signal)).rejects.toMatchObject({ kind: 'aborted', termination: 'not-started' });
    void t.recovery.recover('manual');
    await settle();
    const during = new AbortController();
    const waiting = t.recovery.awaitUsable(1000, during.signal);
    during.abort();
    await expect(waiting).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('caps the incident history and stops after dispose', async () => {
    const t = setup({ pinned: 'ide-token', probe: async () => { throw new Error('exited'); } });
    for (let i = 0; i < 22; i += 1) {
      await t.recovery.recover('manual');
      t.recovery.observeSuccess({ generation: t.generation, purpose: 'x' });
    }
    expect(t.recovery.health().incidents).toHaveLength(20);
    const waiting = setup({ pinned: 'ide-token', probe: async () => { throw new Error('401'); } });
    await waiting.recovery.recover('manual');
    waiting.recovery.dispose();
    expect(waiting.timers.at(-1)!.cancelled).toBe(true);
    waiting.timers.at(-1)!.run();
    expect((await waiting.recovery.recover('manual')).state).toBe('needs-action');
    waiting.recovery.dispose();
  });

  it('describes incidents without a known failure, and non-Error refresh problems', async () => {
    const t = setup({ refresh: async () => { throw 'locked keychain'; } });
    const result = await t.recovery.recover('auto');
    expect(result.incidents[0]).toMatchObject({ summary: 'Metasessions stopped working.', kind: 'unknown' });
    expect(t.deps.log.warn).toHaveBeenCalledWith('Credential refresh during recovery failed', { error: 'locked keychain' });
    let d!: ReturnType<typeof setup>;
    d = setup({ refresh: async () => { d.recovery.dispose(); } });
    expect(await d.recovery.recover('manual')).toMatchObject({ state: 'degraded', message: 'Metasessions are failing.' });
  });
  it('stops trying further sources once disposed mid-recovery', async () => {
    let t!: ReturnType<typeof setup>;
    t = setup({ probe: async () => { t.recovery.dispose(); throw new Error('401'); } });
    const result = await t.recovery.recover('manual');
    expect(result.incident?.attempts).toHaveLength(1);
  });
});
