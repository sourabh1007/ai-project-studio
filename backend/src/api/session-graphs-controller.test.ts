import { describe, expect, it, vi } from 'vitest';
import { createSessionGraphsRoutes } from './session-graphs-controller.js';
import type { HttpRequest, Route } from './http-contract.js';
import type { SessionGraphsService } from '../session-graphs/session-graphs-contract.js';

function setup() {
  const service = {
    changeGraph: vi.fn(async () => ({ nodes: [] })),
    explainChange: vi.fn(async () => ({ path: 'a.cs', whatItDoes: [], whatChanged: [] })),
    codeGraph: vi.fn(async () => ({ projects: [] })),
    explainImpact: vi.fn(async () => ({ projectId: 'p', impact: [], risks: [], verify: [] })),
  };
  const routes = createSessionGraphsRoutes({ sessionGraphs: service as unknown as SessionGraphsService });
  const call = (method: string, path: string, req: Partial<HttpRequest> = {}) =>
    routes.find((route: Route) => route.method === method && route.path === path)!
      .handler({ params: { sessionId: 's1' }, query: {}, body: undefined, ...req });
  return { service, call };
}

describe('session graph routes', () => {
  it('serves both graphs and their explanations', async () => {
    const { service, call } = setup();
    expect(await call('get', '/sessions/:sessionId/graphs/change')).toEqual({ status: 200, body: { nodes: [] } });
    expect(await call('get', '/sessions/:sessionId/graphs/code')).toEqual({ status: 200, body: { projects: [] } });
    await call('post', '/sessions/:sessionId/graphs/change/explain', { body: { path: 'a.cs' } });
    await call('post', '/sessions/:sessionId/graphs/code/explain', { body: { projectId: 'p.csproj' } });
    expect(service.explainChange).toHaveBeenCalledWith('s1', 'a.cs');
    expect(service.explainImpact).toHaveBeenCalledWith('s1', 'p.csproj');
  });

  it('rejects explanations without a target', async () => {
    const { call } = setup();
    await expect(call('post', '/sessions/:sessionId/graphs/change/explain', { body: {} })).rejects.toThrow('"path" is required.');
    await expect(call('post', '/sessions/:sessionId/graphs/code/explain', { body: null })).rejects.toThrow('"projectId" is required.');
    await expect(call('post', '/sessions/:sessionId/graphs/code/explain', { body: { projectId: '' } })).rejects.toThrow('"projectId" is required.');
  });
});
