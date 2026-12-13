import { z } from 'zod';
import type { SessionRepo } from '../session/session-repo-port.js';
import type { TerminalPermissions } from '../terminal/terminal-permissions.js';
import type { ProviderExecutionPolicy } from '../provider/active-provider.js';
import type { Route } from './http-contract.js';
import { parseInput } from './request-validation.js';

const switchSchema = z.object({
  mode: z.enum(['standard', 'administrator']),
  confirmed: z.literal(true),
});

export function createTerminalPermissionRoutes(deps: {
  sessions: SessionRepo;
  permissions?: TerminalPermissions;
  executionPolicy?: ProviderExecutionPolicy;
}): Route[] {
  return [
    {
      method: 'get',
      path: '/sessions/:id/terminal-permission',
      handler: (req) => {
        if (!deps.sessions.get(req.params.id)) {
          return { status: 404, body: { error: { kind: 'not_found', message: 'Unknown session' } } };
        }
        return {
          status: 200,
          body: deps.permissions?.status(req.params.id) ?? {
            mode: 'standard', supported: false, reason: 'Session elevation is unavailable.',
            switching: false, needsConsent: false,
          },
        };
      },
    },
    {
      method: 'post',
      path: '/sessions/:id/terminal-permission',
      handler: async (req) => {
        const input = parseInput(switchSchema, req.body);
        const session = deps.sessions.get(req.params.id);
        if (!session) {
          return { status: 404, body: { error: { kind: 'not_found', message: 'Unknown session' } } };
        }
        if (!deps.permissions || session.scope === 'internal') {
          return { status: 409, body: { error: { kind: 'conflict', message: 'Only interactive user sessions can switch permissions.' } } };
        }
        const permit = deps.executionPolicy?.acquire(session.provider, {
          kind: 'terminal-permission', id: session.id, label: 'Changing session permissions',
        });
        try {
          return { status: 200, body: await deps.permissions.switch(session.id, input.mode, req.signal) };
        } finally {
          permit?.release();
        }
      },
    },
  ];
}
