import type { Route } from './http-contract.js';
import { ValidationError } from '../kernel/error-types.js';
import type { IdeControlService } from '../ide-control/ide-control-service.js';
import type { IdeCommandOutcome, IdeCommandRequest } from '../ide-control/ide-control-contract.js';

export interface IdeControlControllerDeps {
  ideControl: IdeControlService;
  controlToken?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function booleanMap(value: unknown, name: string): Record<string, boolean> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value) || Object.values(value).some((item) => typeof item !== 'boolean')) {
    throw new ValidationError(`${name} must map capability ids to true or false.`);
  }
  return value as Record<string, boolean>;
}

/**
 * Console control of the IDE. CLI sessions reach `POST /ide/commands` through
 * the Studio MCP server (guarded by the per-launch control token); IDE windows
 * acknowledge and complete commands and manage the on/off switches.
 */
export function createIdeControlRoutes(deps: IdeControlControllerDeps): Route[] {
  return [
    {
      method: 'get',
      path: '/ide/capabilities',
      handler: () => ({ status: 200, body: deps.ideControl.list() }),
    },
    {
      method: 'put',
      path: '/ide/capabilities',
      handler: (req) => {
        const body = isObject(req.body) ? req.body : {};
        if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
          throw new ValidationError('enabled must be true or false.');
        }
        return {
          status: 200,
          body: deps.ideControl.configure({
            enabled: body.enabled as boolean | undefined,
            commands: booleanMap(body.commands, 'commands'),
            approvals: booleanMap(body.approvals, 'approvals'),
          }),
        };
      },
    },
    {
      method: 'get',
      path: '/ide/commands/pending',
      handler: () => ({ status: 200, body: { commands: deps.ideControl.pending() } }),
    },
    {
      method: 'post',
      path: '/ide/commands',
      handler: async (req) => {
        if (deps.controlToken !== undefined && req.headers?.['x-studio-control-token'] !== deps.controlToken) {
          throw new ValidationError('Invalid Studio control token');
        }
        if (!isObject(req.body) || typeof req.body.command !== 'string') {
          throw new ValidationError('A command name is required.');
        }
        return { status: 200, body: await deps.ideControl.run(req.body as unknown as IdeCommandRequest) };
      },
    },
    {
      method: 'post',
      path: '/ide/commands/:id/ack',
      handler: (req) => {
        deps.ideControl.acknowledge(req.params.id);
        return { status: 200, body: { ok: true } };
      },
    },
    {
      method: 'post',
      path: '/ide/commands/:id/result',
      handler: (req) => {
        deps.ideControl.complete(req.params.id, req.body as IdeCommandOutcome);
        return { status: 200, body: { ok: true } };
      },
    },
  ];
}
