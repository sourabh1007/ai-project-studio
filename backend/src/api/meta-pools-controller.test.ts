import { describe, it, expect } from 'vitest';
import { createMetaPoolsRoutes, summarize } from './meta-pools-controller.js';
import type { MetaPoolsStatus } from '../meta/pooled-meta-runner.js';
import { ValidationError } from '../kernel/error-types.js';

const status: MetaPoolsStatus = {
  enabled: true,
  model: 'claude-opus-4.8',
  pool: {
    suggestedSize: 3,
    size: 5,
    live: 5,
    idle: 3,
    busy: 2,
    ready: true,
    served: 12,
    sessions: [],
  },
};

describe('createMetaPoolsRoutes', () => {
  function routesWith(
    overrides: Partial<Parameters<typeof createMetaPoolsRoutes>[0]> = {},
  ) {
    return createMetaPoolsRoutes({
      status: () => status,
      resize: () => status,
      recover: () => status,
      restart: () => status,
      recycleSession: () => status,
      stopSession: () => status,
      setCredentialSource: () => status,
      usage: (hours) => ({ hours, services: [], totals: { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 } }),
      ...overrides,
    });
  }

  it('returns the live warm-pool status', () => {
    const routes = routesWith();
    const route = routes.find((r) => r.method === 'get')!;
    expect(route.path).toBe('/meta/pools');
    expect(route.handler({} as never)).toEqual({ status: 200, body: status });
  });

  it('serves a slim summary without per-session history or capacity samples', () => {
    const turn = { at: 1, purpose: 'general', inputTokens: 1, outputTokens: 1 };
    const full: MetaPoolsStatus = {
      ...status,
      history: { samples: [], error: null },
      pool: { ...status.pool!, sessions: [{ id: 's1', state: 'idle', served: 1, startedAt: 0, lastActiveAt: 1,
        inputTokens: 1, outputTokens: 1, history: [turn] } as never] },
    };
    const route = routesWith({ status: () => full }).find((r) => r.method === 'get')!;
    const body = (route.handler({ query: { view: 'summary' } } as never) as { body: MetaPoolsStatus }).body;
    expect(body.history).toBeUndefined();
    expect(body.pool!.sessions[0]).toMatchObject({ id: 's1', history: [] });
    const reserved = summarize({ ...full, reserved: full.pool });
    expect(reserved.reserved!.sessions[0]).toMatchObject({ id: 's1', history: [] });
    expect((route.handler({ query: {} } as never) as { body: MetaPoolsStatus }).body).toBe(full);
    expect(summarize({ enabled: false })).toEqual({ enabled: false });
  });

  it('preserves provider availability alongside the live admission readout', () => {
    const available: MetaPoolsStatus = { enabled: false, availability: {
      state: 'unavailable', providerId: 'agency', message: 'On-demand execution only',
    } };
    const routes = routesWith({ status: () => available });
    expect(routes[0].handler({} as never)).toEqual({ status: 200, body: available });
  });

  it('resizes the pool from the request body and returns the refreshed status', () => {
    const calls: unknown[] = [];
    const routes = routesWith({
      resize: (size, limits) => {
        calls.push([size, limits]);
        return status;
      },
    });
    const route = routes.find((r) => r.path === '/meta/pools/resize')!;
    expect(route.method).toBe('post');
    const result = route.handler({ body: { size: 3 } } as never);
    expect(result).toEqual({ status: 200, body: status });
    route.handler({ body: { size: 4, reservedSize: 0, sessionMemoryMb: 512 } } as never);
    expect(calls).toEqual([[3, {}], [4, { reservedSize: 0, sessionMemoryMb: 512 }]]);
  });

  it('rejects out-of-range IDE reserve and memory limits', () => {
    const route = routesWith().find((r) => r.path === '/meta/pools/resize')!;
    expect(() => route.handler({ body: { size: 1, reservedSize: 5 } } as never)).toThrow('reservedSize must be a whole number from 0 to 4');
    expect(() => route.handler({ body: { size: 1, sessionMemoryMb: 1.5 } } as never)).toThrow('sessionMemoryMb must be a whole number from 64 to 8192');
    expect(() => route.handler({ body: { size: 1, sessionMemoryMb: '400' } } as never)).toThrow(ValidationError);
  });

  it('exposes status, resize and the recovery controls', () => {
    expect(routesWith().map((r) => `${r.method} ${r.path}`)).toEqual([
      'get /meta/pools',
      'post /meta/pools/resize',
      'post /meta/pools/recover',
      'post /meta/pools/restart',
      'post /meta/pools/sessions/:id/recycle',
      'post /meta/pools/sessions/:id/stop',
      'put /meta/pools/credential-source',
      'get /meta/pools/usage',
    ]);
  });

  it('rejects a resize body that is not an object', () => {
    const routes = routesWith();
    const route = routes.find((r) => r.path === '/meta/pools/resize')!;
    for (const body of [null, [], 'x', 42]) {
      expect(() => route.handler({ body } as never)).toThrow(ValidationError);
    }
  });

  it('rejects a resize with a non-whole or negative size', () => {
    const routes = routesWith();
    const route = routes.find((r) => r.path === '/meta/pools/resize')!;
    for (const size of [-1, 1.5, 'a', undefined]) {
      expect(() => route.handler({ body: { size } } as never)).toThrow(
        /size must be a whole number/,
      );
    }
  });

  describe('process admission stamping', () => {
    const admission: NonNullable<MetaPoolsStatus['processAdmission']> = {
      processes: 3,
      warmProcesses: 3,
      queued: 0,
      closed: false,
      maxProcesses: 16,
      maxWarmProcesses: 12,
      maxQueued: 32,
    };

    /** Both routes and a body each accepts. */
    const cases = [
      { path: '/meta/pools', body: undefined },
      { path: '/meta/pools/resize', body: { size: 3 } },
    ];

    it.each(cases)(
      'stamps the live process budget onto $path',
      ({ path, body }) => {
        const routes = routesWith({ processAdmission: () => admission });
        const route = routes.find((r) => r.path === path)!;
        expect(route.handler({ body } as never)).toEqual({
          status: 200,
          body: { ...status, processAdmission: admission },
        });
      },
    );

    it('reads the budget per request so a response is never stale', () => {
      let processes = 1;
      const routes = routesWith({
        processAdmission: () => ({ ...admission, processes }),
      });
      const route = routes.find((r) => r.path === '/meta/pools')!;
      const first = route.handler({} as never) as { body: MetaPoolsStatus };
      processes = 7;
      const second = route.handler({} as never) as { body: MetaPoolsStatus };
      expect(first.body.processAdmission?.processes).toBe(1);
      expect(second.body.processAdmission?.processes).toBe(7);
    });

    it.each(cases)(
      'omits the budget on $path when no admission gate is wired',
      ({ path, body }) => {
        const routes = routesWith();
        const route = routes.find((r) => r.path === path)!;
        const result = route.handler({ body } as never) as { body: MetaPoolsStatus };
        expect(result.body).toEqual(status);
        expect(result.body.processAdmission).toBeUndefined();
      },
    );

    it('does not let a status that already carries a budget override the live one', () => {
      const stale = { ...status, processAdmission: { ...admission, processes: 99 } };
      const routes = routesWith({
        status: () => stale,
        processAdmission: () => admission,
      });
      const route = routes.find((r) => r.path === '/meta/pools')!;
      const result = route.handler({} as never) as { body: MetaPoolsStatus };
      expect(result.body.processAdmission).toEqual(admission);
    });
  });

  it('exposes recovery, restart, per-session controls, credential source and usage', () => {
    const calls: string[] = [];
    const routes = routesWith({
      recover: () => { calls.push('recover'); return status; },
      restart: () => { calls.push('restart'); return status; },
      recycleSession: (id) => { calls.push(`recycle:${id}`); return status; },
      stopSession: (id) => { calls.push(`stop:${id}`); return status; },
      setCredentialSource: (source) => { calls.push(`source:${source}`); return status; },
    });
    const call = (method: string, path: string, req: object = {}) =>
      routes.find((route) => route.method === method && route.path === path)!.handler({ params: {}, query: {}, body: undefined, ...req } as never);
    expect(call('post', '/meta/pools/recover')).toEqual({ status: 200, body: status });
    call('post', '/meta/pools/restart');
    call('post', '/meta/pools/sessions/:id/recycle', { params: { id: 's2' } });
    call('post', '/meta/pools/sessions/:id/stop', { params: { id: 's3' } });
    call('put', '/meta/pools/credential-source', { body: { source: 'provider-default' } });
    expect(calls).toEqual(['recover', 'restart', 'recycle:s2', 'stop:s3', 'source:provider-default']);
    for (const body of [null, {}, { source: 'gh' }]) {
      expect(() => call('put', '/meta/pools/credential-source', { body })).toThrow(ValidationError);
    }
    expect(call('get', '/meta/pools/usage')).toMatchObject({ status: 200, body: { hours: 24 } });
    expect(call('get', '/meta/pools/usage', { query: { hours: '168' } })).toMatchObject({ body: { hours: 168 } });
    for (const hours of ['0', '1.5', 'x', '721']) {
      expect(() => call('get', '/meta/pools/usage', { query: { hours } })).toThrow('hours must be a whole number from 1 to 720');
    }
  });

  it('sends a console prompt to one session and validates the prompt', async () => {
    const calls: string[] = [];
    const route = routesWith({
      promptSession: async (id, prompt) => { calls.push(`${id}:${prompt}`); return { text: 'pong' }; },
    }).find((r) => r.path === '/meta/pools/sessions/:id/prompt')!;
    expect(route.method).toBe('post');
    await expect(route.handler({ params: { id: 's1' }, body: { prompt: 'ping' } } as never))
      .resolves.toEqual({ status: 200, body: { text: 'pong' } });
    expect(calls).toEqual(['s1:ping']);
    for (const body of [null, {}, { prompt: '   ' }, { prompt: 'x'.repeat(20_001) }]) {
      await expect(route.handler({ params: { id: 's1' }, body } as never)).rejects.toThrow(ValidationError);
    }
  });
});
