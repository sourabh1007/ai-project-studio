import { describe, expect, it, vi } from 'vitest';
import { createResilientSessionSave } from './resilient-session-save.js';

type S = { id: string; status: string };

function harness(failures: number) {
  const stored = new Map<string, S>();
  let remaining = failures;
  const save = vi.fn((session: S) => {
    if (remaining > 0) { remaining -= 1; throw new Error('database is locked'); }
    stored.set(session.id, session);
  });
  const timers: { retry: () => void; ms: number }[] = [];
  const logger = { warn: vi.fn(), error: vi.fn() };
  const saves = createResilientSessionSave<S>({
    save, exists: (id) => stored.has(id), logger, schedule: (retry, ms) => timers.push({ retry, ms }), maxAttempts: 3, baseDelayMs: 100,
  });
  return { saves, stored, timers, logger, save, run: () => timers.shift()!.retry() };
}

describe('resilient session save', () => {
  it('saves at once when storage is available', () => {
    const h = harness(0);
    expect(h.saves.started({ id: 's1', status: 'running' })).toBe(true);
    expect(h.stored.get('s1')).toEqual({ id: 's1', status: 'running' });
    expect(h.saves.pending('s1')).toBe(false);
    const delays: number[] = [];
    const defaults = createResilientSessionSave<S>({ save: () => { throw new Error('locked'); }, exists: () => false,
      logger: { warn: vi.fn(), error: vi.fn() }, schedule: (retry, ms) => { delays.push(ms); if (delays.length < 10) retry(); } });
    defaults.started({ id: 'd', status: 'running' });
    expect(delays).toEqual([250, 500, 1000, 2000, 4000]);
  });

  it('retries a refused save with backoff until it lands', () => {
    const h = harness(2);
    expect(h.saves.started({ id: 's1', status: 'running' })).toBe(false);
    expect(h.saves.pending('s1')).toBe(true);
    expect(h.logger.warn).toHaveBeenCalledWith('Saving a started session failed; retrying',
      expect.objectContaining({ sessionId: 's1', attempt: 1, retryInMs: 100, error: expect.any(Error) }));
    h.run();
    expect(h.timers[0]!.ms).toBe(200);
    h.run();
    expect(h.stored.get('s1')).toEqual({ id: 's1', status: 'running' });
    expect(h.saves.pending('s1')).toBe(false);
  });

  it('gives up after the last attempt and says so', () => {
    const h = harness(5);
    h.saves.started({ id: 's1', status: 'running' });
    h.run();
    h.run();
    expect(h.logger.error).toHaveBeenCalledWith('Session could not be saved; it will not appear in the workspace',
      expect.objectContaining({ sessionId: 's1', attempts: 3 }));
    expect(h.saves.pending('s1')).toBe(false);
  });

  it('records an end that beats the retry and never overwrites newer state', () => {
    const h = harness(1);
    h.saves.started({ id: 's1', status: 'running' });
    expect(h.saves.settle({ id: 's1', status: 'completed' })).toBe(true);
    h.run();
    expect(h.stored.get('s1')).toEqual({ id: 's1', status: 'completed' });
    expect(h.save).toHaveBeenCalledTimes(2);
  });

  it('drops a retry whose session was cleared in the meantime', () => {
    const h = harness(1);
    h.saves.started({ id: 's1', status: 'running' });
    h.stored.set('s1', { id: 's1', status: 'running' });
    h.run();
    expect(h.save).toHaveBeenCalledTimes(1);
    const fresh = harness(2);
    fresh.saves.started({ id: 's2', status: 'running' });
    fresh.saves.settle({ id: 's2', status: 'failed' });
    fresh.run();
    fresh.run();
    expect(fresh.stored.get('s2')).toEqual({ id: 's2', status: 'failed' });
  });
});
