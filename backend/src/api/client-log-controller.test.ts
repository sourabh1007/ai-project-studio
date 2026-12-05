import { describe, expect, it, vi } from 'vitest';
import { createClientLogRoutes } from './client-log-controller.js';
import type { HttpRequest } from './http-contract.js';

function setup(perMinute?: number) {
  const logger = { error: vi.fn(), warn: vi.fn() };
  let now = 0;
  const [route] = createClientLogRoutes({ logger, now: () => now, ...(perMinute ? { perMinute } : {}) });
  const post = (body: unknown) => route!.handler({ params: {}, query: {}, headers: {}, body } as HttpRequest);
  return { logger, post, advance: (ms: number) => { now += ms; } };
}

describe('client log route', () => {
  it('records UI errors and warnings with bounded, known fields', async () => {
    const { logger, post } = setup();
    expect(await post({ entries: [
      { level: 'error', source: 'render', message: 'Cannot read x', detail: 'in Preview', stack: 'at a', view: 'workspace', at: 't' },
      { level: 'warn', source: 'bogus', message: 'x'.repeat(3000) },
      { message: '   ' }, null,
    ] })).toEqual({ status: 200, body: { logged: 2 } });
    expect(logger.error).toHaveBeenCalledWith('UI error', { source: 'render', message: 'Cannot read x', detail: 'in Preview', stack: 'at a', view: 'workspace', at: 't' });
    expect(logger.warn).toHaveBeenCalledWith('UI warning', { source: 'window', message: 'x'.repeat(2000) });
  });

  it('rejects malformed batches and rate-limits floods, reporting what it dropped', async () => {
    const { logger, post, advance } = setup(2);
    expect(() => post(null)).toThrow('Send between 0 and 20 log entries.');
    expect(() => post({ entries: Array.from({ length: 21 }, () => ({ message: 'x' })) })).toThrow('Send between');
    expect(await post({ entries: [{ message: 'a' }, { message: 'b' }, { message: 'c' }] })).toEqual({ status: 200, body: { logged: 2 } });
    advance(60_000);
    await post({ entries: [{ message: 'd' }] });
    expect(logger.warn).toHaveBeenCalledWith('UI log entries dropped by the rate limit', { dropped: 1 });
    advance(60_000);
    await post({ entries: [] });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(setup().post).toBeDefined();
  });
});
