import { describe, expect, it } from 'vitest';
import { MetaSessionPool, type PooledClient } from './acp/acp-pool.js';
import type { AcpTurnRequest, AcpTurnResult } from './acp/acp-client.js';
import { createMetaRecovery, HEALTH_PROBE_PURPOSE } from './meta-recovery.js';
import type { MetaCredentialSource } from '../github-auth/github-credential-env.js';

/**
 * End-to-end: the reported failure (every warm turn fails with Agency's 401 and
 * the pool replaced sessions in a loop) against the real pool and recovery.
 */
const AUTH_401 = 'ACP error -32603: 401 "unauthorized: token authentication failed\\n": 🤖 Agency 2026.12.8.1 | '
  + 'Failed to reclaim scratch directory "C:\\x": Access is denied. (os error 5)';

class Cli implements PooledClient {
  alive = true;
  reusable = true;
  private readonly exits: (() => void)[] = [];
  constructor(private readonly source: MetaCredentialSource, private readonly works: (source: MetaCredentialSource) => boolean) {}
  initialize(): Promise<void> { return Promise.resolve(); }
  async runTurn(_request: AcpTurnRequest): Promise<AcpTurnResult> {
    if (!this.works(this.source)) throw Object.assign(new Error(AUTH_401), { method: 'session/prompt' });
    return { text: 'OK', sessionId: 's', stopReason: 'end_turn', usage: null };
  }
  onExit(handler: () => void): void { this.exits.push(handler); }
  dispose(): void { this.alive = false; this.reusable = false; for (const exit of this.exits) exit(); }
}

const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function harness(works: (source: MetaCredentialSource) => boolean) {
  let active: MetaCredentialSource = 'ide-token';
  let remembered: MetaCredentialSource | null = null;
  let spawned = 0;
  let recovery!: ReturnType<typeof createMetaRecovery>;
  const pool = new MetaSessionPool({
    size: 3,
    turnFailureHoldMs: 60_000,
    createClient: () => { spawned += 1; return new Cli(active, works); },
    onTurnFailure: (message, info) => recovery.observeFailure(message, info),
    onTurnSuccess: (info) => recovery.observeSuccess(info),
  });
  recovery = createMetaRecovery({
    pool: {
      hold: () => pool.hold(), releaseHold: () => pool.releaseHold(), restart: (reason) => pool.restart(reason),
      recycle: (reason) => pool.recycle(reason), generation: () => pool.stats().generation ?? 0,
      probe: async (timeoutMs) => { await pool.run({ prompt: 'Reply OK', timeoutMs }, { purpose: HEALTH_PROBE_PURPOSE }, { bypassHold: true }); },
      bootFailure: () => undefined,
    },
    credentials: { refresh: async () => undefined },
    sources: {
      pinned: () => 'auto', remembered: () => remembered, remember: (source) => { remembered = source; },
      active: () => active, use: (source) => { active = source; }, version: () => 0,
    },
    canOpenCliLogin: () => true,
    config: () => ({ probeTimeoutMs: 5_000, retryNeedsActionMs: 600_000 }),
    now: () => Date.now(),
    schedule: () => () => undefined,
    log: { info: () => undefined, warn: () => undefined },
    newId: () => 'incident-1',
  });
  return { pool, recovery, spawned: () => spawned, remembered: () => remembered };
}

describe('metasession recovery end to end', () => {
  it('turns the reported 401 replace loop into one recovery that switches credentials and remembers them', async () => {
    const t = harness((source) => source === 'provider-default');
    await t.pool.start();
    // Real review work hits the 401 …
    await expect(t.pool.run({ prompt: 'review' }, { purpose: 'review-board' })).rejects.toThrow('401');
    await settle();
    // … and instead of churning, recovery verified the alternative and healed.
    expect(t.recovery.health()).toMatchObject({ state: 'healthy', activeSource: 'provider-default', rememberedSource: 'provider-default' });
    expect(t.recovery.health().incidents[0]).toMatchObject({
      summary: 'ACP error -32603: 401 "unauthorized: token authentication failed\\n"',
      attempts: [{ source: 'ide-token', ok: false, kind: 'auth' }, { source: 'provider-default', ok: true }],
    });
    // Work now succeeds on fresh sessions, and the pool is not held.
    await expect(t.pool.run({ prompt: 'review again' }, { purpose: 'review-board' })).resolves.toMatchObject({ text: 'OK' });
    expect(t.pool.stats().held).toBe(false);
    t.pool.close();
  });

  it('stops churning and asks the user when no credential works, failing strict work fast', async () => {
    const t = harness(() => false);
    await t.pool.start();
    await expect(t.pool.run({ prompt: 'review' }, { purpose: 'review-board' })).rejects.toThrow('401');
    await settle();
    expect(t.recovery.health()).toMatchObject({ state: 'needs-action', actions: ['sign-in-github', 'open-cli-login', 'retry'] });
    const spawnedAtRest = t.spawned();
    await settle();
    expect(t.spawned()).toBe(spawnedAtRest);
    await expect(t.recovery.awaitUsable(0)).rejects.toThrow('Metasessions need attention');
    t.pool.close();
  });
});
