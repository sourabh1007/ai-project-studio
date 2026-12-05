import { describe, expect, it, vi } from 'vitest';
import { createIdeControlService, type IdeControlServiceDeps } from './ide-control-service.js';
import { IDE_CAPABILITIES } from './ide-capabilities.js';
import { ideControlDefaults, type IdeControlConfig } from './config.js';
import type { IdeCommandEvent } from './ide-control-contract.js';

function harness(overrides: Partial<IdeControlConfig> = {}) {
  let settings: IdeControlConfig = { ...ideControlDefaults, ...overrides };
  const events: IdeCommandEvent[] = [];
  const timers: { callback: () => void; ms: number; cancelled: boolean }[] = [];
  const logger = { info: vi.fn(), warn: vi.fn() };
  let id = 0;
  const deps: IdeControlServiceDeps = {
    capabilities: IDE_CAPABILITIES,
    settings: () => settings,
    saveSettings: (patch) => { settings = { ...settings, ...patch }; },
    publish: (event) => events.push(event),
    context: async (sessionId) => (sessionId === 's1'
      ? { sessionId, label: 'Deck', status: 'running', cwd: 'C:/repo', feature: null, files: ['C:/deck.html'] } : null),
    newId: () => `c${++id}`,
    now: () => new Date('2026-12-05T00:00:00Z'),
    setTimer: (callback, ms) => {
      const timer = { callback, ms, cancelled: false };
      timers.push(timer);
      return { cancel: () => { timer.cancelled = true; } };
    },
    logger,
  };
  const fire = () => timers.filter((timer) => !timer.cancelled).at(-1)!.callback();
  return { service: createIdeControlService(deps), events, timers, fire, logger, settings: () => settings };
}

describe('ide control service', () => {
  it('lists capabilities with their switches and approval rules', () => {
    const { service } = harness({ disabledCommands: ['navigate'] });
    const list = service.list();
    expect(list.enabled).toBe(true);
    expect(list.capabilities.find((item) => item.id === 'navigate')).toMatchObject({ enabled: false, requiresApproval: false });
    expect(list.capabilities.find((item) => item.id === 'start_review')).toMatchObject({ enabled: true, requiresApproval: true });
  });

  it('switches capabilities, approvals and the master switch', () => {
    const h = harness();
    h.service.configure({ commands: { navigate: false, notify: true }, approvals: { open_url: true, start_review: false } });
    expect(h.settings().disabledCommands).toEqual(['navigate']);
    expect(h.settings().approvalCommands).toEqual(['create_planner_task', 'set_metasession_pool_size', 'open_url']);
    h.service.configure({ commands: { navigate: true } });
    expect(h.settings().disabledCommands).toEqual([]);
    expect(h.service.configure({ enabled: false }).enabled).toBe(false);
    expect(() => h.service.configure({ commands: { nope: true } })).toThrow('Unknown IDE capability');
    expect(() => h.service.configure({ approvals: { nope: true } })).toThrow('Unknown IDE capability');
  });

  it('refuses unknown, switched-off and invalid commands', async () => {
    const h = harness({ disabledCommands: ['navigate'] });
    await expect(h.service.run({ command: 'explode' })).rejects.toThrow('Unknown IDE capability: explode');
    expect(await h.service.run({ command: 'navigate', args: { view: 'usage' } }))
      .toEqual({ status: 'disabled', message: '"Switch page" is switched off in Settings › Console control.' });
    h.service.configure({ enabled: false });
    expect((await h.service.run({ command: 'notify', args: { message: 'x' } })).message).toContain('Console control of the IDE is switched off');
    h.service.configure({ enabled: true });
    await expect(h.service.run({ command: 'notify', args: [] as never })).rejects.toThrow('must be an object');
    await expect(h.service.run({ command: 'notify', args: {} })).rejects.toThrow('notify needs "message"');
    await expect(h.service.run({ command: 'notify', args: { message: 3 } })).rejects.toThrow('"message" must be a string');
    await expect(h.service.run({ command: 'notify', args: { message: 'x', level: 'loud' } })).rejects.toThrow('must be one of');
    expect(h.events).toEqual([]);
  });

  it('answers session context itself', async () => {
    const { service } = harness();
    expect(await service.run({ command: 'get_context', origin: { sessionId: 's1' } }))
      .toMatchObject({ status: 'done', data: { files: ['C:/deck.html'] } });
    await expect(service.run({ command: 'get_context' })).rejects.toThrow('needs the session');
    await expect(service.run({ command: 'get_context', origin: { sessionId: 'gone' } })).rejects.toThrow('no longer exists');
  });

  it('publishes a command and resolves with the IDE window outcome', async () => {
    const h = harness();
    const done = h.service.run({ command: 'open_file', args: { path: 'deck.html', popOut: true, mode: null }, origin: { sessionId: 's1' } });
    expect(h.events[0]).toMatchObject({ id: 'c1', command: 'open_file', title: 'Open a file', args: { path: 'deck.html', popOut: true },
      origin: { sessionId: 's1', featureId: null }, requiresApproval: false });
    expect(h.service.pending()).toHaveLength(1);
    h.service.acknowledge('c1');
    h.service.acknowledge('c1');
    expect(h.timers.map((timer) => timer.ms)).toEqual([ideControlDefaults.ackTimeoutMs, ideControlDefaults.responseTimeoutMs]);
    h.service.complete('c1', { status: 'done', message: 'Opened deck.html', data: { tab: 'file' } });
    expect(await done).toEqual({ status: 'done', message: 'Opened deck.html', data: { tab: 'file' } });
    expect(h.service.pending()).toEqual([]);
    h.service.complete('c1', { status: 'done', message: 'late' });
    h.service.acknowledge('missing');
    expect(h.logger.info).toHaveBeenCalledWith('IDE command finished', expect.objectContaining({ status: 'done' }));
    expect(() => h.service.complete('c1', { status: 'unavailable', message: 'x' })).toThrow('An outcome needs a status');
    expect(() => h.service.complete('c1', { status: 'done' } as never)).toThrow('An outcome needs a status');
  });

  it('reports a missing window, a slow window and an unanswered approval', async () => {
    const h = harness();
    const noWindow = h.service.run({ command: 'notify', args: { message: 'hi' } });
    h.fire();
    expect(await noWindow).toEqual({ status: 'unavailable', message: 'No IDE window is open to run this command.' });
    const slow = h.service.run({ command: 'notify', args: { message: 'hi' } });
    h.service.acknowledge('c2');
    h.fire();
    expect((await slow).message).toBe('The IDE did not finish the command in time.');
    const approval = h.service.run({ command: 'start_review' });
    h.service.acknowledge('c3');
    h.fire();
    expect((await approval).message).toBe('Nobody approved the command in the IDE in time.');
    const declined = h.service.run({ command: 'start_review' });
    h.service.complete('c4', { status: 'declined', message: 'No thanks', data: undefined });
    expect(await declined).toEqual({ status: 'declined', message: 'No thanks' });
    expect(h.logger.warn).toHaveBeenCalledWith('IDE command finished', expect.objectContaining({ status: 'declined' }));
  });
});
