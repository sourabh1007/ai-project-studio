import { describe, expect, it, vi } from 'vitest';
import { createIdeControlRoutes } from './ide-control-controller.js';
import type { IdeControlService } from '../ide-control/ide-control-service.js';
import type { HttpRequest, Route } from './http-contract.js';

function service(): IdeControlService {
  return {
    list: vi.fn(() => ({ enabled: true, capabilities: [] })),
    configure: vi.fn(() => ({ enabled: false, capabilities: [] })),
    run: vi.fn(async () => ({ status: 'done' as const, message: 'ok' })),
    acknowledge: vi.fn(),
    complete: vi.fn(),
    pending: vi.fn(() => []),
  };
}

function call(routes: Route[], signature: string, req: Partial<HttpRequest> = {}) {
  const route = routes.find((item) => `${item.method} ${item.path}` === signature)!;
  return route.handler({ params: {}, query: {}, headers: {}, body: undefined, ...req } as HttpRequest);
}

describe('ide control routes', () => {
  it('lists, configures and reports pending commands', async () => {
    const ide = service();
    const routes = createIdeControlRoutes({ ideControl: ide });
    expect(await call(routes, 'get /ide/capabilities')).toEqual({ status: 200, body: { enabled: true, capabilities: [] } });
    await call(routes, 'put /ide/capabilities', { body: { enabled: false, commands: { navigate: true }, approvals: { notify: false } } });
    expect(ide.configure).toHaveBeenCalledWith({ enabled: false, commands: { navigate: true }, approvals: { notify: false } });
    await call(routes, 'put /ide/capabilities', { body: null });
    expect(ide.configure).toHaveBeenLastCalledWith({ enabled: undefined, commands: undefined, approvals: undefined });
    expect(() => call(routes, 'put /ide/capabilities', { body: { enabled: 'yes' } })).toThrow('enabled must be true or false.');
    expect(() => call(routes, 'put /ide/capabilities', { body: { commands: { navigate: 'on' } } })).toThrow('commands must map');
    expect(() => call(routes, 'put /ide/capabilities', { body: { approvals: [] } })).toThrow('approvals must map');
    expect(await call(routes, 'get /ide/commands/pending')).toEqual({ status: 200, body: { commands: [] } });
  });

  it('runs console commands only with the control token and records acks and outcomes', async () => {
    const ide = service();
    const routes = createIdeControlRoutes({ ideControl: ide, controlToken: 'secret' });
    const body = { command: 'notify', args: { message: 'hi' } };
    await expect(call(routes, 'post /ide/commands', { body })).rejects.toThrow('Invalid Studio control token');
    await expect(call(routes, 'post /ide/commands', { body: { args: {} }, headers: { 'x-studio-control-token': 'secret' } }))
      .rejects.toThrow('A command name is required.');
    await expect(call(routes, 'post /ide/commands', { body: [], headers: { 'x-studio-control-token': 'secret' } }))
      .rejects.toThrow('A command name is required.');
    expect(await call(routes, 'post /ide/commands', { body, headers: { 'x-studio-control-token': 'secret' } }))
      .toEqual({ status: 200, body: { status: 'done', message: 'ok' } });
    expect(await createIdeControlRoutes({ ideControl: ide }).find((route) => route.path === '/ide/commands')!
      .handler({ params: {}, query: {}, headers: {}, body } as HttpRequest)).toMatchObject({ status: 200 });
    expect(await call(routes, 'post /ide/commands/:id/ack', { params: { id: 'c1' } })).toEqual({ status: 200, body: { ok: true } });
    expect(ide.acknowledge).toHaveBeenCalledWith('c1');
    const outcome = { status: 'done', message: 'Opened' };
    expect(await call(routes, 'post /ide/commands/:id/result', { params: { id: 'c1' }, body: outcome })).toEqual({ status: 200, body: { ok: true } });
    expect(ide.complete).toHaveBeenCalledWith('c1', outcome);
  });
});
