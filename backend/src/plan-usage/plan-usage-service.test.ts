import { describe, it, expect } from 'vitest';
import { createPlanUsageService } from './plan-usage-service.js';
import type { PlanUsageProbe } from './plan-usage-contract.js';
import { BackgroundJobBackoffError } from '../background-jobs/background-jobs-service.js';

const PANEL = '2% used 25,000 / 1,000,000 AIC';

function fakeProbe(captures: Array<string | null | Error>): {
  probe: PlanUsageProbe;
  calls: () => number;
} {
  let i = 0;
  let calls = 0;
  return {
    calls: () => calls,
    probe: {
      capture: async () => {
        calls += 1;
        const next = captures[Math.min(i++, captures.length - 1)];
        if (next instanceof Error) {
          throw next;
        }
        return next;
      },
    },
  };
}

function clock(startMs: number) {
  let t = startMs;
  return {
    now: () => new Date(t),
    advance: (ms: number) => {
      t += ms;
    },
  };
}

/** Lets the fire-and-forget background capture settle. */
const settle = () => new Promise((r) => setImmediate(r));

describe('plan-usage-service', () => {
  it('never blocks the first read on a capture that takes tens of seconds', async () => {
    // The regression this guards: awaiting the probe held `GET /usage/plan`
    // open past the UI's request timeout, so the status bar silently showed
    // nothing at all.
    let release: (text: string) => void = () => {};
    const probe: PlanUsageProbe = {
      capture: () => new Promise<string>((r) => { release = r; }),
    };
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });

    expect(svc.read()).toEqual({ status: 'capturing', usage: null, error: null });

    release(PANEL);
    await settle();
    const ready = svc.read();
    expect(ready.status).toBe('ready');
    expect(ready.usage?.usedAic).toBe(25000);
    expect(ready.usage?.totalAic).toBe(1000000);
    expect(ready.usage?.capturedAt).toBe(new Date(0).toISOString());
  });

  it('serves a fresh snapshot from cache without re-probing', async () => {
    const { probe, calls } = fakeProbe([PANEL]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });

    svc.read();
    await settle();
    const first = svc.read();
    const second = svc.read();
    expect(second).toEqual(first);
    expect(calls()).toBe(1);
  });

  it('returns the stale snapshot immediately and refreshes in the background', async () => {
    const { probe, calls } = fakeProbe([PANEL, '10% used 100,000 / 1,000,000 AIC']);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });

    svc.read();
    await settle();
    c.advance(2000); // expire the cache

    const stale = svc.read();
    expect(stale.status).toBe('ready');
    expect(stale.usage?.usedAic).toBe(25000); // old value returned right away
    await settle();
    expect(calls()).toBe(2);

    expect(svc.read().usage?.usedAic).toBe(100000);
  });

  it('single-flights overlapping captures', async () => {
    const { probe, calls } = fakeProbe([PANEL]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });

    const [a, b] = await Promise.all([svc.refresh(), svc.refresh()]);
    expect(a).toEqual(b);
    expect(calls()).toBe(1);
  });

  it('retains the cache when a later probe yields no text', async () => {
    const { probe } = fakeProbe([PANEL, null]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });

    svc.read();
    await settle();
    c.advance(2000);
    const result = await svc.refresh();
    expect(result?.usedAic).toBe(25000); // previous snapshot kept
    // Data is still shown even though the newest capture failed.
    expect(svc.read().status).toBe('ready');
  });

  it('retains the cache when a later probe yields unparseable text', async () => {
    const { probe } = fakeProbe([PANEL, 'garbage with no credits']);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });

    svc.read();
    await settle();
    const result = await svc.refresh();
    expect(result?.usedAic).toBe(25000);
  });

  it('reports why the first capture produced nothing instead of staying silent', async () => {
    const { probe } = fakeProbe([null]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });
    svc.read();
    await settle();
    const state = svc.read();
    expect(state.status).toBe('unavailable');
    expect(state.usage).toBeNull();
    expect(state.error).toMatch(/usage panel/);
  });

  it('reports unparseable first output as unavailable', async () => {
    const { probe } = fakeProbe(['nothing useful']);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });
    svc.read();
    await settle();
    expect(svc.read().status).toBe('unavailable');
  });

  it('surfaces a thrown probe failure rather than crashing the read', async () => {
    const { probe } = fakeProbe([new Error('copilot is not installed')]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });
    svc.read();
    await settle();
    expect(svc.read()).toEqual({
      status: 'unavailable',
      usage: null,
      error: 'copilot is not installed',
    });
  });

  it('surfaces a non-Error probe rejection as text', async () => {
    const probe: PlanUsageProbe = { capture: () => Promise.reject('boom') };
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });
    svc.read();
    await settle();
    expect(svc.read().error).toBe('boom');
  });

  it('clears a previous failure once a capture succeeds', async () => {
    const { probe } = fakeProbe([null, PANEL]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000 });
    svc.read();
    await settle();
    expect(svc.read().status).toBe('unavailable');
    await svc.refresh();
    expect(svc.read()).toMatchObject({ status: 'ready', error: null });
  });

  it('stays capturing through transient failures below the threshold', async () => {
    const { probe } = fakeProbe([null, new Error('boot lost the race'), PANEL]);
    const c = clock(0);
    const svc = createPlanUsageService({
      probe,
      now: c.now,
      ttlMs: 1000,
      failureThreshold: 3,
    });

    svc.read();
    await settle();
    // First miss: still capturing, no error flashed to the status bar.
    expect(svc.read()).toEqual({ status: 'capturing', usage: null, error: null });

    await svc.refresh();
    // Second miss: still under the threshold, still capturing.
    expect(svc.read().status).toBe('capturing');

    await svc.refresh();
    // Third attempt finally succeeds — never having shown 'unavailable'.
    expect(svc.read()).toMatchObject({ status: 'ready', error: null });
    expect(svc.read().usage?.usedAic).toBe(25000);
  });

  it('reports unavailable once consecutive failures reach the threshold', async () => {
    const { probe } = fakeProbe([null, null, null]);
    const c = clock(0);
    const svc = createPlanUsageService({
      probe,
      now: c.now,
      ttlMs: 1000,
      failureThreshold: 3,
    });

    svc.read();
    await settle();
    expect(svc.read().status).toBe('capturing');
    await svc.refresh();
    expect(svc.read().status).toBe('capturing');
    await svc.refresh();
    expect(svc.read()).toEqual({
      status: 'unavailable',
      usage: null,
      error: expect.stringMatching(/usage panel/),
    });
  });

  it('resets the failure count after a success so later misses forgive again', async () => {
    const { probe } = fakeProbe([PANEL, null]);
    const c = clock(0);
    const svc = createPlanUsageService({
      probe,
      now: c.now,
      ttlMs: 1000,
      failureThreshold: 2,
    });

    svc.read();
    await settle();
    expect(svc.read().status).toBe('ready');
    // A single later miss keeps serving the cached snapshot, never unavailable.
    c.advance(2000);
    await svc.refresh();
    expect(svc.read().status).toBe('ready');
    expect(svc.read().usage?.usedAic).toBe(25000);
  });

  it('treats a backoff skip as no attempt, keeping the real error and showing the retry time', async () => {
    const retryAt = Date.UTC(2026, 0, 1, 12);
    const { probe } = fakeProbe([
      new Error('not signed in'),
      new BackgroundJobBackoffError(retryAt),
      new BackgroundJobBackoffError(retryAt),
      PANEL,
    ]);
    const c = clock(0);
    const svc = createPlanUsageService({ probe, now: c.now, ttlMs: 1000, failureThreshold: 2 });

    await svc.refresh();
    await svc.refresh();
    await svc.refresh();
    // Skips do not count towards the threshold, so the single real miss stays "capturing".
    expect(svc.read().status).toBe('capturing');
    await settle();

    const failing = createPlanUsageService({
      probe: fakeProbe([new Error('not signed in'), new BackgroundJobBackoffError(retryAt)]).probe,
      now: c.now,
      ttlMs: 1000,
    });
    await failing.refresh();
    await failing.refresh();
    expect(failing.read()).toEqual({
      status: 'unavailable',
      usage: null,
      error: `not signed in Next retry at ${new Date(retryAt).toISOString()}.`,
    });
  });

  it('drops the retry hint once a real attempt runs again', async () => {
    const { probe } = fakeProbe([new BackgroundJobBackoffError(5), new Error('still broken')]);
    const svc = createPlanUsageService({ probe, now: clock(0).now, ttlMs: 1000 });
    await svc.refresh();
    await svc.refresh();
    expect(svc.read().error).toBe('still broken');
  });
});
