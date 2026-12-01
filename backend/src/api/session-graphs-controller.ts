import { ValidationError } from '../kernel/error-types.js';
import type { SessionGraphsService } from '../session-graphs/session-graphs-contract.js';
import type { Route } from './http-contract.js';

export interface SessionGraphsControllerDeps {
  sessionGraphs: SessionGraphsService;
}

function field(body: unknown, name: string): string {
  const value = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : undefined;
  if (typeof value !== 'string' || !value) throw new ValidationError(`"${name}" is required.`);
  return value;
}

/** A session's Change graph (files) and Code graph (projects), with AI explanations per block. */
export function createSessionGraphsRoutes(deps: SessionGraphsControllerDeps): Route[] {
  const service = deps.sessionGraphs;
  return [
    {
      method: 'get',
      path: '/sessions/:sessionId/graphs/change',
      handler: async (req) => ({ status: 200, body: await service.changeGraph(req.params.sessionId) }),
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/graphs/change/explain',
      handler: async (req) => ({ status: 200, body: await service.explainChange(req.params.sessionId, field(req.body, 'path')) }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/graphs/code',
      handler: async (req) => ({ status: 200, body: await service.codeGraph(req.params.sessionId) }),
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/graphs/code/explain',
      handler: async (req) => ({ status: 200, body: await service.explainImpact(req.params.sessionId, field(req.body, 'projectId')) }),
    },
  ];
}
