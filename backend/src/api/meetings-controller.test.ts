import { describe, expect, it, vi } from 'vitest';
import { createMeetingsRoutes } from './meetings-controller.js';
import type { MeetingsStatus, MeetingsTracker } from '../meetings/meetings-contract.js';
import type { MeetingsQuery } from '../meetings/meetings-query.js';
import { ValidationError } from '../kernel/error-types.js';

describe('meetings routes', () => {
  const setup = (enabled = true) => {
    const status = { enabled } as MeetingsStatus;
    const tracker = { status: vi.fn(() => status), setEnabled: vi.fn(() => status), requestSync: vi.fn(() => status) } as unknown as MeetingsTracker;
    const query = { list: vi.fn(() => []), stats: vi.fn(() => ({ totals: {} })) } as unknown as MeetingsQuery;
    const runNow = vi.fn();
    const routes = Object.fromEntries(createMeetingsRoutes({ tracker, query, runNow }).map((route) => [`${route.method} ${route.path}`, route.handler]));
    return { status, tracker, query, runNow, routes };
  };
  const req = (patch: object = {}) => ({ params: {}, query: {}, body: {}, ...patch });

  it('reads status, toggles the opt-in and starts a pass when enabling', async () => {
    const env = setup();
    expect(await env.routes['get /meetings/status']!(req())).toEqual({ status: 200, body: env.status });
    expect(await env.routes['put /meetings/status']!(req({ body: { enabled: true } }))).toEqual({ status: 200, body: env.status });
    expect(env.runNow).toHaveBeenCalledTimes(1);
    await env.routes['put /meetings/status']!(req({ body: { enabled: false } }));
    expect(env.tracker.setEnabled).toHaveBeenLastCalledWith(false);
    expect(env.runNow).toHaveBeenCalledTimes(1);
    expect(() => env.routes['put /meetings/status']!(req({ body: { enabled: 'yes' } }))).toThrow(ValidationError);
  });

  it('runs Sync now only when enabled', async () => {
    const env = setup();
    expect(await env.routes['post /meetings/sync']!(req())).toEqual({ status: 202, body: env.status });
    expect(env.runNow).toHaveBeenCalledTimes(1);
    const off = setup(false);
    await off.routes['post /meetings/sync']!(req());
    expect(off.runNow).not.toHaveBeenCalled();
  });

  it('validates ranges for lists and stats', async () => {
    const env = setup();
    await env.routes['get /meetings']!(req({ query: { from: '2026-12-01', to: '2026-12-08' } }));
    expect(env.query.list).toHaveBeenCalledWith('2026-12-01', '2026-12-08');
    await env.routes['get /meetings/stats']!(req({ query: { from: '2026-01-01', to: '2027-01-01', granularity: 'month' } }));
    expect(env.query.stats).toHaveBeenCalledWith('2026-01-01', '2027-01-01', 'month');
    await env.routes['get /meetings/stats']!(req({ query: { from: '2026-12-01', to: '2026-12-08' } }));
    expect(env.query.stats).toHaveBeenLastCalledWith('2026-12-01', '2026-12-08', 'day');
    for (const query of [
      { from: '2026-12-08', to: '2026-12-01' }, { from: '2026-12-01', to: '2028-12-01' }, { from: '2026-13-45', to: '2026-12-01' }, { from: 'x', to: 'y' },
    ]) expect(() => env.routes['get /meetings']!(req({ query }))).toThrow(ValidationError);
    expect(() => env.routes['get /meetings/stats']!(req({ query: { from: '2026-12-01', to: '2026-12-08', granularity: 'year' } }))).toThrow(ValidationError);
  });
});
