import { NotFoundError, ValidationError } from '../kernel/error-types.js';
import type { Logger } from '../kernel/logger.js';
import type { IdeControlConfig } from './config.js';
import type {
  IdeCapability,
  IdeCapabilityDefinition,
  IdeCapabilityList,
  IdeCommandEvent,
  IdeCommandOutcome,
  IdeCommandRequest,
  IdeSessionContext,
} from './ide-control-contract.js';

export interface IdeControlServiceDeps {
  capabilities: readonly IdeCapabilityDefinition[];
  /** Live settings (defaults merged with the user's saved switches). */
  settings: () => IdeControlConfig;
  /** Persists a settings patch; switches apply immediately. */
  saveSettings: (patch: Partial<Pick<IdeControlConfig, 'enabled' | 'disabledCommands' | 'approvalCommands'>>) => void;
  publish: (event: IdeCommandEvent) => void;
  context: (sessionId: string) => Promise<IdeSessionContext | null>;
  newId: () => string;
  now: () => Date;
  setTimer: (callback: () => void, ms: number) => { cancel(): void };
  logger: Pick<Logger, 'info' | 'warn'>;
}

interface Pending {
  event: IdeCommandEvent;
  acknowledged: boolean;
  timer: { cancel(): void };
  resolve: (outcome: IdeCommandOutcome) => void;
}

export interface IdeControlService {
  list(): IdeCapabilityList;
  configure(patch: { enabled?: boolean; commands?: Record<string, boolean>; approvals?: Record<string, boolean> }): IdeCapabilityList;
  run(request: IdeCommandRequest): Promise<IdeCommandOutcome>;
  acknowledge(id: string): void;
  complete(id: string, outcome: IdeCommandOutcome): void;
  pending(): IdeCommandEvent[];
}

const OUTCOME_STATUSES = new Set(['done', 'declined', 'failed']);

function toggled(list: readonly string[], id: string, on: boolean): string[] {
  const rest = list.filter((item) => item !== id);
  return on ? [...rest, id] : rest;
}

/**
 * Lets console (CLI) sessions drive the IDE through named, individually
 * switchable capabilities. A command is validated, published to open IDE
 * windows, and resolved once a window reports the outcome — after the user
 * approves it when the capability requires that.
 */
export function createIdeControlService(deps: IdeControlServiceDeps): IdeControlService {
  const byId = new Map(deps.capabilities.map((capability) => [capability.id, capability]));
  const pending = new Map<string, Pending>();

  const describe = (definition: IdeCapabilityDefinition, settings: IdeControlConfig): IdeCapability => ({
    ...definition,
    enabled: !settings.disabledCommands.includes(definition.id),
    requiresApproval: settings.approvalCommands.includes(definition.id),
  });

  const list = (): IdeCapabilityList => {
    const settings = deps.settings();
    return { enabled: settings.enabled, capabilities: deps.capabilities.map((item) => describe(item, settings)) };
  };

  const validateArgs = (definition: IdeCapabilityDefinition, raw: unknown): Record<string, unknown> => {
    if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
      throw new ValidationError('Command arguments must be an object.');
    }
    const args = (raw ?? {}) as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const [name, param] of Object.entries(definition.params)) {
      const value = args[name];
      if (value === undefined || value === null || value === '') {
        if (param.required) throw new ValidationError(`${definition.id} needs "${name}": ${param.description}`);
        continue;
      }
      if (typeof value !== param.type) throw new ValidationError(`${definition.id}: "${name}" must be a ${param.type}.`);
      if (param.enum && !param.enum.includes(value as string)) {
        throw new ValidationError(`${definition.id}: "${name}" must be one of ${param.enum.join(', ')}.`);
      }
      clean[name] = value;
    }
    return clean;
  };

  const settle = (id: string, outcome: IdeCommandOutcome): void => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    entry.timer.cancel();
    const log = outcome.status === 'done' ? deps.logger.info : deps.logger.warn;
    log('IDE command finished', {
      id, command: entry.event.command, status: outcome.status, message: outcome.message,
      sessionId: entry.event.origin.sessionId ?? null,
    });
    entry.resolve(outcome);
  };

  return {
    list,
    configure(patch) {
      const settings = deps.settings();
      const next: Parameters<IdeControlServiceDeps['saveSettings']>[0] = {};
      if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
      let disabled = settings.disabledCommands;
      for (const [id, on] of Object.entries(patch.commands ?? {})) {
        if (!byId.has(id)) throw new NotFoundError(`Unknown IDE capability: ${id}`);
        disabled = toggled(disabled, id, !on);
      }
      let approvals = settings.approvalCommands;
      for (const [id, on] of Object.entries(patch.approvals ?? {})) {
        if (!byId.has(id)) throw new NotFoundError(`Unknown IDE capability: ${id}`);
        approvals = toggled(approvals, id, on);
      }
      if (patch.commands) next.disabledCommands = disabled;
      if (patch.approvals) next.approvalCommands = approvals;
      deps.saveSettings(next);
      deps.logger.info('IDE console control settings changed', { ...next });
      return list();
    },
    async run(request) {
      const definition = byId.get(request.command);
      if (!definition) {
        throw new NotFoundError(`Unknown IDE capability: ${request.command}. Known: ${[...byId.keys()].join(', ')}`);
      }
      const settings = deps.settings();
      const origin = { sessionId: request.origin?.sessionId ?? null, featureId: request.origin?.featureId ?? null };
      if (!settings.enabled || settings.disabledCommands.includes(definition.id)) {
        deps.logger.info('IDE command refused: switched off', { command: definition.id, sessionId: origin.sessionId });
        return {
          status: 'disabled',
          message: settings.enabled
            ? `"${definition.title}" is switched off in Settings › Console control.`
            : 'Console control of the IDE is switched off in Settings › Console control.',
        };
      }
      const args = validateArgs(definition, request.args);
      if (definition.backend) {
        if (!origin.sessionId) throw new ValidationError('get_context needs the session this console belongs to.');
        const context = await deps.context(origin.sessionId);
        if (!context) throw new NotFoundError('This session no longer exists.');
        return { status: 'done', message: 'Session context.', data: context };
      }
      const event: IdeCommandEvent = {
        id: deps.newId(), command: definition.id, title: definition.title, args, origin,
        requiresApproval: settings.approvalCommands.includes(definition.id),
        createdAt: deps.now().toISOString(),
      };
      deps.logger.info('IDE command requested', {
        id: event.id, command: event.command, args, sessionId: origin.sessionId, requiresApproval: event.requiresApproval,
      });
      return new Promise<IdeCommandOutcome>((resolve) => {
        // Replaced by the response deadline once a window acknowledges the command.
        const timer = deps.setTimer(() => settle(event.id, {
          status: 'unavailable', message: 'No IDE window is open to run this command.',
        }), settings.ackTimeoutMs);
        pending.set(event.id, { event, acknowledged: false, timer, resolve });
        deps.publish(event);
      });
    },
    acknowledge(id) {
      const entry = pending.get(id);
      if (!entry || entry.acknowledged) return;
      entry.acknowledged = true;
      entry.timer.cancel();
      entry.timer = deps.setTimer(() => settle(id, {
        status: 'unavailable', message: entry.event.requiresApproval
          ? 'Nobody approved the command in the IDE in time.' : 'The IDE did not finish the command in time.',
      }), deps.settings().responseTimeoutMs);
    },
    complete(id, outcome) {
      if (!OUTCOME_STATUSES.has(outcome?.status) || typeof outcome.message !== 'string') {
        throw new ValidationError('An outcome needs a status (done, declined or failed) and a message.');
      }
      settle(id, { status: outcome.status, message: outcome.message.slice(0, 2_000),
        ...(outcome.data === undefined ? {} : { data: outcome.data }) });
    },
    pending: () => [...pending.values()].map((entry) => entry.event),
  };
}
