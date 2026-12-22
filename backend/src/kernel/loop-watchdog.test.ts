import { describe, expect, it, vi } from 'vitest';
import { createLoopWatchdog, createTrailBuffer, readTrail, writeTrail, TRAIL_COUNTER_LIMIT, type LoopWatchdogDeps } from './loop-watchdog.js';
import { loopWatchdogConfigSchema, loopWatchdogDefaults } from './loop-watchdog-config.js';

function harness(overrides: Partial<LoopWatchdogDeps> = {}) {
  let now = 100_000;
  let beat = now;
  const reports: Array<{ level: string; message: string; data: Record<string, unknown> }> = [];
  const terminate = vi.fn();
  const watchdog = createLoopWatchdog({
    now: () => now,
    lastBeat: () => beat,
    reportAfterMs: 10_000,
    terminateAfterMs: 30_000,
    captureStack: async () => ['spin (file:///backend/dist/x.js:10:5)'],
    trail: () => ['start GET /features r1'],
    report: (record) => reports.push(record),
    terminate,
    ...overrides,
  });
  return {
    watchdog, reports, terminate,
    advance: (ms: number) => { now += ms; },
    pulse: () => { beat = now; },
  };
}

describe('loop watchdog', () => {
  it('stays quiet while the main thread keeps beating', async () => {
    const h = harness();
    h.advance(9_999);
    await h.watchdog.check();
    expect(h.reports).toEqual([]);
  });

  it('reports a blocked loop once with its stack and trail, then its recovery', async () => {
    const h = harness();
    h.advance(10_000);
    await h.watchdog.check();
    h.advance(5_000);
    await h.watchdog.check();
    expect(h.reports).toEqual([{
      level: 'error', message: 'Event loop blocked',
      data: { blockedMs: 10_000, stack: ['spin (file:///backend/dist/x.js:10:5)'], trail: ['start GET /features r1'] },
    }]);
    h.pulse();
    await h.watchdog.check();
    expect(h.reports[1]).toEqual({ level: 'info', message: 'Event loop recovered', data: { blockedMs: 15_000 } });
    await h.watchdog.check();
    expect(h.reports).toHaveLength(2);
    expect(h.terminate).not.toHaveBeenCalled();
  });

  it('says when the main thread is in native code and yields no stack', async () => {
    const h = harness({ captureStack: async () => null });
    h.advance(12_000);
    await h.watchdog.check();
    expect(h.reports[0].data).toMatchObject({ blockedMs: 12_000, stack: null, note: expect.stringContaining('native code') });
  });

  it('terminates once past the hard limit, even when the stack capture itself took time', async () => {
    let h!: ReturnType<typeof harness>;
    h = harness({ captureStack: async () => { h.advance(25_000); return null; } });
    h.advance(10_000);
    await h.watchdog.check();
    expect(h.terminate).toHaveBeenCalledOnce();
    expect(h.reports.map((r) => r.message)).toEqual(['Event loop blocked', 'Terminating unresponsive backend']);
    expect(h.reports[1].data).toMatchObject({ blockedMs: 35_000, terminateAfterMs: 30_000 });
    h.advance(60_000);
    await h.watchdog.check();
    expect(h.terminate).toHaveBeenCalledOnce();
  });

  it('never terminates when the hard limit is off, and ignores overlapping checks', async () => {
    let release!: (frames: string[]) => void;
    const h = harness({ terminateAfterMs: 0, captureStack: () => new Promise((resolve) => { release = resolve; }) });
    h.advance(600_000);
    const first = h.watchdog.check();
    await h.watchdog.check();
    release(['x']);
    await first;
    await h.watchdog.check();
    expect(h.reports).toHaveLength(1);
    expect(h.terminate).not.toHaveBeenCalled();
  });

  it('treats a heartbeat from the future as not blocked', async () => {
    const h = harness();
    h.advance(-5_000);
    await h.watchdog.check();
    expect(h.reports).toEqual([]);
  });
});

describe('activity trail', () => {
  it('keeps the newest entries oldest first and truncates long ones to a slot', () => {
    const buffer = createTrailBuffer(3);
    expect(readTrail(buffer)).toEqual([]);
    writeTrail(buffer, 'a');
    writeTrail(buffer, 'b');
    expect(readTrail(buffer)).toEqual(['a', 'b']);
    writeTrail(buffer, 'c');
    writeTrail(buffer, 'é'.repeat(300));
    const [b, c, long] = readTrail(buffer);
    expect([b, c]).toEqual(['b', 'c']);
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(254);
  });

  it('keeps its order when the write counter folds back', () => {
    const buffer = createTrailBuffer(4);
    const counter = new Int32Array(buffer, 0, 1);
    Atomics.store(counter, 0, TRAIL_COUNTER_LIMIT - 2);
    for (const text of ['w', 'x', 'y', 'z']) writeTrail(buffer, text);
    expect(Atomics.load(counter, 0)).toBeLessThan(TRAIL_COUNTER_LIMIT);
    expect(readTrail(buffer)).toEqual(['w', 'x', 'y', 'z']);
  });
});

describe('loop watchdog config', () => {
  it('accepts the defaults, an off switch, and rejects a hard limit below the report threshold', () => {
    expect(loopWatchdogConfigSchema.parse(loopWatchdogDefaults)).toEqual(loopWatchdogDefaults);
    expect(loopWatchdogConfigSchema.safeParse({ ...loopWatchdogDefaults, terminateAfterMs: 0 }).success).toBe(true);
    expect(loopWatchdogConfigSchema.safeParse({ ...loopWatchdogDefaults, terminateAfterMs: 5_000 }).success).toBe(false);
  });
});
