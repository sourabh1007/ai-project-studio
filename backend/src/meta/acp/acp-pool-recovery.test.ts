import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaSessionPool, type MetaTurnFailureInfo, type PooledClient } from './acp-pool.js';
import type { AcpTurnRequest, AcpTurnResult } from './acp-client.js';
import { MetaAbortError } from '../meta-runner.js';

class Fake implements PooledClient {
  alive = true;
  reusable = true;
  private readonly exits: (() => void)[] = [];
  constructor(private readonly run: (request: AcpTurnRequest) => Promise<AcpTurnResult>) {}
  initialize(): Promise<void> { return Promise.resolve(); }
  runTurn(request: AcpTurnRequest): Promise<AcpTurnResult> { return this.run(request); }
  onExit(handler: () => void): void { this.exits.push(handler); }
  dispose(): void { this.reusable = false; this.alive = false; for (const exit of this.exits) exit(); }
}

const ok: AcpTurnResult = { text: 'ok', sessionId: 's', stopReason: 'end_turn', usage: null };
const flush = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => vi.useRealTimers());

describe('pool recovery controls', () => {
  it('holds ordinary work while letting a bypass probe through, then drains queued work in order', async () => {
    const pool = new MetaSessionPool({ size: 1, createClient: () => new Fake(async () => ok) });
    await pool.start();
    pool.hold();
    pool.releaseHold();
    pool.hold();
    expect(pool.stats().held).toBe(true);
    const order: string[] = [];
    const queued = pool.run({ prompt: 'work' }).then(() => order.push('work'));
    await flush();
    expect(order).toEqual([]);
    await pool.run({ prompt: 'probe' }, { purpose: 'health-probe' }, { bypassHold: true });
    order.push('probe');
    await flush();
    expect(order).toEqual(['probe']);
    pool.releaseHold();
    await queued;
    expect(order).toEqual(['probe', 'work']);
    pool.releaseHold();
    pool.close();
  });

  it('serves a bypass probe that was queued behind busy work first, even while held', async () => {
    let finish!: () => void;
    const pool = new MetaSessionPool({ size: 1, createClient: () => new Fake((request) =>
      request.prompt === 'busy' ? new Promise((resolve) => { finish = () => resolve(ok); }) : Promise.resolve(ok)) });
    await pool.start();
    const busy = pool.run({ prompt: 'busy' });
    await flush();
    pool.hold();
    const order: string[] = [];
    const queued = pool.run({ prompt: 'work' }).then(() => order.push('work'));
    const probe = pool.run({ prompt: 'probe' }, undefined, { bypassHold: true }).then(() => order.push('probe'));
    finish();
    await busy;
    await probe;
    expect(order).toEqual(['probe']);
    pool.releaseHold();
    await queued;
    pool.close();
  });

  it('backs off replacing sessions that keep failing, and resets once a turn succeeds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let now = 1000;
    let failing = true;
    const created: Fake[] = [];
    const failures: MetaTurnFailureInfo[] = [];
    const pool = new MetaSessionPool({
      size: 1, now: () => now, turnFailureHoldMs: 1000, maxTurnFailureHoldMs: 1500,
      onTurnFailure: (_message, info) => { failures.push(info); },
      createClient: () => {
        const client = new Fake(async () => { if (failing) throw new Error('401 unauthorized'); return ok; });
        created.push(client);
        return client;
      },
    });
    await pool.start();
    await expect(pool.run({ prompt: 'a' })).rejects.toThrow('401');
    await flush();
    expect(created).toHaveLength(2);
    await expect(pool.run({ prompt: 'b' })).rejects.toThrow('401');
    await flush();
    expect(created).toHaveLength(2);
    expect(pool.stats().replaceHoldUntil).toBe(2000);
    now = 2000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(created).toHaveLength(3);
    await expect(pool.run({ prompt: 'c' })).rejects.toThrow('401');
    await flush();
    expect(pool.stats().replaceHoldUntil).toBe(3500);
    now = 3500;
    await vi.advanceTimersByTimeAsync(1500);
    expect(created).toHaveLength(4);
    failing = false;
    await pool.run({ prompt: 'd' });
    expect(pool.stats().replaceHoldUntil).toBeUndefined();
    expect(failures.map((info) => [info.sessionId, info.aborted, info.method])).toEqual([
      ['s1', false, ''], ['s2', false, ''], ['s3', false, ''],
    ]);
    pool.close();
  });

  it('restart clears backoff, bumps the generation and reports it with later results', async () => {
    let now = 0;
    const successes: unknown[] = [];
    const failures: MetaTurnFailureInfo[] = [];
    let fail = true;
    const pool = new MetaSessionPool({
      size: 1, now: () => now, turnFailureHoldMs: 10_000,
      onTurnSuccess: (info) => { successes.push(info); throw new Error('reporting broke'); },
      onTurnFailure: (_message, info) => { failures.push(info); },
      createClient: () => new Fake(async () => { if (fail) throw new Error('boom'); return ok; }),
    });
    await pool.start();
    await expect(pool.run({ prompt: 'a' })).rejects.toThrow();
    await flush();
    await expect(pool.run({ prompt: 'b' })).rejects.toThrow();
    expect(pool.stats().replaceHoldUntil).toBe(10_000);
    pool.restart('credentials changed');
    await flush();
    expect(pool.stats()).toMatchObject({ generation: 1, lastRetirement: { sessionId: '*', reason: 'credentials changed' } });
    expect(pool.stats().replaceHoldUntil).toBeUndefined();
    fail = false;
    now = 5;
    await pool.run({ prompt: 'c' }, { purpose: 'review-board' });
    expect(failures.map((info) => info.generation)).toEqual([0, 0]);
    expect(successes).toEqual([{ sessionId: 's3', generation: 1, purpose: 'review-board' }]);
    pool.close();
    pool.restart('ignored after close');
    pool.recycle('ignored after close');
  });

  it('recycles one session now when idle, after its turn when busy, and reports unknown ids', async () => {
    let finish!: () => void;
    const created: Fake[] = [];
    const pool = new MetaSessionPool({ size: 2, createClient: () => {
      const client = new Fake((request) => request.prompt === 'long'
        ? new Promise((resolve) => { finish = () => resolve(ok); }) : Promise.resolve(ok));
      created.push(client);
      return client;
    } });
    await pool.start();
    expect(pool.recycleSession('s9')).toBe(false);
    const busy = pool.run({ prompt: 'long' });
    await flush();
    const busyId = pool.stats().sessions.find((session) => session.state === 'busy')!.id;
    const idleId = busyId === 's1' ? 's2' : 's1';
    expect(pool.recycleSession(idleId)).toBe(true);
    await flush();
    expect(pool.stats().lastRetirement).toMatchObject({ sessionId: idleId, reason: 'Recycled by the user.' });
    expect(created).toHaveLength(3);
    expect(pool.recycleSession(busyId, 'Stale credentials')).toBe(true);
    expect(pool.stats().sessions.find((session) => session.id === busyId)).toMatchObject({ retiring: true, state: 'busy' });
    finish();
    await busy;
    await flush();
    expect(created).toHaveLength(4);
    expect(pool.stats().sessions.some((session) => session.id === busyId)).toBe(false);
    pool.close();
  });

  it('stops a running turn as a cancellation, not a CLI failure, and stops idle sessions directly', async () => {
    const failures: MetaTurnFailureInfo[] = [];
    const created: Fake[] = [];
    const pool = new MetaSessionPool({
      size: 1, onTurnFailure: (_message, info) => { failures.push(info); },
      createClient: () => {
        const client = new Fake((request) => new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }));
        created.push(client);
        return client;
      },
    });
    await pool.start();
    expect(pool.stopSession('s9')).toBe(false);
    const running = pool.run({ prompt: 'stuck' });
    await flush();
    expect(pool.stopSession('s1', 'Stuck turn')).toBe(true);
    await expect(running).rejects.toBeInstanceOf(MetaAbortError);
    await flush();
    expect(failures).toEqual([expect.objectContaining({ sessionId: 's1', aborted: true })]);
    expect(created).toHaveLength(2);
    expect(pool.stopSession('s2')).toBe(true);
    await flush();
    expect(pool.stats().lastRetirement).toMatchObject({ sessionId: 's2', reason: 'Stopped by the user.' });
    expect(created).toHaveLength(3);
    pool.close();
  });

  it('uses a 5 s default hold and drains abortable queued work on release', async () => {
    const pool = new MetaSessionPool({ size: 1, now: () => 100, createClient: () => new Fake(async () => { throw new Error('boom'); }) });
    await pool.start();
    await expect(pool.run({ prompt: 'a' })).rejects.toThrow();
    await flush();
    await expect(pool.run({ prompt: 'b' })).rejects.toThrow();
    expect(pool.stats().replaceHoldUntil).toBe(5100);
    pool.close();

    const healthy = new MetaSessionPool({ size: 1, createClient: () => new Fake(async () => ok) });
    await healthy.start();
    healthy.hold();
    const controller = new AbortController();
    const queued = healthy.run({ prompt: 'q', signal: controller.signal });
    await flush();
    healthy.releaseHold();
    await expect(queued).resolves.toMatchObject(ok);
    healthy.close();
  });
  it('records the generation of a failed boot', async () => {
    let attempts = 0;
    const pool = new MetaSessionPool({ size: 1, replenishDelayMs: 60_000, createClient: () => {
      attempts += 1;
      const client = new Fake(async () => ok);
      client.initialize = () => Promise.reject(new Error('no auth'));
      return client;
    } });
    await expect(pool.start()).rejects.toThrow('no auth');
    expect(pool.stats().bootFailure).toMatchObject({ generation: 0, message: 'no auth' });
    expect(attempts).toBe(1);
    pool.close();
  });

  it('refills sessions retired by failing turns as soon as another session works again', async () => {
    let created = 0;
    const pool = new MetaSessionPool({
      size: 2, turnFailureHoldMs: 60_000,
      createClient: () => {
        created += 1;
        return new Fake(async (request) => { if (request.prompt !== 'good') throw new Error('401'); return ok; });
      },
    });
    await pool.start();
    await expect(pool.run({ prompt: 'a' })).rejects.toThrow('401');
    await flush();
    await expect(pool.run({ prompt: 'b' })).rejects.toThrow('401');
    await flush();
    expect(pool.stats().replaceHoldUntil).toBeGreaterThan(0);
    const before = created;
    await pool.run({ prompt: 'good' });
    await flush();
    expect(created).toBe(before + 1);
    expect(pool.stats().replaceHoldUntil).toBeUndefined();
    pool.close();
  });

  it('replaces a session stopped before its turn reached the CLI', async () => {
    const pool = new MetaSessionPool({ size: 1, createClient: () => new Fake(async () => ok) });
    await pool.start();
    await expect(pool.run({ prompt: 'p', onStart: () => { pool.stopSession('s1'); } }))
      .rejects.toMatchObject({ kind: 'aborted', termination: 'not-started' });
    await flush();
    expect(pool.stats().sessions.map((session) => session.id)).toEqual(['s2']);
    pool.close();
  });

  it('does not count sessions cancelled while warming as boot failures', async () => {
    let mode: 'reject' | 'resolve' | 'ready' = 'reject';
    const bootFailures: unknown[] = [];
    class Warming extends Fake {
      private readonly behaviour = mode;
      private finish: ((ready: boolean) => void) | null = null;
      override initialize(): Promise<void> {
        if (this.behaviour === 'ready') return Promise.resolve();
        return new Promise((resolve, reject) => {
          this.finish = (ready) => (ready ? resolve() : reject(new Error('ACP process exited')));
        });
      }
      override dispose(): void {
        super.dispose();
        this.finish?.(this.behaviour === 'resolve');
      }
    }
    const pool = new MetaSessionPool({
      size: 1, onBootFailure: (failure) => { bootFailures.push(failure); },
      createClient: () => new Warming(async () => ok),
    });
    const started = pool.start();
    await flush();
    mode = 'resolve';
    pool.restart('credentials changed');
    await started;
    await flush();
    mode = 'ready';
    expect(pool.recycleSession('s2')).toBe(true);
    await flush();
    await flush();
    expect(bootFailures).toEqual([]);
    expect(pool.stats().bootFailure).toBeUndefined();
    expect(pool.stats().sessions.map((session) => [session.id, session.state])).toEqual([['s3', 'idle']]);
    pool.close();
  });

  it('replaces a session that warmed up unusable without calling it a boot failure', async () => {
    let created = 0;
    const pool = new MetaSessionPool({ size: 1, createClient: () => {
      created += 1;
      const client = new Fake(async () => ok);
      if (created === 1) client.initialize = async () => { client.reusable = false; };
      return client;
    } });
    await pool.start();
    await flush();
    expect(created).toBe(2);
    expect(pool.stats().bootFailure).toBeUndefined();
    pool.close();
  });

  it('backs off after a real boot failure, by default and by the configured delay', async () => {
    const configured = new MetaSessionPool({ size: 1, replenishDelayMs: 250, createClient: () => {
      const client = new Fake(async () => ok);
      client.initialize = () => Promise.reject(new Error('cannot start'));
      return client;
    } });
    await expect(configured.start()).rejects.toThrow('cannot start');
    expect(configured.stats().bootFailure).toMatchObject({ retryInMs: 250 });
    configured.close();
    const pool = new MetaSessionPool({ size: 1, replenishDelayMs: 0, createClient: () => {
      const client = new Fake(async () => ok);
      client.initialize = () => Promise.reject(new Error('cannot start'));
      return client;
    } });
    await expect(pool.start()).rejects.toThrow('cannot start');
    expect(pool.stats().bootFailure).toMatchObject({ message: 'cannot start', retryInMs: 1000, consecutive: 1 });
    pool.close();
  });
});