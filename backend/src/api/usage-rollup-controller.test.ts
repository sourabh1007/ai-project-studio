import { describe, expect, it } from 'vitest';
import { createUsageRollupRoutes } from './usage-rollup-controller.js';
import type { UsageRollupService } from '../usage-rollup/usage-rollup-service.js';
import type { UsageGranularity, UsageRollup } from '../usage-rollup/usage-rollup-contract.js';
import type { PersistedMetaUsage } from '../meta/meta-usage-contract.js';
import type { HttpRequest, Route } from './http-contract.js';

function pick(routes: Route[], method: string, path: string) {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (!route) {
    throw new Error(`route ${method} ${path} not found`);
  }
  return route.handler;
}

function req(overrides: Partial<HttpRequest> = {}): HttpRequest {
  return { params: {}, query: {}, body: undefined, ...overrides };
}

function rollup(scope: UsageRollup['scope'], granularity: UsageGranularity): UsageRollup {
  const totals = {
    sessions: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    cost: 0,
    credits: 0,
    nanoAiu: 0,
  };
  return {
    scope,
    granularity,
    totals,
    periods: [],
    byModel: [],
    byProvider: [
      { provider: 'copilot', ...totals },
      { provider: 'agency', ...totals },
    ],
    byMcpServer: [],
  };
}

function makeDeps(signedIn = true) {
  const calls: string[] = [];
  const rollups = {
    workspace: (g: UsageGranularity) => {
      calls.push(`workspace:${g}`);
      return rollup('workspace', g);
    },
    ide: (g: UsageGranularity) => {
      calls.push(`ide:${g}`);
      return rollup('ide', g);
    },
    feature: (id: string, g: UsageGranularity) => {
      calls.push(`feature:${id}:${g}`);
      return rollup('feature', g);
    },
  } as unknown as UsageRollupService;
  const record: PersistedMetaUsage = {
    sessionId: 'w1',
    featureId: 'f1',
    providerId: 'copilot',
    requestedModel: 'auto',
    resolvedModel: 'gpt-5.4',
    transport: 'warm-acp',
    providerSessionId: null,
    purpose: 'review',
    label: null,
    inputTokens: 1,
    outputTokens: 1,
    nanoAiu: 5,
    credits: 1,
    capturedAt: '2026-01-01T00:00:00.000Z',
  };
  const metaUsage = { listRecent: (limit: number) => { calls.push(`recent:${limit}`); return [record]; } };
  const routes = createUsageRollupRoutes({
    rollups,
    metaUsage,
    activityLimit: 25,
    microsoftSignedIn: () => signedIn,
  });
  return { routes, calls, record };
}

describe('usage-rollup-controller', () => {
  it('validates day-session pagination and preserves provider exposure without scanning other days', async () => {
    const calls: unknown[] = [];
    for (const signedIn of [true, false]) {
      const routes = createUsageRollupRoutes({
        rollups: {} as UsageRollupService, metaUsage: { listRecent: () => [] }, activityLimit: 25,
        microsoftSignedIn: () => signedIn,
        sessions: { workspaceSessions: (query) => { calls.push(query); return { items: [], nextCursor: null }; } },
      });
      const handler = pick(routes, 'get', '/usage/sessions');
      expect(await handler(req({ query: { day: '2026-01-31' } }))).toEqual({ status: 200, body: { items: [], nextCursor: null } });
      expect(calls.at(-1)).toEqual({ from: '2026-01-31T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z',
        after: null, limit: 100, excludeProviderId: signedIn ? undefined : 'agency' });
      await handler(req({ query: { day: '2026-01-31', after: 'session', limit: '2' } }));
      expect(calls.at(-1)).toMatchObject({ after: 'session', limit: 2 });
      for (const query of [{ day: '2026-02-30' }, { day: '2026-01-01', limit: '101' }, { day: '2026-01-01', unknown: 'x' }])
        expect(await handler(req({ query }))).toMatchObject({ status: 400 });
    }
    expect(await pick(makeDeps().routes, 'get', '/usage/sessions')(req({ query: { day: '2026-01-01' } }))).toMatchObject({ status: 503 });
  });
  it.each([
    { from: 'invalid', to: '2026-02-01' }, { from: '2026-02-30', to: '2026-03-10' },
    { from: '2026-01-01' }, { to: '2026-02-01' }, { from: '2026-02-01', to: '2026-01-01' },
    { from: '2024-01-01', to: '2026-01-01' },
  ])('rejects invalid or unbounded insight windows %j', async (query) => {
    const { routes } = makeDeps();
    expect(await pick(routes, 'get', '/usage/rollup')(req({ query }))).toMatchObject({ status: 400 });
  });
  it('accepts a bounded UTC date window on every usage scope', async () => {
    const { routes } = makeDeps();
    for (const path of ['/usage/rollup', '/usage/ide/rollup', '/features/:featureId/usage/rollup']) {
      expect(await pick(routes, 'get', path)(req({ params: { featureId: 'f' },
        query: { from: '2026-01-01', to: '2026-02-01' } }))).toMatchObject({ status: 200 });
    }
  });
  it('serves the workspace rollup with the requested granularity', async () => {
    const { routes, calls } = makeDeps();
    const res = await pick(routes, 'get', '/usage/rollup')(req({ query: { granularity: 'week' } }));
    expect(res.status).toBe(200);
    expect((res.body as UsageRollup).scope).toBe('workspace');
    expect(calls).toContain('workspace:week');
  });

  it('keeps Agency in the per-provider breakdown when signed in with a Microsoft identity', async () => {
    const { routes } = makeDeps(true);
    const res = await pick(routes, 'get', '/usage/rollup')(req({ query: { granularity: 'week' } }));
    expect((res.body as UsageRollup).byProvider.map((p) => p.provider)).toEqual(['copilot', 'agency']);
  });

  it('strips Agency from the per-provider breakdown when not signed in', async () => {
    const { routes } = makeDeps(false);
    for (const path of ['/usage/rollup', '/usage/ide/rollup']) {
      const res = await pick(routes, 'get', path)(req());
      expect((res.body as UsageRollup).byProvider.map((p) => p.provider)).toEqual(['copilot']);
    }
    const feat = await pick(routes, 'get', '/features/:featureId/usage/rollup')(
      req({ params: { featureId: 'fX' } }),
    );
    expect((feat.body as UsageRollup).byProvider.map((p) => p.provider)).toEqual(['copilot']);
  });

  it('defaults an unknown granularity to month for the IDE rollup', async () => {
    const { routes, calls } = makeDeps();
    await pick(routes, 'get', '/usage/ide/rollup')(req({ query: { granularity: 'nope' } }));
    expect(calls).toContain('ide:month');
  });

  it('serves background AIC folded by activity within a validated window', async () => {
    const windows: unknown[] = [];
    const routes = createUsageRollupRoutes({
      rollups: {} as UsageRollupService, metaUsage: { listRecent: () => [] }, activityLimit: 25,
      microsoftSignedIn: () => true,
      operations: { ideOperations: (window) => { windows.push(window); return [
        { purpose: 'review', label: 'Review board · lens', agentId: null, operations: 2, billed: 1, nanoAiu: 7, inputTokens: 1, outputTokens: 2 },
      ]; } },
    });
    const handler = pick(routes, 'get', '/usage/ide/operations');
    const res = await handler(req({ query: { from: '2026-01-01', to: '2026-02-01' } }));
    expect(res).toMatchObject({ status: 200, body: { activities: [{ activity: 'Review board', unavailable: 1, nanoAiu: 7 }] } });
    expect(windows).toEqual([{ from: '2026-01-01', to: '2026-02-01' }]);
    expect(await handler(req({ query: { from: 'bad' } }))).toMatchObject({ status: 400 });
    expect(await pick(makeDeps().routes, 'get', '/usage/ide/operations')(req({ query: { from: '2026-01-01', to: '2026-02-01' } })))
      .toMatchObject({ status: 503 });
  });

  it('serves the IDE activity feed bounded by the configured limit', async () => {
    const { routes, calls, record } = makeDeps();
    const res = await pick(routes, 'get', '/usage/ide/activity')(req());
    expect(res.body).toEqual({ records: [record] });
    expect(calls).toContain('recent:25');
  });

  it('serves a feature rollup keyed by the path param', async () => {
    const { routes, calls } = makeDeps();
    const res = await pick(routes, 'get', '/features/:featureId/usage/rollup')(
      req({ params: { featureId: 'fX' }, query: { granularity: 'year' } }),
    );
    expect((res.body as UsageRollup).scope).toBe('feature');
    expect(calls).toContain('feature:fX:year');
  });
});
