import { describe, it, expect } from 'vitest';
import { agencyDefaults } from '../provider/agency-adapter/config.js';
import { copilotDefaults } from '../provider/copilot-adapter/config.js';
import { metaDefaults } from './config.js';
import {
  createConfiguredWarmRoutePolicy,
  createWarmRoutePolicy,
  resolveWarmProviderIdentity,
  warmPoolAvailability,
  metaFanOutCapacity,
  yieldingFanOutWidth,
  configuredWarmExecutable,
} from './warm-route-policy.js';
import type { MetaRequest } from './meta-runner.js';

describe('yielding review fan-out', () => {
  it('leaves about a fifth of the pool free and yields a slot per waiting request, never below 1', () => {
    expect(yieldingFanOutWidth(10, 0)).toBe(8);
    expect(yieldingFanOutWidth(10, 3)).toBe(5);
    expect(yieldingFanOutWidth(10, 50)).toBe(1);
    expect(yieldingFanOutWidth(10, -2)).toBe(8);
    expect(yieldingFanOutWidth(4, 0)).toBe(3);
    expect(yieldingFanOutWidth(2, 0)).toBe(1);
    expect(yieldingFanOutWidth(1, 5)).toBe(1);
    expect(yieldingFanOutWidth(0, 0)).toBe(1);
  });
});

const baseRequest: MetaRequest = {
  featureId: 'f1',
  prompt: 'hi',
};

const pool = (sessions: number, target = sessions, limited = false) => ({ sessions, target, limited });

it('uses configured on-demand capacity rather than the absence of reusable warm sessions', () => {
  expect(metaFanOutCapacity(undefined, pool(0), 10)).toBe(10);
  expect(metaFanOutCapacity('acp', pool(4), 10)).toBe(4);
  expect(metaFanOutCapacity('acp', pool(0), 10)).toBe(0);
});

it('queues full configured review fan-out during warm startup instead of locking a new review to one worker', () => {
  expect(metaFanOutCapacity('acp', pool(0), 10, true)).toBe(10);
  expect(metaFanOutCapacity('acp', pool(1), 10, true)).toBe(10);
});

it('plans for the size a released pool is restoring to unless resources stop it from growing', () => {
  // One worker left warm after idle release, restoring to five.
  expect(metaFanOutCapacity('acp', pool(1, 5), 5)).toBe(5);
  expect(metaFanOutCapacity('acp', pool(2, 5, true), 5)).toBe(2);
  expect(metaFanOutCapacity('acp', pool(3, 2), 5)).toBe(3);
});

describe('warmPoolAvailability', () => {
  const base = { enabled: true, providerId: 'copilot', installed: true, selectionRequired: false,
    transport: 'acp' as const, warmProviderId: 'copilot', running: false, starting: false, failed: false };

  it.each([
    [{ selectionRequired: true }, 'unavailable', 'Choose a CLI'],
    [{ installed: false }, 'unavailable', 'not installed'],
    [{ providerId: 'agency', transport: undefined }, 'unavailable', 'on demand'],
    [{ warmProviderId: null }, 'unavailable', 'does not match'],
    [{ enabled: false }, 'disabled', 'turned off'],
    [{ running: true }, 'running', 'is running'],
    [{ failed: true }, 'failed', 'startup failed'],
    [{ starting: true }, 'starting', 'Starting'],
    [{ starting: true, running: true }, 'starting', 'Starting'],
    [{}, 'unavailable', 'No warm pool'],
  ] as const)('reports actual availability without changing provider or routing (%s)', (patch, state, message) => {
    const input = { ...base, ...patch };
    const result = warmPoolAvailability(input);
    expect(result).toMatchObject({ state, providerId: input.providerId });
    expect(result.message).toContain(message);
    expect(result.selectionRequired).toBe(input.selectionRequired ? true : undefined);
  });
});

describe('resolveWarmProviderIdentity', () => {
  it('identifies the warm ACP executable as Copilot only when the executable matches that provider uniquely', () => {
    expect(
      resolveWarmProviderIdentity({
        warmExecutable: 'copilot',
        copilotExecutable: 'copilot',
        agencyExecutable: 'agency',
      }),
    ).toBe('copilot');
    expect(
      resolveWarmProviderIdentity({
        warmExecutable: 'agency',
        copilotExecutable: 'copilot',
        agencyExecutable: 'agency',
      }),
    ).toBe('agency');
    expect(
      resolveWarmProviderIdentity({
        warmExecutable: 'copilot',
        copilotExecutable: 'copilot',
        agencyExecutable: 'copilot',
      }),
    ).toBeNull();
  });
});

describe('createWarmRoutePolicy', () => {
  it('routes strict tool-free Agency reviews and concrete models only through capable workers', () => {
    const supportsWarm = createWarmRoutePolicy({ settings: { get: () => ({ providerId: 'agency', model: 'named' }) },
      warmProviderId: 'agency', noTools: true, canSetModel: true });
    expect(supportsWarm({ ...baseRequest, noTools: true })).toBe(true);
    expect(supportsWarm({ ...baseRequest, toolsOptional: true })).toBe(true);
    expect(supportsWarm(baseRequest)).toBe(false);
    expect(supportsWarm({ ...baseRequest, noTools: true, providerId: 'copilot' })).toBe(false);
  });
  it('accepts only internal requests on the warm provider default model', () => {
    const supportsWarm = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      warmProviderId: 'copilot',
    });
    expect(supportsWarm(baseRequest)).toBe(true);
    // An explicit provider that matches the warm identity stays warm.
    expect(supportsWarm({ ...baseRequest, providerId: 'copilot' })).toBe(true);
  });

  it('fails closed when the warm provider identity is unknown', () => {
    const supportsWarm = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      warmProviderId: null,
    });
    expect(supportsWarm(baseRequest)).toBe(false);
  });

  it('rejects requests that require a concrete model, tools-off, attachments, or a non-internal scope', () => {
    const concreteModel = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'gpt-5' }) },
      warmProviderId: 'copilot',
    });
    expect(concreteModel({ ...baseRequest })).toBe(false);
    const autoModel = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      warmProviderId: 'copilot',
    });
    expect(autoModel({ ...baseRequest, model: 'gpt-5' })).toBe(false);
    expect(autoModel({ ...baseRequest, noTools: true })).toBe(false);
    expect(autoModel({ ...baseRequest, attachments: ['C:\\repo\\a.txt'] })).toBe(false);
    expect(autoModel({ ...baseRequest, scope: 'feature' })).toBe(false);
  });

  it('serves a tool-less request warm when the caller marked tools optional', () => {
    const supportsWarm = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      warmProviderId: 'copilot',
    });
    expect(supportsWarm({ ...baseRequest, noTools: true })).toBe(false);
    expect(
      supportsWarm({ ...baseRequest, noTools: true, toolsOptional: true }),
    ).toBe(true);
    // Tools being optional does not excuse a constraint warm cannot meet.
    expect(
      supportsWarm({
        ...baseRequest,
        noTools: true,
        toolsOptional: true,
        attachments: ['C:\\repo\\a.txt'],
      }),
    ).toBe(false);
  });

  it('does not route work through a different provider than the selected one', () => {
    const supportsWarm = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'agency', model: 'auto' }) },
      warmProviderId: 'copilot',
    });
    expect(supportsWarm(baseRequest)).toBe(false);
    expect(supportsWarm({ ...baseRequest, providerId: 'agency' })).toBe(false);
    const selectedCopilot = createWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      warmProviderId: 'copilot',
    });
    expect(selectedCopilot({ ...baseRequest, providerId: 'claude' })).toBe(false);
  });
});

describe('createConfiguredWarmRoutePolicy', () => {
  it('resolves provider aliases and supports strict warm review policy', () => {
    const deps = { settings: { get: () => ({ providerId: 'agency', model: 'named' }) },
      metaConfig: metaDefaults, copilotConfig: copilotDefaults, agencyConfig: agencyDefaults,
      noTools: true, canSetModel: true };
    for (const executable of ['auto', 'copilot', 'agency']) {
      const configured = { ...deps, metaConfig: { ...metaDefaults, warmPool: { ...metaDefaults.warmPool, executable } } };
      expect(configuredWarmExecutable(configured)).toBe(agencyDefaults.executable);
      expect(createConfiguredWarmRoutePolicy(configured)({ ...baseRequest, noTools: true })).toBe(true);
    }
  });
  it('routes the default warm executable through the selected Agency provider', () => {
    const supportsWarm = createConfiguredWarmRoutePolicy({
      settings: {
        get: () => ({
          providerId: metaDefaults.providerId,
          model: metaDefaults.model,
        }),
      },
      metaConfig: metaDefaults,
      copilotConfig: copilotDefaults,
      agencyConfig: agencyDefaults,
    });
    expect(supportsWarm(baseRequest)).toBe(true);
  });

  it('allows warm routing only after the live settings match the resolved warm executable identity', () => {
    const supportsWarm = createConfiguredWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      metaConfig: metaDefaults,
      copilotConfig: copilotDefaults,
      agencyConfig: agencyDefaults,
    });
    expect(supportsWarm(baseRequest)).toBe(true);
  });

  it('fails closed when the configured warm executable is not the known Copilot executable', () => {
    const supportsWarm = createConfiguredWarmRoutePolicy({
      settings: { get: () => ({ providerId: 'copilot', model: 'auto' }) },
      metaConfig: {
        ...metaDefaults,
        warmPool: { ...metaDefaults.warmPool, executable: 'C:\\tools\\custom-copilot.exe' },
      },
      copilotConfig: copilotDefaults,
      agencyConfig: agencyDefaults,
    });
    expect(supportsWarm(baseRequest)).toBe(false);
  });
});
