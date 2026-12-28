import type { AgencyConfig } from '../provider/agency-adapter/config.js';
import type { CopilotConfig } from '../provider/copilot-adapter/config.js';
import type { MetaConfig } from './config.js';
import type { MetaRequest } from './meta-runner.js';
import type { MetaSettings } from './meta-settings.js';
import type { MetaPoolsStatus } from './pooled-meta-runner.js';

/**
 * Warm sessions a fan-out may plan for. With ACP it counts sessions that are
 * ready or warming and, unless resources or process slots keep the pool from
 * growing, the size the pool is restoring to — so a board started right after
 * idle release queues work for sessions that are coming instead of running
 * serially on the one session left warm.
 */
export function metaFanOutCapacity(transport: 'acp' | undefined, pool: {
  /** Ready (idle or busy) plus warming sessions, excluding retiring ones. */
  sessions: number;
  /** Size the pool is at or restoring to. */
  target: number;
  /** A capacity limit or process-slot shortage stops the pool from growing. */
  limited: boolean;
}, configuredSize: number, starting = false): number {
  if (transport !== 'acp' || starting) return configuredSize;
  return pool.limited ? pool.sessions : Math.max(pool.sessions, pool.target);
}

/**
 * How many warm sessions a bulk fan-out (the Review Board) may hold at once
 * without starving other AI work. It always leaves about a fifth of the pool
 * (at least one session) free, and gives up one more slot for every other
 * request currently waiting for a session. Width is re-read before each
 * dispatch, so the review slows down while the IDE is busy and speeds up
 * again when it is idle. Never below 1, so the review always progresses.
 */
export function yieldingFanOutWidth(capacity: number, waiting: number): number {
  if (capacity <= 1) return 1;
  const reserve = Math.max(1, Math.ceil(capacity / 5));
  return Math.max(1, capacity - reserve - Math.max(0, waiting));
}

export function warmPoolAvailability(input: {
  enabled: boolean;
  providerId: string;
  installed: boolean;
  selectionRequired: boolean;
  transport: 'acp' | undefined;
  warmProviderId: string | null;
  running: boolean;
  starting: boolean;
  failed: boolean;
}): NonNullable<MetaPoolsStatus['availability']> {
  const result = (state: NonNullable<MetaPoolsStatus['availability']>['state'], message: string) =>
    ({ state, providerId: input.providerId, message });
  if (input.selectionRequired) return { ...result('unavailable', 'No CLI is active, so metasessions cannot start. Choose a CLI to continue.'), selectionRequired: true };
  if (!input.installed) return result('unavailable', 'The selected CLI is not installed.');
  if (input.transport !== 'acp') return result('unavailable', 'This provider runs AI requests on demand; reusable warm sessions are not supported.');
  if (input.warmProviderId !== input.providerId) return result('unavailable', 'The warm executable does not match the selected CLI.');
  if (!input.enabled) return result('disabled', 'Warm sessions are turned off.');
  if (input.starting) return result('starting', 'Starting the warm pool.');
  if (input.running) return result('running', 'The warm pool is running.');
  if (input.failed) return result('failed', 'Warm startup failed. Check CLI readiness and MCP settings before restarting.');
  return result('unavailable', 'No warm pool is running. Restart after checking CLI readiness.');
}

interface WarmRoutePolicyDeps {
  settings: Pick<MetaSettings, 'get'>;
  warmProviderId: string | null;
  /** Tool-free workers can honor strict review turns, unlike tool-enabled workers. */
  noTools?: boolean;
  canSetModel?: boolean;
}

interface ConfiguredWarmRoutePolicyDeps {
  settings: Pick<MetaSettings, 'get'>;
  metaConfig: Pick<MetaConfig, 'warmPool'>;
  copilotConfig: Pick<CopilotConfig, 'executable'>;
  agencyConfig: Pick<AgencyConfig, 'executable'>;
  noTools?: boolean;
  canSetModel?: boolean;
}

interface WarmProviderIdentityDeps {
  warmExecutable: string;
  copilotExecutable: string;
  agencyExecutable: string;
}

/**
 * Match provider, scope, attachments and the worker's actual tool/model
 * capabilities. Tool-free review workers must never accept tool-required work.
 */
export function resolveWarmProviderIdentity(
  deps: WarmProviderIdentityDeps,
): string | null {
  const matchesCopilot = deps.warmExecutable === deps.copilotExecutable;
  const matchesAgency = deps.warmExecutable === deps.agencyExecutable;
  if (matchesCopilot === matchesAgency) return null;
  return matchesCopilot ? 'copilot' : 'agency';
}

export function configuredWarmExecutable(deps: ConfiguredWarmRoutePolicyDeps): string {
  const configured = deps.metaConfig.warmPool.executable;
  if (configured === 'copilot' || configured === 'auto') {
    return deps.settings.get().providerId === 'agency' ? deps.agencyConfig.executable : deps.copilotConfig.executable;
  }
  return configured === 'agency' ? deps.agencyConfig.executable : configured;
}

export function createConfiguredWarmRoutePolicy(
  deps: ConfiguredWarmRoutePolicyDeps,
): (request: MetaRequest) => boolean {
  const warmExecutable = configuredWarmExecutable(deps);
  return createWarmRoutePolicy({
    settings: deps.settings,
    noTools: deps.noTools,
    canSetModel: deps.canSetModel,
    warmProviderId: resolveWarmProviderIdentity({
      warmExecutable,
      copilotExecutable: deps.copilotConfig.executable,
      agencyExecutable: deps.agencyConfig.executable,
    }),
  });
}

export function createWarmRoutePolicy(
  deps: WarmRoutePolicyDeps,
): (request: MetaRequest) => boolean {
  return (request) => {
    if ((request.scope ?? 'internal') !== 'internal') {
      return false;
    }
    if ((deps.noTools ? !request.noTools && !request.toolsOptional : request.noTools && !request.toolsOptional) ||
        (request.attachments?.length ?? 0) > 0) {
      return false;
    }
    if (deps.warmProviderId === null) {
      return false;
    }
    const live = deps.settings.get();
    if (live.providerId !== deps.warmProviderId ||
        (request.providerId !== undefined && request.providerId !== deps.warmProviderId)) {
      return false;
    }
    const model = request.model ?? live.model;
    return deps.canSetModel === true || model === 'auto';
  };
}
