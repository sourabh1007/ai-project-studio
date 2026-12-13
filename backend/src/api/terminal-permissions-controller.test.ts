import { describe, expect, it, vi } from 'vitest';
import { createTerminalPermissionRoutes } from './terminal-permissions-controller.js';
import type { SessionRepo } from '../session/session-repo-port.js';
import type { TerminalPermissions } from '../terminal/terminal-permissions.js';
import type { HttpRequest } from './http-contract.js';
import { createActiveProviderPolicy, type ProviderExecutionPolicy } from '../provider/active-provider.js';

function harness(found = true, available = true, internal = false, executionPolicy?: ProviderExecutionPolicy) {
  const status = { mode: 'standard' as const, supported: true, reason: null, switching: false, needsConsent: false };
  const sessions = { get: vi.fn(() => found ? { id: 's1', provider: 'copilot', scope: internal ? 'internal' : 'user' } : null) } as unknown as SessionRepo;
  const permissions: TerminalPermissions = { status: vi.fn(() => status), switch: vi.fn(async () => status), dispose: vi.fn() };
  const routes = createTerminalPermissionRoutes({ sessions, permissions: available ? permissions : undefined, executionPolicy });
  const request = { params: { id: 's1' }, query: {}, body: { mode: 'administrator', confirmed: true } } as HttpRequest;
  return { permissions, routes, request, status };
}
describe('terminal permission routes', () => {
  it('reports the live permission and requires explicit confirmation to switch', async () => {
    const h = harness();
    expect(await h.routes[0].handler(h.request)).toEqual({ status: 200, body: h.status });
    expect(await h.routes[1].handler(h.request)).toEqual({ status: 200, body: h.status });
    expect(h.permissions.switch).toHaveBeenCalledWith('s1', 'administrator', undefined);
    for (const body of [{ mode: 'administrator' }, { mode: 'root', confirmed: true }, { mode: 'standard', confirmed: false }]) {
      await expect(h.routes[1].handler({ ...h.request, body })).rejects.toThrow();
    }
    await h.routes[1].handler({ ...h.request, body: { mode: 'standard', confirmed: true } });
    expect(h.permissions.switch).toHaveBeenLastCalledWith('s1', 'standard', undefined);
  });
  it('rejects unknown sessions for both read and write', async () => {
    const h = harness(false);
    for (const route of h.routes) expect((await route.handler(h.request)).status).toBe(404);
    expect(h.permissions.switch).not.toHaveBeenCalled();
  });
  it('reports unavailable hosts without pretending they can elevate', async () => {
    const h = harness(true, false);
    expect((await h.routes[0].handler(h.request)).body).toMatchObject({ supported: false, mode: 'standard' });
    expect((await h.routes[1].handler(h.request)).status).toBe(409);
  });
  it('does not elevate internal automation sessions', async () => {
    const h = harness(true, true, true);
    expect((await h.routes[1].handler(h.request)).status).toBe(409);
    expect(h.permissions.switch).not.toHaveBeenCalled();
  });

  it.each([null, 'agency'])('rejects permission changes before UAC when the session provider is inactive (%s)', async (initialProviderId) => {
    const policy = createActiveProviderPolicy({
      enabledProviderIds: () => ['copilot', 'agency'], isEligible: () => true,
      initialProviderId, saveSelected: vi.fn(),
    });
    const h = harness(true, true, false, policy);
    await expect(h.routes[1].handler(h.request)).rejects.toMatchObject({
      details: { code: initialProviderId === null ? 'provider_selection_required' : 'provider_inactive' },
    });
    expect(h.permissions.switch).not.toHaveBeenCalled();
    expect(policy.get().blockers).toEqual([]);
  });

  it('holds provider admission through permission preparation and releases it after success or failure', async () => {
    const policy = createActiveProviderPolicy({
      enabledProviderIds: () => ['copilot', 'agency'], isEligible: () => true,
      initialProviderId: 'copilot', saveSelected: vi.fn(),
    });
    const h = harness(true, true, false, policy);
    let approve!: (value: typeof h.status) => void;
    vi.mocked(h.permissions.switch).mockImplementationOnce(() => new Promise((resolve) => { approve = resolve; }));
    const switching = h.routes[1].handler(h.request);
    expect(policy.get().blockers).toEqual([{
      kind: 'terminal-permission', id: 's1', label: 'Changing session permissions',
    }]);
    expect(() => policy.select('agency')).toThrow('Stop all CLI work');
    approve(h.status);
    expect(await switching).toEqual({ status: 200, body: h.status });
    expect(policy.get().blockers).toEqual([]);

    vi.mocked(h.permissions.switch).mockRejectedValueOnce(new Error('UAC cancelled'));
    await expect(h.routes[1].handler(h.request)).rejects.toThrow('UAC cancelled');
    expect(policy.get().blockers).toEqual([]);
    expect(policy.select('agency').providerId).toBe('agency');
  });
});
