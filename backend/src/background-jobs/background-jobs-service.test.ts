import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundJobBackoffError, createBackgroundJobs } from './background-jobs-service.js';
import { backgroundJobsConfigSchema, backgroundJobsDefaults } from './config.js';

afterEach(() => vi.useRealTimers());
function setup(maxJobs = 32) {
  vi.useFakeTimers(); vi.setSystemTime(1000);
  const onError = vi.fn();
  const onStillFailing = vi.fn();
  const service = createBackgroundJobs({
    now: Date.now, maxJobs, onError, onStillFailing, maxBackoffMs: 800,
    schedule: (callback, ms) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); },
  });
  const register = (overrides = {}) => service.register({
    id: 'job', label: 'Job', category: 'system', description: 'test', ...overrides,
  });
  return { service, register, onError, onStillFailing, job: () => service.snapshot().jobs[0]! };
}
describe('background job lifecycle', () => {
  it('coalesces slow periodic and manual runs, then pauses and resumes future passes without cancelling active work', async () => {
    const h = setup();
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    h.register({ run, intervalMs: 100, pausable: true });
    expect(h.job()).toMatchObject({ state: 'running', active: 1, startedAt: 1000, runs: 1 });
    h.service.action('job', 'run');
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledOnce();
    h.service.action('job', 'pause');
    expect(h.job()).toMatchObject({ state: 'running', paused: true, nextRunAt: null });
    finish(); await vi.advanceTimersByTimeAsync(0);
    expect(h.job()).toMatchObject({ state: 'paused', lastSuccessAt: 1500, finishedAt: 1500, active: 0 });
    h.service.action('job', 'resume');
    h.service.action('job', 'resume');
    expect(h.job()).toMatchObject({ state: 'idle', nextRunAt: 1600 });
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(2);
    finish(); await vi.advanceTimersByTimeAsync(0);
    h.service.action('job', 'pause');
    expect(h.job().actions).toEqual(['run', 'resume']);
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(2);
    h.service.close();
    expect(h.job().actions).toEqual([]);
  });
  it('reports safe failure details, retries, and never resets an errored job merely because the UI reads it', async () => {
    const h = setup();
    const failure = new Error('token=secret');
    h.register({ run: vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined), intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.job()).toMatchObject({ state: 'error', runs: 1, lastSuccessAt: null });
    expect(h.job().lastError).not.toContain('secret');
    expect(h.onError).toHaveBeenCalledWith('job', failure);
    expect(h.service.snapshot().jobs[0]!.state).toBe('error');
    await vi.advanceTimersByTimeAsync(100);
    expect(h.job()).toMatchObject({ state: 'idle', runs: 2, lastError: null, lastSuccessAt: 1100 });
    h.service.action('job', 'run');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.job().runs).toBe(3);
    expect(() => h.service.action('job', 'pause')).toThrow('does not support');
    h.service.close();
    expect(() => h.service.action('job', 'run')).toThrow('does not support');
    await expect(h.service.track('job', () => 1)).rejects.toThrow('stopped');
  });
  it('observes real subsystem queues, isolates failed status reads, bounds registrations and preserves concurrent work', async () => {
    const h = setup(2);
    let fail = false;
    h.register({ read: () => { if (fail) throw new Error('unavailable'); return { active: 0, queued: 2 }; } });
    expect(h.job()).toMatchObject({ state: 'queued', queued: 2, actions: [], intervalMs: null });
    expect(() => h.service.action('job', 'run')).toThrow('does not support');
    fail = true;
    expect(h.job()).toMatchObject({ state: 'unknown', lastError: 'The subsystem could not report its status.' });
    expect(() => h.register()).toThrow('registration');
    h.service.register({ id: 'other', label: 'Other', category: 'analysis', description: 'other' });
    expect(() => h.register({ id: 'overflow' })).toThrow('registration');
    expect(() => h.service.action('missing', 'run')).toThrow('not found');
    let release!: () => void;
    const first = h.service.track('other', () => new Promise<void>((resolve) => { release = resolve; }));
    await h.service.track('other', () => 42);
    expect(h.service.snapshot().jobs[1]).toMatchObject({ state: 'running', active: 1, runs: 2 });
    await expect(h.service.track('other', () => { throw new Error('Synchronous worker failure'); })).rejects.toThrow('Synchronous worker failure');
    h.service.close(); h.service.close();
    expect(() => h.register({ id: 'closed' })).toThrow('registration');
    release(); await first;
    expect(h.service.snapshot().jobs[1]).toMatchObject({ state: 'paused', active: 0 });
  });
  it('supports one-shot maintenance and settling after shutdown without scheduling more work', async () => {
    const h = setup();
    h.register({ run: () => undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.job()).toMatchObject({ state: 'idle', nextRunAt: null });
    h.service.close();
    const next = setup();
    let finish!: () => void;
    next.register({ run: () => new Promise<void>((resolve) => { finish = resolve; }), intervalMs: 100, pausable: true });
    next.service.action('job', 'pause');
    next.service.action('job', 'resume');
    next.service.close();
    finish(); await vi.advanceTimersByTimeAsync(1000);
    expect(next.job()).toMatchObject({ active: 0, nextRunAt: null, runs: 1, state: 'paused' });
    expect(backgroundJobsConfigSchema.parse(backgroundJobsDefaults)).toEqual(backgroundJobsDefaults);
  });
  it('settles active work even if diagnostics cannot record a worker failure', async () => {
    const h = setup();
    h.register();
    h.onError.mockImplementation(() => { throw new Error('Diagnostics unavailable'); });
    await expect(h.service.track('job', () => { throw new Error('Worker failed'); })).rejects.toThrow('Diagnostics unavailable');
    expect(h.job()).toMatchObject({ active: 0, state: 'error' });
    h.service.close();
  });

  it('backs off repeated identical failures exponentially up to the cap, logging once then summaries', async () => {
    const h = setup();
    const run = vi.fn().mockRejectedValue(new Error('offline'));
    h.register({ run, intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.job()).toMatchObject({ failures: 1, retryAt: 1100, nextRunAt: 1100 });
    expect(h.job().lastError).toBe('Background job failed. Check Diagnostics for details, then retry.');
    await vi.advanceTimersByTimeAsync(100);
    expect(h.job()).toMatchObject({ failures: 2, retryAt: 1300, nextRunAt: 1300 });
    expect(h.job().lastError).toContain('Failed 2 times in a row');
    await vi.advanceTimersByTimeAsync(199);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(400);
    // 100, 200, 400, then capped at 800.
    expect(h.job()).toMatchObject({ failures: 4, retryAt: 1700 + 800 });
    expect(h.onError).toHaveBeenCalledOnce();
    expect(h.onStillFailing).toHaveBeenLastCalledWith('job', { failures: 4, retryAt: 2500 });
    run.mockRejectedValueOnce(new Error('different'));
    await vi.advanceTimersByTimeAsync(800);
    expect(h.job()).toMatchObject({ failures: 1, retryAt: 2600 });
    expect(h.onError).toHaveBeenCalledTimes(2);
    run.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.job()).toMatchObject({ failures: 0, retryAt: null, lastError: null, nextRunAt: 2700 });
    h.service.close();
  });
  it('skips opted-in tracked work while backing off and resumes it after a reset or the delay', async () => {
    const h = setup();
    h.register({ backoffMs: 100, pausable: true });
    const fail = () => h.service.track('job', () => { throw 'plain'; });
    await expect(fail()).rejects.toBe('plain');
    expect(h.job()).toMatchObject({ failures: 1, retryAt: 1100, nextRunAt: 1100, state: 'error' });
    const skipped = await h.service.track('job', () => 1).catch((error: unknown) => error);
    expect(skipped).toBeInstanceOf(BackgroundJobBackoffError);
    expect((skipped as BackgroundJobBackoffError).retryAt).toBe(1100);
    expect((skipped as Error).message).toContain('1970-01-01T00:00:01.100Z');
    expect(h.job().runs).toBe(1);
    vi.setSystemTime(1100);
    await expect(fail()).rejects.toBe('plain');
    expect(h.job()).toMatchObject({ failures: 2, retryAt: 1300 });
    h.service.resetBackoff('job');
    expect(h.job()).toMatchObject({ failures: 0, retryAt: null, nextRunAt: null });
    await expect(h.service.track('job', () => 2)).resolves.toBe(2);
    h.service.close();
  });
  it('does not back off tracked work that did not opt in, and hides retry times while paused or stopped', async () => {
    const h = setup();
    h.register({ run: vi.fn().mockRejectedValue(new Error('x')), intervalMs: 100, pausable: true });
    await vi.advanceTimersByTimeAsync(0);
    await expect(h.service.track('job', () => 3)).resolves.toBe(3);
    await vi.advanceTimersByTimeAsync(100);
    h.service.action('job', 'pause');
    expect(h.job()).toMatchObject({ failures: 1, nextRunAt: null });
    h.service.action('job', 'resume');
    h.service.close();
    expect(h.job()).toMatchObject({ failures: 1, nextRunAt: null });
  });
  it('resets every backed-off job, rescheduling waiting interval jobs at their normal cadence', async () => {
    const h = setup();
    h.register({ run: vi.fn().mockRejectedValue(new Error('x')), intervalMs: 100 });
    h.service.register({ id: 'idle', label: 'Idle', category: 'system', description: 'never failed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.job()).toMatchObject({ failures: 2, nextRunAt: 1300 });
    h.service.resetBackoff();
    expect(h.job()).toMatchObject({ failures: 0, retryAt: null, nextRunAt: 1200 });
    expect(() => h.service.resetBackoff('missing')).toThrow('not found');
    h.service.close();
  });
  it('measures the retry time from the failed attempt start so fixed-cadence callers are not skipped', async () => {
    const h = setup();
    h.register({ backoffMs: 100 });
    const slow = h.service.track('job', () => new Promise((_, reject) => { setTimeout(() => reject(new Error('slow')), 40); }));
    const settled = expect(slow).rejects.toThrow('slow');
    await vi.advanceTimersByTimeAsync(40);
    await settled;
    expect(h.job().retryAt).toBe(1100);
    vi.setSystemTime(1100);
    await expect(h.service.track('job', () => 'ok')).resolves.toBe('ok');
    h.service.close();
  });
  it('validates the backoff cap', () => {
    expect(() => backgroundJobsConfigSchema.parse({ ...backgroundJobsDefaults, maxBackoffMs: 59999 })).toThrow();
    expect(backgroundJobsDefaults.maxBackoffMs).toBe(6 * 60 * 60 * 1000);
  });
});