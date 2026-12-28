import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { MetasessionPoolsSection } from './metasession-pools-section.js';

afterEach(() => {
  cleanup();
  delete (window as unknown as { desktop?: unknown }).desktop;
});

const fixtureModels = {
  getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
  getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
};
const idle = (id: string) => ({ id, state: 'idle' as const, served: 0, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [] });
const agentTarget = () => screen.getByRole('status', { name: 'Agent sessions target' });
const ideTarget = () => screen.getByRole('status', { name: 'IDE sessions target' });

async function openAdvanced() {
  const advanced = (await screen.findByText(/^Advanced:/)).closest('details')!;
  advanced.open = true;
  fireEvent(advanced, new Event('toggle'));
}

it('shows on-demand Agency sessions in the agent lane with read-only live details', async () => {
  const entry = { id: 'meta:agency-live', sessionId: 'agency-live', kind: 'meta', transport: 'session',
    state: 'busy', label: 'Review change', purpose: 'review-board', featureId: 'f',
    featureName: 'Development', projectName: 'CosmosDB', operationId: 'op', provider: 'agency', model: 'auto' };
  const workspace = { ...entry, id: 'terminal', kind: 'session' };
  const debug = vi.fn().mockResolvedValue({ sampledAt: 1000, entry, state: 'running',
    activity: ['Reading captured review input'], output: 'Actual recorded output', error: null, truncated: false });
  const updateConfig = vi.fn().mockResolvedValue({});
  const resizeMetaPool = vi.fn();
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 10 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: false, availability: {
      state: 'unavailable', providerId: 'agency', message: 'This provider runs AI requests on demand; reusable warm sessions are not supported.',
    } }),
    ...fixtureModels,
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [entry, workspace] }),
    getActiveSessionDebug: debug, updateConfig, resizeMetaPool,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  const cli = await screen.findByRole('group', { name: 'Agency: off' });
  fireEvent.focus(cli);
  expect(await screen.findByRole('tooltip')).toHaveTextContent(/runs AI requests on demand/);
  fireEvent.blur(cli);
  await waitFor(() => expect(agentTarget()).toHaveTextContent('10'));
  const agentLane = screen.getByRole('group', { name: /^Agent pool: not running/ });
  const chip = await within(agentLane).findByLabelText('Metasession Review change: busy. View live details');
  expect(debug).not.toHaveBeenCalled();
  fireEvent.click(chip);
  const dialog = screen.getByRole('dialog', { name: 'IDE metasession · Review change' });
  expect(await within(dialog).findByText('Actual recorded output')).toBeVisible();
  expect(dialog).toHaveTextContent('CosmosDB');
  expect(debug).toHaveBeenCalledWith(entry.id, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Saved — settings retained.')).toBeVisible();
  expect(resizeMetaPool).not.toHaveBeenCalled();
  expect(updateConfig).toHaveBeenCalledOnce();
});

it('keeps a stopped pool cold with its saved targets and no spawned sessions', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: false, size: 100 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: false, availability: {
      state: 'disabled', providerId: 'copilot', message: 'Warm sessions are turned off.',
    } }),
    ...fixtureModels,
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [] }),
    updateConfig: vi.fn(), resizeMetaPool: vi.fn(),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByRole('heading', { name: 'Metasessions' })).toBeInTheDocument();
  await waitFor(() => expect(agentTarget()).toHaveTextContent('100'));
  expect(screen.getByRole('switch', { name: 'Keep metasessions warm' })).toHaveAttribute('aria-checked', 'false');
  expect(document.querySelector('.mf')).toHaveClass('is-cold');
  expect(screen.getByRole('button', { name: 'More agent sessions' })).toBeDisabled();
  expect(screen.getAllByRole('listitem', { name: /Not running/ }).length).toBeGreaterThan(0);
  expect(api.updateConfig).not.toHaveBeenCalled();
  expect(api.resizeMetaPool).not.toHaveBeenCalled();
});

it('reports a failed live resize without losing the requested target and permits retry', async () => {
  const resize = vi.fn().mockResolvedValue({});
  resize.mockRejectedValueOnce(new Error('native operation failed'));
  const config = vi.fn().mockResolvedValueOnce({
    current: { meta: { warmPool: { enabled: true, size: 2 } } },
  }).mockImplementation(() => new Promise(() => {}));
  const api: Partial<ApiClient> = {
    getConfig: config,
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      pool: { size: 2, suggestedSize: 2, live: 0, idle: 0, busy: 0, ready: false, served: 0, sessions: [] },
    }),
    ...fixtureModels,
    updateConfig: vi.fn().mockResolvedValue({}),
    resizeMetaPool: resize,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await waitFor(() => expect(agentTarget()).toHaveTextContent('2'));
  fireEvent.click(screen.getByRole('button', { name: 'Fewer agent sessions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/resizing the running pool failed/)).toBeInTheDocument();
  expect(screen.queryByText('Saved — applied live.')).toBeNull();
  expect(resize).toHaveBeenCalledWith(1, { reservedSize: 2, sessionMemoryMb: 400 });
  expect(config).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Saved — applied live.')).toBeInTheDocument();
  expect(resize).toHaveBeenLastCalledWith(1, { reservedSize: 2, sessionMemoryMb: 400 });
  expect(screen.queryByText(/resizing the running pool failed/)).toBeNull();
});

it('opens a live session with its own usage and availability charts, and the capacity chart under Advanced', async () => {
  const session = {
    id: 's1', state: 'busy', served: 1, startedAt: 1000, lastActiveAt: 2000,
    inputTokens: 120, outputTokens: 30,
    history: [{ at: 3000, purpose: 'review-board', label: 'Review code', inputTokens: 120, outputTokens: 30,
      prompt: 'Review this change', response: 'Recorded response' }],
    live: { purpose: 'review-board', label: 'Review next change', startedAt: 4000,
      prompt: 'Current prompt', response: 'Current response' },
  };
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 1 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true, pool: { size: 1, suggestedSize: 1, live: 1, idle: 0, busy: 1, ready: true, served: 1, sessions: [session] },
      history: { error: null, samples: [1000, 3000].map((at) => ({ at, provider: 'agency', model: null, busy: 1, idle: 0, warming: 0, processes: 1, queued: 0 })) },
    }),
    ...fixtureModels,
    getMetaUsage: vi.fn().mockResolvedValue({ hours: 24, services: [], totals: { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 } }),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const slot = await screen.findByLabelText(/^Metasession s1: Busy, 1 turns, /);
  expect(slot).toHaveTextContent('1');
  expect(slot).toHaveAttribute('aria-haspopup', 'dialog');
  expect(screen.queryByText('Capacity over time')).toBeNull();
  fireEvent.click(slot);
  const dialog = screen.getByRole('dialog', { name: 'Metasession s1' });
  expect(dialog).toHaveTextContent('Current prompt');
  expect(dialog).toHaveTextContent('Current response');
  expect(within(dialog).getByRole('img', { name: /Session token usage:.*maximum 150 tokens/ })).toBeInTheDocument();
  expect(within(dialog).getByRole('img', { name: /Session availability:/ })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByText('Review code', { selector: 'span' }));
  expect(dialog).toHaveTextContent('Recorded response');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await openAdvanced();
  expect(await screen.findByText('Capacity over time')).toBeInTheDocument();
});

it('keeps at least one agent session and saves the edited targets', async () => {
  const resize = vi.fn().mockResolvedValue({});
  const updateConfig = vi.fn().mockResolvedValue({});
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 2 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: true }),
    ...fixtureModels,
    updateConfig,
    resizeMetaPool: resize,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await waitFor(() => expect(agentTarget()).toHaveTextContent('2'));
  fireEvent.click(screen.getByRole('button', { name: 'Fewer agent sessions' }));
  expect(screen.getByRole('button', { name: 'Fewer agent sessions' })).toBeDisabled();
  for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByRole('button', { name: 'More agent sessions' }));
  expect(agentTarget()).toHaveTextContent('4');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Saved — applied live.')).toBeInTheDocument();
  expect(updateConfig).toHaveBeenCalledWith('meta', { warmPool: { enabled: true, size: 4, reservedSize: 2, sessionMemoryMb: 400 } });
  expect(resize).toHaveBeenCalledWith(4, { reservedSize: 2, sessionMemoryMb: 400 });
});

it('keeps a saved pool size after the config reloads', async () => {
  // The running config is a boot snapshot that never moves, so reading it
  // alone made a saved size snap back to the old value on reload.
  const running = { meta: { warmPool: { enabled: true, size: 2 } } };
  const getConfig = vi.fn()
    .mockResolvedValueOnce({ current: running, overrides: { meta: {} } })
    .mockResolvedValue({ current: running, overrides: { meta: { warmPool: { enabled: true, size: 7 } } } });
  const api: Partial<ApiClient> = {
    getConfig,
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true, pool: { size: 2, suggestedSize: 2, live: 2, idle: 2, busy: 0, ready: true, served: 0, sessions: [] },
    }),
    ...fixtureModels,
    updateConfig: vi.fn().mockResolvedValue({}),
    resizeMetaPool: vi.fn().mockResolvedValue({}),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await waitFor(() => expect(agentTarget()).toHaveTextContent('2'));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(getConfig).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(agentTarget()).toHaveTextContent('7'));
  expect(screen.getByText('Saved — applied live.')).toBeVisible();
});

it.each([false, true])('shows the process gate and capacity-blocked slots (closed=%s)', async (closed) => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 6 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      processAdmission: { processes: 8, warmProcesses: 4, queued: 2, closed, maxProcesses: 8, maxWarmProcesses: 4, maxQueued: 32 },
      pool: { size: 6, suggestedSize: 6, live: 1, idle: 1, busy: 0, ready: true, served: 0, waitingForCapacity: true, sessions: [idle('meta-1')] },
    }),
    ...fixtureModels,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const gate = await screen.findByRole('group', { name: /^Process gate: / });
  fireEvent.focus(gate);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('8 = CLI processes running now, out of 8 allowed');
  expect(screen.getByRole('tooltip')).toHaveTextContent('Waiting for a slot: 2 of 32 (one dot under the ring per waiting request)');
  fireEvent.blur(gate);
  expect(gate).toHaveClass(closed ? 'mf-tone-fail' : 'mf-tone-warn');
  await screen.findByLabelText(/^Metasession meta-1: /);
  expect(screen.getAllByLabelText(/Waiting for a process slot/)).toHaveLength(5);
  const faults = screen.getByRole('list', { name: 'Where metasessions are failing' });
  expect(faults).toHaveTextContent(closed ? 'Process admission closed' : 'Process limit reached');
  expect(faults).toHaveTextContent('Waiting for a process slot1/6 running');
});

it('shows why a metasession could not start, when it retries and what was replaced', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 2 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      pool: {
        size: 2, suggestedSize: 2, live: 1, idle: 1, busy: 0, ready: true, served: 0, sessions: [idle('s1')],
        bootFailure: { sessionId: 's7', message: 'ACP initialize timed out', at: 0, consecutive: 3, retryInMs: 4000 },
        lastRetirement: { sessionId: 's4', reason: '2 turns failed in a row: refused', at: Date.now() },
      },
    }),
    ...fixtureModels,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Agents7 failed to start ×3ACP initialize timed out · retry in 4s');
  expect(screen.getByText('s4 replaced').closest('li')).toHaveTextContent('2 turns failed in a row: refused');
  expect(screen.getByRole('group', { name: /^Agent pool/ })).toHaveClass('mf-tone-fail');
});

it('recovers from a failed live pool request with Retry', async () => {
  const getMetaPools = vi.fn()
    .mockRejectedValueOnce(new Error('Request timed out: /meta/pools'))
    .mockResolvedValue({ enabled: true, pool: { size: 1, suggestedSize: 1, live: 1, idle: 1, busy: 0, ready: true, served: 0, sessions: [idle('s1')] } });
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 1 } } } }),
    getMetaPools,
    ...fixtureModels,
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [] }),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByText('Live status unavailable')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByLabelText(/^Metasession s1: Idle/)).toBeInTheDocument();
  expect(screen.queryByText('Live status unavailable')).toBeNull();
  expect(getMetaPools).toHaveBeenCalledTimes(2);
});

it.each([false, 'reject'] as const)('reports a failed pool-settings restart (%s) without claiming it applied', async (failure) => {
  const relaunch = vi.fn(() => failure === 'reject'
    ? Promise.reject(new Error('private detail')) : Promise.resolve(false));
  (window as unknown as { desktop: unknown }).desktop = { relaunch };
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValueOnce({
      current: { meta: { warmPool: { enabled: false, size: 1 } } },
    }).mockImplementation(() => new Promise(() => {})),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: false }),
    ...fixtureModels,
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [] }),
    updateConfig: vi.fn().mockResolvedValue({}),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const power = await screen.findByRole('switch', { name: 'Keep metasessions warm' });
  await waitFor(() => expect(power).toBeEnabled());
  fireEvent.click(power);
  expect(power).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
  expect(await screen.findByText(/Restart not confirmed/)).toBeInTheDocument();
  expect(screen.queryByText('private detail')).toBeNull();
  expect(screen.getByRole('button', { name: 'Restart now' })).toBeEnabled();
});

it('restarts to apply when confirmed and saves without a restart button outside the desktop app', async () => {
  const relaunch = vi.fn().mockResolvedValue(true);
  (window as unknown as { desktop: unknown }).desktop = { relaunch };
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: false, size: 1 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: false }),
    ...fixtureModels,
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [] }),
    updateConfig: vi.fn().mockResolvedValue({}),
  };
  const view = render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  fireEvent.click(await screen.findByRole('switch', { name: 'Keep metasessions warm' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
  await waitFor(() => expect(relaunch).toHaveBeenCalledOnce());
  expect(screen.queryByText(/Restart not confirmed/)).toBeNull();
  view.unmount();
  delete (window as unknown as { desktop?: unknown }).desktop;
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  fireEvent.click(await screen.findByRole('switch', { name: 'Keep metasessions warm' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/Saved — restart to apply/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull();
});

it('renders the diagram without the page heading when embedded', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 2 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true, pool: { size: 2, suggestedSize: 2, live: 0, idle: 0, busy: 0, ready: false, served: 0, sessions: [] },
    }),
    ...fixtureModels,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  expect(await screen.findByRole('region', { name: 'Metasession live flow' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Metasessions' })).toBeNull();
});

it('draws the IDE, agent and other CLI lanes with their faults', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 3, reservedSize: 1 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      otherCli: { interactive: 2, headless: 1 },
      reserved: { size: 1, live: 1, idle: 0, busy: 1, ready: true, served: 4, lane: 'ide',
        sessions: [{ ...idle('ide1'), state: 'busy', live: { purpose: 'session-summary', prompt: 'p', response: 'r', startedAt: 0 } }] },
      pool: {
        size: 3, suggestedSize: 3, live: 1, idle: 1, busy: 0, ready: true, served: 0, lane: 'agent', held: true,
        sessions: [idle('s1')],
        capacityLimit: { kind: 'memory', reason: 'Only 900 MB free.', actions: ['Close other apps.'], since: 0 },
        lastRetirement: { sessionId: 's9', reason: 'old news', at: 0 },
      },
    }),
    ...fixtureModels,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const ide = await screen.findByRole('group', { name: 'IDE pool: 1 busy, 0 idle, 1 of 1 running' });
  expect(ide).toHaveClass('mf-tone-live');
  const agent = screen.getByRole('group', { name: /^Agent pool/ });
  expect(agent).toHaveClass('mf-tone-warn');
  await within(agent).findByLabelText(/^Metasession s1: /);
  expect(within(agent).getAllByLabelText(/Held back: not enough resources/)).toHaveLength(2);
  expect(screen.getByRole('group', { name: 'Other CLI: 2 interactive, 1 one-shot' })).toBeInTheDocument();
  const faults = screen.getByRole('list', { name: 'Where metasessions are failing' });
  expect(faults).toHaveTextContent('Held back by resourcesOnly 900 MB free. · Close other apps.');
  expect(faults).toHaveTextContent('Recovery is verifying sessions');
  expect(faults).not.toHaveTextContent('old news');
  fireEvent.click(within(ide).getByLabelText(/^Metasession ide1: Busy, 0 turns, /));
  expect(await screen.findByRole('dialog', { name: 'Metasession ide1' })).toBeInTheDocument();
});

it('saves the IDE pool and memory limits and applies them live', async () => {
  const resize = vi.fn().mockResolvedValue({});
  const updateConfig = vi.fn().mockResolvedValue({});
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 3, reservedSize: 1, sessionMemoryMb: 300 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: { size: 3, suggestedSize: 3, live: 0, idle: 0, busy: 0, ready: false, served: 0, sessions: [] } }),
    ...fixtureModels,
    getMetaUsage: vi.fn().mockResolvedValue({ hours: 24, services: [], totals: { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 } }),
    updateConfig,
    resizeMetaPool: resize,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await waitFor(() => expect(ideTarget()).toHaveTextContent('1'));
  for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: 'More IDE sessions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Fewer IDE sessions' }));
  expect(ideTarget()).toHaveTextContent('3');
  await openAdvanced();
  const memory = await screen.findByLabelText('Memory per session (MB)');
  expect(memory).toHaveValue('300');
  fireEvent.change(memory, { target: { value: '500' } });
  expect(screen.getByText('500 MB')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  // The running app has no IDE pool yet, so a reserve only appears after a restart.
  expect(await screen.findByText(/Saved — restart to apply/)).toBeInTheDocument();
  expect(updateConfig).toHaveBeenCalledWith('meta', { warmPool: { enabled: true, size: 3, reservedSize: 3, sessionMemoryMb: 500 } });
  expect(resize).toHaveBeenCalledWith(3, { reservedSize: 3, sessionMemoryMb: 500 });
});

it('offers to choose a CLI from the fault list and rechecks availability afterwards', async () => {
  const getMetaPools = vi.fn().mockResolvedValue({ enabled: true, availability: {
    state: 'unavailable', providerId: 'copilot', selectionRequired: true,
    message: 'No CLI is active, so metasessions cannot start. Choose a CLI to continue.',
  } });
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 2 } } } }),
    getMetaPools,
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([]),
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [] }),
    getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'copilot', selectionRequired: true, providers: [] }),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('No CLI selectedNo CLI is active');
  expect(screen.getByRole('group', { name: 'Copilot: failing' })).toBeInTheDocument();
  const calls = getMetaPools.mock.calls.length;
  fireEvent.click(within(alert).getByRole('button', { name: 'Choose CLI' }));
  const dialog = await screen.findByRole('dialog', { name: 'Choose active CLI' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose active CLI' })).toBeNull());
  await waitFor(() => expect(getMetaPools.mock.calls.length).toBeGreaterThan(calls));
});
