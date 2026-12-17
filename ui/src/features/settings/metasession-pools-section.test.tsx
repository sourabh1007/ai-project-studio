import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { MetasessionPoolsSection } from './metasession-pools-section.js';

afterEach(() => {
  cleanup();
  delete (window as unknown as { desktop?: unknown }).desktop;
});

it('keeps Agency dashboard visible with actual on-demand sessions and read-only live details', async () => {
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
    getMetaSettings: vi.fn().mockResolvedValue({ providerId: 'agency', model: 'auto' }),
    getMetaModels: vi.fn().mockResolvedValue([]),
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [entry, workspace] }),
    getActiveSessionDebug: debug, updateConfig, resizeMetaPool,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  expect(await screen.findByText('On demand')).toBeVisible();
  expect(screen.getByText(/saved parallel target controls review/)).toBeVisible();
  expect(screen.getByText('Agency', { selector: '.metapool-provider' })).toBeVisible();
  await waitFor(() => expect(screen.getAllByLabelText(/Metasession slot .*no live session/)).toHaveLength(10));
  expect(await screen.findByLabelText('Metasession Review change: busy. View live details')).toBeVisible();
  expect(debug).not.toHaveBeenCalled();
  expect(screen.queryByText('Save to start live')).toBeNull();
  expect(screen.queryByText('Starting…')).toBeNull();
  fireEvent.click(screen.getByLabelText('Metasession Review change: busy. View live details'));
  const dialog = screen.getByRole('dialog', { name: 'IDE metasession · Review change' });
  expect(await within(dialog).findByText('Actual recorded output')).toBeVisible();
  expect(dialog).toHaveTextContent('CosmosDB');
  expect(debug).toHaveBeenCalledWith(entry.id, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Saved — settings retained.')).toBeVisible();
  expect(screen.queryByText('Saved — applied live.')).toBeNull();
  expect(screen.queryByText('Starting…')).toBeNull();
  expect(resizeMetaPool).not.toHaveBeenCalled();
  expect(updateConfig).toHaveBeenCalledOnce();
});

it('keeps stopped warm capacity visible and bounds configured placeholders without spawning sessions', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: false, size: 100 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: false, availability: {
      state: 'disabled', providerId: 'copilot', message: 'Warm sessions are turned off.',
    } }),
    getMetaSettings: vi.fn().mockResolvedValue({ providerId: 'copilot', model: 'auto' }),
    getMetaModels: vi.fn().mockResolvedValue([]),
    getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 1000, pollMs: 3000, entries: [] }),
    updateConfig: vi.fn(), resizeMetaPool: vi.fn(),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByText('Off')).toBeVisible();
  await waitFor(() => expect(screen.getAllByLabelText(/Metasession slot .*no live session/)).toHaveLength(32));
  expect(screen.getByText('+68 configured slots')).toBeVisible();
  expect(api.updateConfig).not.toHaveBeenCalled();
  expect(api.resizeMetaPool).not.toHaveBeenCalled();
  await act(async () => {});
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
      pool: {
        size: 2, suggestedSize: 2, live: 0, idle: 0, busy: 0,
        ready: false, served: 0, sessions: [],
      },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
    updateConfig: vi.fn().mockResolvedValue({}),
    resizeMetaPool: resize,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await screen.findByDisplayValue('400');
  fireEvent.change(await screen.findByRole('spinbutton', { name: 'Agent pool maximum' }), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/resizing the running pool failed/)).toBeInTheDocument();
  expect(screen.queryByText('Saved — applied live.')).toBeNull();
  expect(resize).toHaveBeenCalledWith(1, { reservedSize: 2, sessionMemoryMb: 400 });
  expect(config).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Saved — applied live.')).toBeInTheDocument();
  await waitFor(() => expect(resize).toHaveBeenCalledTimes(2));
  expect(resize).toHaveBeenLastCalledWith(1, { reservedSize: 2, sessionMemoryMb: 400 });
  expect(screen.queryByText(/resizing the running pool failed/)).toBeNull();
});

it('restores colored session chips with live details, session-specific usage and availability charts, not a shared capacity metric', async () => {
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
      history: { error: null, samples: [{ at: 3000, provider: 'agency', model: null, queued: 0 }] },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const icon = await screen.findByLabelText('Metasession s1: Busy, 1 turns. View details');
  expect(icon).toHaveTextContent('s1');
  expect(icon).toHaveTextContent('1');
  expect(icon).toHaveAttribute('aria-haspopup', 'dialog');
  expect(screen.queryByText('Capacity trends')).toBeNull();
  fireEvent.click(icon);
  const dialog = screen.getByRole('dialog', { name: 'Metasession s1' });
  expect(dialog).toHaveTextContent('Current prompt');
  expect(dialog).toHaveTextContent('Current response');
  expect(within(dialog).getByRole('img', { name: /Session token usage:.*maximum 150 tokens/ })).toBeInTheDocument();
  expect(within(dialog).getByRole('img', { name: /Session availability:/ })).toBeInTheDocument();
  expect(dialog).toHaveTextContent('Busy is normal, not unhealthy');
  expect(within(dialog).queryByLabelText('Metric')).toBeNull();
  fireEvent.click(within(dialog).getByText('Review code', { selector: 'span' }));
  expect(dialog).toHaveTextContent('Review this change');
  expect(dialog).toHaveTextContent('Recorded response');
});

it('rejects a size below one without calling the backend', async () => {
  const resize = vi.fn().mockResolvedValue({});
  const updateConfig = vi.fn().mockResolvedValue({});
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({
      current: { meta: { warmPool: { enabled: true, size: 2 } } },
    }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: true }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
    updateConfig,
    resizeMetaPool: resize,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await screen.findByDisplayValue('400');
  fireEvent.change(await screen.findByRole('spinbutton', { name: 'Agent pool maximum' }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/whole size of at least 1/)).toBeInTheDocument();
  expect(updateConfig).not.toHaveBeenCalled();
  expect(resize).not.toHaveBeenCalled();
});

it('keeps a saved pool size after the config reloads', async () => {
  // The running config is a boot snapshot that never moves, so reading it
  // alone made a saved size snap back to the old value on reload while the
  // live pool had already been resized to the new one.
  const running = { meta: { warmPool: { enabled: true, size: 2 } } };
  const getConfig = vi.fn()
    .mockResolvedValueOnce({ current: running, overrides: { meta: {} } })
    .mockResolvedValue({
      current: running,
      overrides: { meta: { warmPool: { enabled: true, size: 7 } } },
    });
  const api: Partial<ApiClient> = {
    getConfig,
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      pool: {
        size: 2, suggestedSize: 2, live: 2, idle: 2, busy: 0,
        ready: true, served: 0, sessions: [],
      },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
    updateConfig: vi.fn().mockResolvedValue({}),
    resizeMetaPool: vi.fn().mockResolvedValue({}),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  await screen.findByDisplayValue('400');
  fireEvent.change(await screen.findByRole('spinbutton', { name: 'Agent pool maximum' }), { target: { value: '7' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(getConfig).toHaveBeenCalledTimes(2));
  expect(await screen.findByDisplayValue('7')).toBeInTheDocument();
  expect(await screen.findByRole('spinbutton', { name: 'Agent pool maximum' })).toHaveValue(7);
  expect(screen.getByText('Saved — applied live.')).toBeVisible();
});

it.each([false, true])('shows capacity-blocked targets and actual headless budgets (closed=%s)', async (closed) => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({
      current: { meta: { warmPool: { enabled: true, size: 6 } } },
    }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      processAdmission: { processes: 8, warmProcesses: 4, queued: 2, closed,
        maxProcesses: 8, maxWarmProcesses: 4, maxQueued: 32 },
      pool: {
        size: 6, suggestedSize: 6, live: 1, idle: 1, busy: 0,
        ready: true, served: 0, waitingForCapacity: true,
        sessions: [{ id: 'meta-1', state: 'idle', served: 0, startedAt: 0,
          lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [] }],
      },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByText(/Waiting for shared process capacity —/))
    .toHaveTextContent('1 of 6 ready, 0 warming');
  expect(screen.getByDisplayValue('6')).toBeInTheDocument();
  // The live session chip is animated in, so wait for it before counting the
  // ghost slots that make up the rest of the configured target.
  await screen.findByTitle(/^meta-1 · Idle/);
  expect(screen.getAllByRole('listitem')).toHaveLength(6);
  expect(screen.getAllByLabelText(/Waiting for shared process capacity/)).toHaveLength(5);
  expect(screen.getByText(/Headless process budget:/)).toHaveTextContent('8/8 processes, 4/4 warm; queue 2/32');
  expect(screen.queryByText(/Metasessions decreasing/)).toBeNull();
  expect(screen.getByText(/Headless process budget:/).textContent?.includes('Process admission is closed')).toBe(closed);
});

it('shows why a metasession could not start and when it retries', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 2 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      pool: {
        size: 2, suggestedSize: 2, live: 1, idle: 1, busy: 0, ready: true, served: 0,
        sessions: [{ id: 's1', state: 'idle', served: 0, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [] }],
        bootFailure: { sessionId: 's7', message: 'ACP initialize timed out', at: 0, consecutive: 3, retryInMs: 4000 },
        lastRetirement: { sessionId: 's4', reason: '2 turns failed in a row: refused', at: Date.now() },
      },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    's7 could not start (3 times in a row): ACP initialize timed out. Retrying in 4s; other sessions keep starting.');
  expect(screen.getByText(/s4 was replaced/)).toHaveTextContent('2 turns failed in a row: refused');
});

it('says when every metasession is being replaced', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 1 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      pool: {
        size: 1, suggestedSize: 1, live: 1, idle: 1, busy: 0, ready: true, served: 0,
        sessions: [{ id: 's1', state: 'idle', served: 0, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [] }],
        lastRetirement: { sessionId: '*', reason: 'Restarting with --reasoning-effort none', at: Date.now() },
      },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByText(/All sessions are being replaced/)).toHaveTextContent('Restarting with --reasoning-effort none');
});

it('surfaces a failed live pool request and recovers without misreporting that a saved pool needs saving', async () => {
  const pool = {
    size: 1, suggestedSize: 1, live: 1, idle: 1, busy: 0,
    ready: true, served: 0, sessions: [{ id: 's1', state: 'idle' as const, served: 0,
      startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [] }],
  };
  const getMetaPools = vi.fn()
    .mockRejectedValueOnce(new Error('Request timed out: /meta/pools'))
    .mockResolvedValue({ enabled: true, pool });
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({
      current: { meta: { warmPool: { enabled: true, size: 1 } } },
    }),
    getMetaPools,
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  expect(await screen.findByText('Live status unavailable')).toBeInTheDocument();
  expect(screen.queryByText('Save to start live')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Ready')).toBeInTheDocument();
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
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
    updateConfig: vi.fn().mockResolvedValue({}),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Keep metasessions warm' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
  expect(await screen.findByText(/Restart not confirmed/)).toBeInTheDocument();
  expect(screen.queryByText('private detail')).toBeNull();
  expect(screen.getByRole('button', { name: 'Restart now' })).toBeEnabled();
});

it('renders metasession controls without the page heading when embedded', async () => {
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({
      current: { meta: { warmPool: { enabled: true, size: 2 } } },
    }),
    getMetaPools: vi.fn().mockResolvedValue({
      enabled: true,
      pool: {
        size: 2, suggestedSize: 2, live: 0, idle: 0, busy: 0,
        ready: false, served: 0, sessions: [],
      },
    }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection embedded /></ApiProvider>);
  expect(screen.queryByRole('heading', { name: 'Metasessions' })).toBeNull();
  expect(await screen.findByText('Keep metasessions warm')).toBeInTheDocument();
  expect(screen.getByText(/Warm AI sessions kept ready/)).toBeInTheDocument();
});

it('groups sessions into colour-coded IDE, agent and other CLI lanes and explains resource limits', async () => {
  const idle = (id: string) => ({ id, state: 'idle' as const, served: 0, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [] });
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 3 } } } }),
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
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const ide = await screen.findByRole('region', { name: 'IDE pool' });
  expect(within(ide).getByRole('listitem')).toHaveTextContent('IDEide1Session summary0');
  const agent = screen.getByRole('region', { name: 'Agent pool' });
  expect(within(agent).getByRole('alert')).toHaveTextContent('Running 1 of 3: not enough resources to add more.');
  await within(agent).findByTitle(/^s1 · Idle/);
  expect(within(agent).getAllByLabelText(/Held back: not enough resources/)).toHaveLength(2);
  expect(screen.getByRole('region', { name: 'Other CLI' })).toHaveTextContent('2 interactive terminals1 one-shot run');
  expect(screen.getByText('Paused while recovery verifies sessions')).toBeInTheDocument();
  expect(screen.queryByText(/old news/)).toBeNull();
  fireEvent.click(within(ide).getByLabelText('Metasession ide1: Busy, 0 turns. View details'));
  expect(await screen.findByRole('dialog', { name: 'Metasession ide1' })).toBeInTheDocument();
});

it('saves the IDE pool and memory limits, applies them live and validates them', async () => {
  const resize = vi.fn().mockResolvedValue({});
  const updateConfig = vi.fn().mockResolvedValue({});
  const api: Partial<ApiClient> = {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 3, reservedSize: 1, sessionMemoryMb: 300 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: { size: 3, suggestedSize: 3, live: 0, idle: 0, busy: 0, ready: false, served: 0, sessions: [] } }),
    getMetaSettings: vi.fn().mockResolvedValue({ model: 'fixture' }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'fixture', name: 'Fixture' }]),
    updateConfig,
    resizeMetaPool: resize,
  };
  render(<ApiProvider value={api as ApiClient}><MetasessionPoolsSection /></ApiProvider>);
  const reserve = await screen.findByRole('spinbutton', { name: 'IDE pool sessions' });
  await waitFor(() => expect(reserve).toHaveValue(1));
  const memory = screen.getByRole('spinbutton', { name: 'Memory per session (MB)' });
  expect(memory).toHaveValue(300);
  fireEvent.change(reserve, { target: { value: '9' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/IDE pool sessions must be a whole number from 0 to 4/)).toBeInTheDocument();
  expect(updateConfig).not.toHaveBeenCalled();
  fireEvent.change(reserve, { target: { value: '3' } });
  fireEvent.change(memory, { target: { value: '500' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  // The running app has no IDE pool yet, so a reserve only appears after a restart.
  expect(await screen.findByText(/Saved — restart to apply/)).toBeInTheDocument();
  expect(updateConfig).toHaveBeenCalledWith('meta', { warmPool: { enabled: true, size: 3, reservedSize: 3, sessionMemoryMb: 500 } });
  expect(resize).toHaveBeenCalledWith(3, { reservedSize: 3, sessionMemoryMb: 500 });
});