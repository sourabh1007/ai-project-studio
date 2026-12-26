import { describe, it, expect, vi } from 'vitest';
import { AcpRequestError } from './acp/acp-client.js';
import type { MetaRequest, MetaRunResult, MetaRunner } from './meta-runner.js';
import { MetaAbortError } from './meta-runner.js';
import { MetaSessionPool, type MetaSessionPoolStats, type PooledClient } from './acp/acp-pool.js';
import { createAcpMetaRunner } from './acp/acp-meta-runner.js';
import { ProcessAdmissionError } from '../kernel/process-admission.js';
import {
  createLaneRoutedMetaRunner,
  createPooledMetaRunner,
  metaLaneOf,
  metaPoolsStatus,
  type WarmPool,
} from './pooled-meta-runner.js';

function stats(overrides: Partial<MetaSessionPoolStats> = {}): MetaSessionPoolStats {
  return {
    size: 1,
    live: 1,
    idle: 1,
    busy: 0,
    ready: true,
    served: 0,
    sessions: [],
    ...overrides,
  };
}

type Counts = ReturnType<WarmPool['counts']>;
function counts(overrides: Partial<Counts> = {}): Counts {
  return { size: 1, live: 1, idle: 1, retiring: 0, waitingForCapacity: false, lane: 'agent', ...overrides };
}

function pool(
  options: {
    live?: number;
    result?: MetaRunResult;
    error?: unknown;
  } = {},
): WarmPool & { calls: MetaRequest[] } {
  const calls: MetaRequest[] = [];
  const live = options.live ?? 1;
  return {
    calls,
    stats: () => stats({ live, idle: Math.max(0, live), ready: live > 0 }),
    counts: () => counts({ live, idle: Math.max(0, live) }),
    runDetailed: async (request) => {
      calls.push(request);
      if (options.error !== undefined) {
        throw options.error;
      }
      return options.result ?? { text: 'warm', sessionId: 'warm' };
    },
  };
}

function coldRunner(text = 'cold'): MetaRunner & { calls: MetaRequest[] } {
  const calls: MetaRequest[] = [];
  const runDetailed = vi.fn(async (request: MetaRequest) => {
    calls.push(request);
    return { text, sessionId: 'cold' };
  });
  return {
    calls,
    runDetailed,
    run: async (request) => (await runDetailed(request)).text,
  };
}

const req = (extra: Partial<MetaRequest> = {}): MetaRequest => ({
  featureId: 'f1',
  prompt: 'hi',
  ...extra,
});

/** Records begin/end so a test can assert demand is always balanced. */
function demandRecorder() {
  const events: string[] = [];
  return {
    events,
    begin: () => events.push('begin'),
    end: () => events.push('end'),
    suggestion: () => 1,
  };
}

describe('createPooledMetaRunner', () => {
  it.each([true, false])('rejects conflicting cold overrides on warm-only reviews (%s)', async (bypass) => {
    const cold = coldRunner();
    const runner = createPooledMetaRunner({ pool: pool(), fallback: cold, defaultTimeoutMs: 100, bypass: () => bypass });
    await expect(runner.runDetailed(req({ requireWarm: true, forceCold: !bypass }))).rejects.toThrow('warm-only');
    expect(cold.calls).toHaveLength(0);
  });
  it('waits for required warm capacity even from zero and never falls back on startup failures', async () => {
    const warm = pool({ live: 0 });
    const cold = coldRunner();
    const runner = createPooledMetaRunner({ pool: warm, fallback: cold, defaultTimeoutMs: 100 });
    expect((await runner.runDetailed(req({ requireWarm: true }))).text).toBe('warm');
    const failed = createPooledMetaRunner({ pool: pool({ error: new AcpRequestError('boot failed',
      { method: 'session/new', allowFallbackToCold: true }) }), fallback: cold, defaultTimeoutMs: 100 });
    await expect(failed.runDetailed(req({ requireWarm: true }))).rejects.toThrow('boot failed');
    const unsupported = createPooledMetaRunner({ pool: warm, fallback: cold, defaultTimeoutMs: 100, supportsWarm: () => false });
    await expect(unsupported.runDetailed(req({ requireWarm: true }))).rejects.toThrow('cannot honor');
    expect(cold.calls).toHaveLength(0);
  });
  it('bypasses the warm pool and uses the cold path when bypass() is true', async () => {
    const warm = pool();
    const cold = coldRunner();
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
      bypass: () => true,
    });
    const result = await runner.runDetailed(req());
    expect(result.text).toBe('cold');
    expect(cold.calls).toHaveLength(1);
    expect(warm.calls).toHaveLength(0);
  });

  it('stamps a single deadline before bypassing to the cold path', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const cold = coldRunner();
      const runner = createPooledMetaRunner({
        pool: pool(),
        defaultTimeoutMs: 100,
        fallback: cold,
        bypass: () => true,
      });
      await runner.runDetailed(req({ timeoutMs: 25 }));
      expect(cold.calls[0]?.deadlineAt).toBe(Date.now() + 25);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stamps a single default deadline even when the request omits timeoutMs', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const cold = coldRunner();
      const runner = createPooledMetaRunner({
        pool: pool(),
        defaultTimeoutMs: 75,
        fallback: cold,
        bypass: () => true,
      });
      await runner.runDetailed(req());
      expect(cold.calls[0]?.timeoutMs).toBe(75);
      expect(cold.calls[0]?.deadlineAt).toBe(Date.now() + 75);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors forceCold so a retry cannot land on the same warm session', async () => {
    // A warm turn that fails after dispatch is surfaced rather than re-routed,
    // so one unhealthy session failed every parallel caller identically. A
    // retrying caller escapes it by forcing the cold path.
    const warm = pool();
    const cold = coldRunner();
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
    });
    const result = await runner.runDetailed(req({ forceCold: true }));
    expect(result.text).toBe('cold');
    expect(warm.calls).toHaveLength(0);
  });

  it('uses the warm pool when bypass() is false', async () => {
    const warm = pool();
    const cold = coldRunner();
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
      bypass: () => false,
    });
    const result = await runner.runDetailed(req());
    expect(result.text).toBe('warm');
    expect(cold.calls).toHaveLength(0);
  });

  it('serves every purpose from the one shared pool', async () => {
    const warm = pool();
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: coldRunner(),
    });
    expect(await runner.run(req({ purpose: 'review' }))).toBe('warm');
    expect(await runner.run(req({ purpose: 'self-recovery' }))).toBe('warm');
    expect(await runner.run(req())).toBe('warm');
    expect(warm.calls).toHaveLength(3);
  });

  it('waits for a pool that is bringing sessions up instead of running the work cold out of sight', async () => {
    const warm = pool({ live: 0 });
    const cold = coldRunner('cold-text');
    const runner = createPooledMetaRunner({ pool: warm, defaultTimeoutMs: 100, fallback: cold });
    expect(await runner.run(req())).toBe('warm');
    expect(warm.calls).toHaveLength(1);
    expect(cold.calls).toHaveLength(0);
  });

  it('uses the cold runner when the pool has nothing it can start', async () => {
    const limited = { ...pool({ live: 0 }), counts: () => counts({ live: 0, idle: 0,
      capacityLimit: { kind: 'memory' as const, reason: 'Low memory.', actions: [], since: 0 } }) };
    const failing = { ...pool({ live: 0 }), counts: () => counts({ live: 0, idle: 0,
      bootFailure: { sessionId: 's1', message: 'boot failed', at: 0, consecutive: 2, retryInMs: 1000 } }) };
    const empty = { ...pool({ live: 0 }), counts: () => counts({ size: 0, live: 0, idle: 0 }) };
    // No process slot can be had for a new worker, and the only worker is retiring.
    const slotless = { ...pool({ live: 0 }), counts: () => counts({ live: 1, idle: 0, retiring: 1, waitingForCapacity: true }) };
    const reasons: string[] = [];
    for (const warm of [limited, failing, empty, slotless]) {
      const cold = coldRunner('cold-text');
      const runner = createPooledMetaRunner({ pool: warm, defaultTimeoutMs: 100, fallback: cold,
        onColdRoute: (reason) => reasons.push(reason) });
      expect(await runner.run(req())).toBe('cold-text');
      expect(cold.calls).toHaveLength(1);
      expect(warm.calls).toHaveLength(0);
    }
    expect(reasons).toEqual(['capacity-limit', 'boot-failure', 'no-target', 'waiting-for-capacity']);
  });

  it('waits for a warm session instead of cold-spawning when the pool is live but saturated', async () => {
    // Every warm session is busy (idle 0) but the pool is live, so the turn
    // must lease from the pool — which queues and waits for one to free — never
    // cold-spawn a new CLI.
    const warm = pool({ live: 3 });
    warm.counts = () => counts({ live: 3, idle: 0 });
    const cold = coldRunner('cold-text');
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
    });
    const out = await runner.run(req());
    expect(out).toBe('warm');
    expect(warm.calls).toHaveLength(1);
    expect(cold.calls).toHaveLength(0);
  });

  it('does not start warm or cold execution when the request is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const warm = pool();
    const cold = coldRunner('cold-text');
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
    });
    await expect(
      runner.run({
        featureId: 'f1',
        prompt: 'hi',
        signal: controller.signal,
      }),
    ).rejects.toThrow('Meta request cancelled before it started');
    expect(warm.calls).toHaveLength(0);
    expect(cold.calls).toHaveLength(0);
  });

  it('routes incompatible warm requests to cold before execution', async () => {
    const warm = pool();
    const cold = coldRunner('cold-text');
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
      supportsWarm: (request) => !request.noTools && (request.attachments?.length ?? 0) === 0,
    });
    const out = await runner.run({
      featureId: 'f1',
      prompt: 'hi',
      noTools: true,
      attachments: ['C:\\repo\\prompt.md'],
    });
    expect(out).toBe('cold-text');
    expect(warm.calls).toHaveLength(0);
    expect(cold.calls).toHaveLength(1);
  });

  it('falls back to cold only for an explicit definite pre-dispatch ACP error', async () => {
    const boom = new AcpRequestError('session/new failed', {
      method: 'session/new',
      allowFallbackToCold: true,
    });
    const cold = coldRunner('cold-text');
    const onFallback = vi.fn();
    const runner = createPooledMetaRunner({
      pool: pool({ error: boom }),
      defaultTimeoutMs: 100,
      fallback: cold,
      onFallback,
    });
    const out = await runner.run(req());
    expect(out).toBe('cold-text');
    expect(onFallback).toHaveBeenCalledWith(boom);
    expect(cold.calls).toHaveLength(1);
  });

  it('preserves the original absolute deadline when warm pre-dispatch fallback occurs', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const boom = new AcpRequestError('session/new failed', {
        method: 'session/new',
        allowFallbackToCold: true,
      });
      const warm = pool({ error: boom });
      const cold = coldRunner('cold-text');
      const runner = createPooledMetaRunner({
        pool: warm,
        defaultTimeoutMs: 100,
        fallback: cold,
      });
      const deadlineAt = Date.now() + 50;
      await runner.run(req({ deadlineAt, timeoutMs: 100 }));
      expect(warm.calls[0]?.deadlineAt).toBe(deadlineAt);
      expect(cold.calls[0]?.deadlineAt).toBe(deadlineAt);
      expect(cold.calls[0]?.timeoutMs).toBe(100);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fall back to cold when the warm failure reports an ambiguous dispatched turn', async () => {
    const boom = new AcpRequestError('prompt timed out', {
      method: 'session/prompt',
      allowFallbackToCold: false,
    });
    const cold = coldRunner('cold-text');
    const onFallback = vi.fn();
    const runner = createPooledMetaRunner({
      pool: pool({ error: boom }),
      defaultTimeoutMs: 100,
      fallback: cold,
      onFallback,
    });
    await expect(runner.run(req())).rejects.toThrow('prompt timed out');
    expect(onFallback).not.toHaveBeenCalled();
    expect(cold.calls).toHaveLength(0);
  });

  it('does not fall back to cold on an unknown Error from warm execution', async () => {
    const cold = coldRunner('cold-text');
    const runner = createPooledMetaRunner({
      pool: pool({ error: new Error('unknown warm failure') }),
      defaultTimeoutMs: 100,
      fallback: cold,
    });
    await expect(runner.run(req())).rejects.toThrow('unknown warm failure');
    expect(cold.calls).toHaveLength(0);
  });

  it('does not fall back to cold on a non-Error warm failure value', async () => {
    const warm = pool();
    warm.runDetailed = async () => {
      throw 'string failure';
    };
    const cold = coldRunner('cold-text');
    const runner = createPooledMetaRunner({
      pool: warm,
      defaultTimeoutMs: 100,
      fallback: cold,
    });
    await expect(runner.run(req())).rejects.toBe('string failure');
    expect(cold.calls).toHaveLength(0);
  });

  it('records demand telemetry around a warm turn', async () => {
    const demand = demandRecorder();
    const runner = createPooledMetaRunner({
      pool: pool(),
      defaultTimeoutMs: 100,
      fallback: coldRunner(),
      demand,
    });
    await runner.runDetailed(req({ purpose: 'review' }));
    expect(demand.events).toEqual(['begin', 'end']);
  });

  it('records demand for a turn that spills to cold while the pool warms', async () => {
    const demand = demandRecorder();
    const runner = createPooledMetaRunner({
      pool: pool({ live: 0 }),
      defaultTimeoutMs: 100,
      fallback: coldRunner('cold-text'),
      demand,
    });
    await runner.run(req());
    expect(demand.events).toEqual(['begin', 'end']);
  });

  it('ends demand even when a warm turn throws and spills to cold', async () => {
    const demand = demandRecorder();
    const runner = createPooledMetaRunner({
      pool: pool({
        error: new AcpRequestError('session/new failed', {
          method: 'session/new',
          allowFallbackToCold: true,
        }),
      }),
      defaultTimeoutMs: 100,
      fallback: coldRunner('cold-text'),
      demand,
    });
    await runner.run(req());
    expect(demand.events).toEqual(['begin', 'end']);
  });

  it('ends demand even when an ambiguous warm failure is rethrown', async () => {
    const demand = demandRecorder();
    const runner = createPooledMetaRunner({
      pool: pool({
        error: new AcpRequestError('timed out', {
          method: 'session/prompt',
          allowFallbackToCold: false,
        }),
      }),
      defaultTimeoutMs: 100,
      fallback: coldRunner('cold-text'),
      demand,
    });
    await expect(runner.run(req())).rejects.toThrow('timed out');
    expect(demand.events).toEqual(['begin', 'end']);
  });
});

describe('warm wait and execution budgets', () => {
  const notStarted = (timeoutMs?: number) => new MetaAbortError({ kind: 'timed_out', timeoutMs, termination: 'not-started' });

  it('bounds the warm wait of ordinary work when no session is idle, then runs cold (logged once per minute)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const warm = pool();
      warm.counts = () => counts({ idle: 0 });
      warm.runDetailed = async (request) => {
        warm.calls.push(request);
        vi.setSystemTime(request.queueDeadlineAt!);
        throw notStarted(request.timeoutMs);
      };
      const cold = coldRunner('cold-text');
      const onColdRoute = vi.fn();
      const runner = createPooledMetaRunner({ pool: warm, fallback: cold, defaultTimeoutMs: 1_000,
        maxWarmWaitMs: 30_000, maxQueueWaitMs: 600_000, onColdRoute });
      expect(await runner.run(req())).toBe('cold-text');
      expect(warm.calls[0]).toMatchObject({ queueDeadlineAt: 30_000, deadlineAt: 31_000, timeoutMs: 1_000 });
      // The cold run gets its full execution budget from when it starts.
      expect(cold.calls[0]).toMatchObject({ deadlineAt: 31_000, timeoutMs: 1_000 });
      expect(onColdRoute).toHaveBeenCalledWith('warm-wait-expired', expect.objectContaining({ waitedMs: 30_000 }));
      await runner.run(req());
      expect(onColdRoute).toHaveBeenCalledTimes(1);
      vi.setSystemTime(200_000);
      await runner.run(req());
      expect(onColdRoute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives warm-only reviews the longer queue budget plus a full execution budget and never runs them cold', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const warm = pool();
      // Even a capacity-limited pool keeps warm-only reviews on warm workers.
      warm.counts = () => counts({ live: 0, idle: 0,
        capacityLimit: { kind: 'memory' as const, reason: 'Low memory.', actions: [], since: 0 } });
      warm.runDetailed = async (request) => { warm.calls.push(request); throw notStarted(request.timeoutMs); };
      const cold = coldRunner();
      const runner = createPooledMetaRunner({ pool: warm, fallback: cold, defaultTimeoutMs: 1_000,
        maxWarmWaitMs: 30_000, maxQueueWaitMs: 600_000 });
      await expect(runner.run(req({ requireWarm: true }))).rejects.toThrow('before it started');
      expect(warm.calls[0]).toMatchObject({ queueDeadlineAt: 600_000, deadlineAt: 601_000 });
      expect(cold.calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the caller deadline as the ceiling and never falls back once it or the caller stopped the wait', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const warm = pool();
      warm.counts = () => counts({ idle: 0 });
      const controller = new AbortController();
      warm.runDetailed = async (request) => {
        warm.calls.push(request);
        if (request.signal) controller.abort(); else vi.setSystemTime(request.deadlineAt!);
        throw notStarted(request.timeoutMs);
      };
      const cold = coldRunner();
      const runner = createPooledMetaRunner({ pool: warm, fallback: cold, defaultTimeoutMs: 1_000,
        maxWarmWaitMs: 30_000, maxQueueWaitMs: 600_000 });
      await expect(runner.run(req({ deadlineAt: 5_000 }))).rejects.toThrow('before it started');
      expect(warm.calls[0]).toMatchObject({ queueDeadlineAt: 5_000, deadlineAt: 5_000 });
      await expect(runner.run(req({ signal: controller.signal }))).rejects.toThrow('before it started');
      expect(cold.calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits up to the queue budget when a session is idle or the warm-wait bound is off', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const idle = pool();
      await createPooledMetaRunner({ pool: idle, fallback: coldRunner(), defaultTimeoutMs: 1_000,
        maxWarmWaitMs: 30_000, maxQueueWaitMs: 600_000 }).run(req());
      expect(idle.calls[0]).toMatchObject({ queueDeadlineAt: 600_000, deadlineAt: 601_000 });
      const busy = pool();
      busy.counts = () => counts({ idle: 0 });
      await createPooledMetaRunner({ pool: busy, fallback: coldRunner(), defaultTimeoutMs: 1_000, maxWarmWaitMs: 0 }).run(req());
      expect(busy.calls[0]).toMatchObject({ queueDeadlineAt: 1_000, deadlineAt: 2_000 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs ordinary work cold when the warm wait queue is full, but not warm-only reviews or other refusals', async () => {
    const warm = pool({ error: new ProcessAdmissionError('queue-full') });
    const cold = coldRunner('cold-text');
    const onColdRoute = vi.fn();
    const runner = createPooledMetaRunner({ pool: warm, fallback: cold, defaultTimeoutMs: 100, onColdRoute });
    expect(await runner.run(req())).toBe('cold-text');
    expect(onColdRoute).toHaveBeenCalledWith('queue-full', expect.any(Object));
    await expect(runner.run(req({ requireWarm: true }))).rejects.toThrow('wait queue is full');
    const closed = createPooledMetaRunner({ pool: pool({ error: new ProcessAdmissionError('closed') }), fallback: cold, defaultTimeoutMs: 100 });
    await expect(closed.run(req())).rejects.toThrow('shutting down');
    expect(cold.calls).toHaveLength(1);
  });

  it('simulation: ordinary work behind a saturated pool runs cold after the warm-wait budget, not the 5-minute timeout', async () => {
    vi.useFakeTimers();
    try {
      let finishLong!: () => void;
      const client: PooledClient = {
        alive: true, reusable: true,
        initialize: async () => {}, onExit: () => {}, dispose: () => {},
        runTurn: () => new Promise((resolve) => {
          finishLong = () => resolve({ text: 'long', sessionId: 'native', stopReason: 'end_turn', usage: null });
        }),
      };
      const acpPool = new MetaSessionPool({ size: 1, createClient: () => client });
      await acpPool.start();
      const warmRunner = createAcpMetaRunner({ pool: acpPool, newSessionId: () => 'acp', providerId: 'copilot', defaultModel: () => 'auto' });
      const cold = coldRunner('cold-text');
      const runner = createPooledMetaRunner({
        pool: { stats: () => acpPool.stats(), counts: () => acpPool.counts(), runDetailed: warmRunner.runDetailed },
        fallback: cold, defaultTimeoutMs: 300_000, maxWarmWaitMs: 30_000, maxQueueWaitMs: 600_000,
      });
      const long = runner.runDetailed(req({ prompt: 'long' }));
      await vi.advanceTimersByTimeAsync(0);
      const startedAt = Date.now();
      const second = runner.runDetailed(req({ prompt: 'second' }));
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(second).resolves.toMatchObject({ text: 'cold-text' });
      expect(Date.now() - startedAt).toBe(30_000);
      expect(acpPool.counts().waiting).toBe(0);
      finishLong();
      await expect(long).resolves.toMatchObject({ text: 'long' });
      acpPool.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('lane routing', () => {
  it('sends agent and warm-only work to the agent pool and everything else to the IDE reserve', async () => {
    expect(metaLaneOf({})).toBe('ide');
    expect(metaLaneOf({ correlation: { runId: 'r' } })).toBe('ide');
    expect(metaLaneOf({ correlation: { runId: 'r', agentId: 'bug-bash' } })).toBe('agent');
    expect(metaLaneOf({ requireWarm: true })).toBe('agent');
    const ide = coldRunner('ide');
    const agent = coldRunner('agent');
    const router = createLaneRoutedMetaRunner({ ide, agent });
    expect(await router.run(req())).toBe('ide');
    expect((await router.runDetailed(req({ requireWarm: true }))).text).toBe('agent');
    expect(ide.calls).toHaveLength(1);
    expect(agent.calls).toHaveLength(1);
    let reserve = false;
    const shared = createLaneRoutedMetaRunner({ ide, agent }, () => reserve);
    expect(await shared.run(req())).toBe('agent');
    reserve = true;
    expect(await shared.run(req())).toBe('ide');
  });

  it('reports the IDE reserve next to the agent pool', () => {
    const status = metaPoolsStatus(true, { stats: () => stats({ size: 5 }) }, undefined, undefined,
      { stats: () => stats({ size: 2, lane: 'ide' }) });
    expect(status.reserved).toMatchObject({ size: 2, lane: 'ide' });
    expect(status.pool?.size).toBe(5);
  });
});

describe('metaPoolsStatus', () => {
  it('projects the shared pool into a status entry', () => {
    expect(
      metaPoolsStatus(true, {
        stats: () => stats({ idle: 4, live: 5, size: 5, served: 7 }),
      }),
    ).toEqual({
      enabled: true,
      pool: {
        suggestedSize: 5,
        size: 5,
        live: 5,
        idle: 4,
        busy: 0,
        ready: true,
        served: 7,
        sessions: [],
      },
    });
  });

  it('uses the demand telemetry to suggest a warm size when provided', () => {
    const status = metaPoolsStatus(
      true,
      { stats: () => stats({ size: 5 }) },
      { suggestion: () => 8 },
    );
    expect(status.pool?.suggestedSize).toBe(8);
  });

  it('includes the model powering warm sessions when provided', () => {
    const status = metaPoolsStatus(
      true,
      { stats: () => stats({ size: 5 }) },
      undefined,
      'claude-opus-4.8',
    );
    expect(status.model).toBe('claude-opus-4.8');
  });

  it('omits the model key when it is unknown', () => {
    const status = metaPoolsStatus(true, { stats: () => stats({ size: 5 }) });
    expect('model' in status).toBe(false);
  });

  it('reports no pool when warm pools are disabled', () => {
    expect(metaPoolsStatus(false)).toEqual({ enabled: false });
  });

  it('still reports the model when disabled and no pool exists', () => {
    expect(metaPoolsStatus(false, undefined, undefined, 'auto')).toEqual({
      enabled: false,
      model: 'auto',
    });
  });
});
