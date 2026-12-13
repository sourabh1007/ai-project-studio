import { describe, it, expect, vi } from 'vitest';
import { createTerminalRoutes } from './terminal-controller.js';
import { createProviderResolver } from '../provider/provider-resolver.js';
import { createProviderRegistry } from '../provider/provider-registry.js';
import { createSessionFactory } from '../session/session-factory.js';
import { createIdGenerator } from '../kernel/id-generator.js';
import { createClock } from '../kernel/clock.js';
import { sessionDefaults } from '../session/config.js';
import type { IAIProvider } from '../provider/provider-contract.js';
import type { Session } from '../session/session-contract.js';
import type { SessionRepo } from '../session/session-repo-port.js';
import type { HttpRequest, Route } from './http-contract.js';
import { ConflictError } from '../kernel/error-types.js';
import { createActiveProviderPolicy, type ProviderExecutionPolicy } from '../provider/active-provider.js';
const operations = {
  keyFrom: () => null,
  run: async (_request: unknown, execute: (commit: (write: () => unknown) => unknown) => Promise<unknown>) => {
    let result: unknown;
    await execute((write) => (result = write()));
    return result;
  },
} as never;

function provider(): IAIProvider {
  return {
    id: 'copilot',
    listModels: async () => [{ id: 'gpt-5.4', label: 'G' }],
    startSession: () => {
      throw new Error('unused');
    },
    buildInteractiveCommand: () => {
      throw new Error('unused');
    },
  };
}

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

function harness(ready = true, persisted?: Session | null, executionPolicy?: ProviderExecutionPolicy, bootstrapReady?: Promise<void>,
  validateGithubAccount?: (login: string) => Promise<void>) {
  const registry = createProviderRegistry();
  registry.register(provider());
  const resolver = createProviderResolver(registry, {
    defaultProvider: 'copilot',
    defaultModelByProvider: { copilot: 'auto' },
  });
  const factory = createSessionFactory({
    ids: createIdGenerator(() => 'sess-1'),
    clock: createClock(() => 0),
    config: sessionDefaults,
  });
  const saved: Session[] = [];
  const sessions = {
    save: (s: Session) => saved.push(s),
    get: () => (persisted === undefined ? null : persisted),
    listByFeature: () => [],
  } as unknown as SessionRepo;
  const routes = createTerminalRoutes({
    resolver,
    factory,
    sessions,
    config: sessionDefaults,
    bootstrap: {
      assertFeatureReady: async () => {
        await bootstrapReady;
        if (!ready) {
          throw new ConflictError('Repository context is stale');
        }
      },
    },
    executionPolicy,
    operations,
    validateGithubAccount,
  });
  return { routes, saved };
}

describe('terminal-controller', () => {
  it('pins the explicitly selected personal or enterprise account before persisting a session', async () => {
    const validate = vi.fn(async () => {});
    const h = harness(true, undefined, undefined, undefined, validate);
    const result = await pick(h.routes, 'post', '/features/:featureId/terminal-sessions')(
      req({ params: { featureId: 'feat-1' }, body: { githubAccount: 'work_company' } }),
    );
    expect(result.status).toBe(201);
    expect(validate).toHaveBeenCalledWith('work_company');
    expect(h.saved[0].githubAccount).toBe('work_company');
  });

  it('does not save a session if the selected account cannot be checked or was removed', async () => {
    const validate = vi.fn(async () => { throw new Error('Account signed out'); });
    const h = harness(true, undefined, undefined, undefined, validate);
    const create = pick(h.routes, 'post', '/features/:featureId/terminal-sessions');
    await expect(create(req({ params: { featureId: 'feat-1' }, body: { githubAccount: 'work_company' } })))
      .rejects.toThrow('Account signed out');
    expect(h.saved).toEqual([]);
    const unsupported = harness();
    await expect(pick(unsupported.routes, 'post', '/features/:featureId/terminal-sessions')(
      req({ params: { featureId: 'feat-1' }, body: { githubAccount: 'work_company' } }),
    )).rejects.toMatchObject({ kind: 'unavailable' });
    expect(unsupported.saved).toEqual([]);
  });

  it.each(['', '--user', 'name@example.com', 'user\nother', 'x'.repeat(101)])('rejects invalid account selectors (%s)', async (githubAccount) => {
    const h = harness();
    await expect(pick(h.routes, 'post', '/features/:featureId/terminal-sessions')(
      req({ params: { featureId: 'feat-1' }, body: { githubAccount } }),
    )).rejects.toMatchObject({ kind: 'validation' });
    expect(h.saved).toEqual([]);
  });

  const policy = () => createActiveProviderPolicy({
    enabledProviderIds: () => ['copilot', 'claude'],
    isEligible: () => true,
    initialProviderId: 'copilot',
    saveSelected: () => {},
  });

  it('pins selection while an interactive record is waiting for bootstrap', async () => {
    const executionPolicy = policy();
    let ready!: () => void;
    const bootstrap = new Promise<void>((resolve) => { ready = resolve; });
    const h = harness(true, undefined, executionPolicy, bootstrap);
    const pending = pick(h.routes, 'post', '/features/:featureId/terminal-sessions')(
      req({ params: { featureId: 'feat-1' }, body: {} }),
    );
    expect(() => executionPolicy.select('claude')).toThrow(ConflictError);
    ready();
    expect((await pending).status).toBe(201);
    expect(h.saved[0].provider).toBe('copilot');
    expect(executionPolicy.get().blockers).toEqual([]);
    expect(executionPolicy.select('claude').providerId).toBe('claude');
  });

  it('releases failed bootstrap preparation and rejects inactive requests before saving', async () => {
    const executionPolicy = policy();
    const h = harness(false, undefined, executionPolicy);
    const create = pick(h.routes, 'post', '/features/:featureId/terminal-sessions');
    await expect(create(req({ params: { featureId: 'feat-1' }, body: {} }))).rejects.toThrow(ConflictError);
    expect(executionPolicy.get().blockers).toEqual([]);
    await expect(create(req({
      params: { featureId: 'feat-1' }, body: { providerId: 'claude' },
    }))).rejects.toThrow(ConflictError);
    expect(h.saved).toEqual([]);
  });
  it('creates and persists an interactive session record (201)', async () => {
    const h = harness();
    const result = await pick(
      h.routes,
      'post',
      '/features/:featureId/terminal-sessions',
    )(req({ params: { featureId: 'feat-1' }, body: { model: 'gpt-5.4' } }));

    expect(result.status).toBe(201);
    const session = result.body as Session;
    expect(session.id).toBe('sess-1');
    expect(session.featureId).toBe('feat-1');
    expect(session.provider).toBe('copilot');
    expect(session.requestedModel).toBe('gpt-5.4');
    expect(session.status).toBe('created');
    expect(session.prompt).toBe('');
    expect(h.saved).toHaveLength(1);
  });

  it('returns the persisted row carrying the database-assigned ordinal', async () => {
    const persisted = {
      id: 'sess-1',
      featureId: 'feat-1',
      name: null,
      provider: 'copilot',
      requestedModel: 'gpt-5.4',
      resolvedModel: null,
      status: 'created',
      kind: 'dev',
      prompt: '',
      usageFilePath: 'u.jsonl',
      createdAt: '2025-01-01T00:00:00.000Z',
      startedAt: null,
      endedAt: null,
      exitCode: null,
      seq: 1021,
    } as Session;
    const h = harness(true, persisted);
    const result = await pick(
      h.routes,
      'post',
      '/features/:featureId/terminal-sessions',
    )(req({ params: { featureId: 'feat-1' }, body: { model: 'gpt-5.4' } }));

    expect((result.body as Session).seq).toBe(1021);
  });

  it('applies the default kind and resolves the default provider/model', async () => {
    const h = harness();
    const result = await pick(
      h.routes,
      'post',
      '/features/:featureId/terminal-sessions',
    )(req({ params: { featureId: 'feat-1' }, body: {} }));

    const session = result.body as Session;
    expect(session.kind).toBe(sessionDefaults.defaultKind);
    expect(session.requestedModel).toBe('auto');
  });

  it('honours an explicit kind', async () => {
    const h = harness(false);
    const result = await pick(
      h.routes,
      'post',
      '/features/:featureId/terminal-sessions',
    )(req({ params: { featureId: 'feat-1' }, body: { kind: 'meta' } }));

    expect((result.body as Session).kind).toBe('meta');
  });

  it('rejects dev session creation when repository context is not ready', async () => {
    const h = harness(false);
    await expect(
      pick(h.routes, 'post', '/features/:featureId/terminal-sessions')(
        req({ params: { featureId: 'feat-1' }, body: {} }),
      ),
    ).rejects.toMatchObject({ kind: 'conflict' });
    expect(h.saved).toEqual([]);
  });

  it('persists an optional preloaded task prompt', async () => {
    const h = harness();
    const result = await pick(
      h.routes,
      'post',
      '/features/:featureId/terminal-sessions',
    )(
      req({
        params: { featureId: 'feat-1' },
        body: { model: 'gpt-5.4', prompt: 'Fix the login bug' },
      }),
    );

    expect((result.body as Session).prompt).toBe('Fix the login bug');
    expect(h.saved[0]?.prompt).toBe('Fix the login bug');
  });

  it('rejects an empty preloaded prompt', async () => {
    const h = harness();
    await expect(
      pick(h.routes, 'post', '/features/:featureId/terminal-sessions')(
        req({ params: { featureId: 'feat-1' }, body: { prompt: '' } }),
      ),
    ).rejects.toMatchObject({ kind: 'validation' });
  });

  it('rejects an invalid model type', async () => {
    const h = harness();
    await expect(
      pick(h.routes, 'post', '/features/:featureId/terminal-sessions')(
        req({ params: { featureId: 'feat-1' }, body: { model: 123 } }),
      ),
    ).rejects.toMatchObject({ kind: 'validation' });
  });
});
