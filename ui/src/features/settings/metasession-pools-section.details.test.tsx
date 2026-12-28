import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { MetaHealth } from '../../lib/types.js';
import { resetMetasessionHealth } from '../../hooks/use-metasession-health.js';
import { MetasessionPoolsSection } from './metasession-pools-section.js';

afterEach(() => {
  cleanup();
  resetMetasessionHealth();
});

const session = (id: string, over: Record<string, unknown> = {}) => ({
  id, state: 'idle', served: 0, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [], ...over,
});
const pool = (over: Record<string, unknown> = {}) => ({
  size: 2, suggestedSize: 2, live: 2, idle: 2, busy: 0, ready: true, served: 0,
  sessions: [session('s1'), session('s2')], ...over,
});
const usage = { hours: 24, services: [], totals: { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 } };
const health = (over: Partial<MetaHealth> = {}): MetaHealth => ({
  state: 'degraded', since: 0, message: 'One session failed.', actions: ['retry'],
  activeSource: 'ide-token', pinnedSource: 'auto', rememberedSource: null, incidents: [], ...over,
});

function makeApi(overrides: Record<string, unknown> = {}) {
  return {
    getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 2 } } } }),
    getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool() }),
    getMetaSettings: vi.fn().mockResolvedValue({ providerId: 'copilot', model: 'auto', warmPoolEnabled: false }),
    getMetaModels: vi.fn().mockResolvedValue([{ id: 'auto', name: 'Auto', description: '', usageMultiplier: null, usageLabel: null, priceCategory: null, enabled: true }]),
    getMetaUsage: vi.fn().mockResolvedValue(usage),
    updateConfig: vi.fn().mockResolvedValue({}),
    resizeMetaPool: vi.fn().mockResolvedValue({}),
    recycleMetaSession: vi.fn().mockResolvedValue({}),
    stopMetaSession: vi.fn().mockResolvedValue({}),
    recoverMetaPool: vi.fn().mockResolvedValue({ enabled: true }),
    ...overrides,
  } as unknown as ApiClient & Record<string, ReturnType<typeof vi.fn>>;
}

function renderSection(api: ApiClient, embedded = false) {
  return render(<ApiProvider value={api}><MetasessionPoolsSection embedded={embedded} /></ApiProvider>);
}

async function openAdvanced() {
  const advanced = (await screen.findByText(/^Advanced:/)).closest('details')!;
  advanced.open = true;
  fireEvent(advanced, new Event('toggle'));
}

describe('Metasession details and controls', () => {
  it('recycles idle sessions, stops busy turns and reports failures', async () => {
    const busy = session('s2', {
      state: 'busy', served: 1, lastActiveAt: 500,
      history: [{ at: 1000, purpose: 'pr-review', inputTokens: 1, outputTokens: 2 }],
      live: { purpose: 'review-board', label: null, prompt: 'Current prompt', response: '', startedAt: 0 },
    });
    const api = makeApi({
      getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({ idle: 1, busy: 1, sessions: [session('s1'), busy] }) }),
      recycleMetaSession: vi.fn().mockRejectedValueOnce('nope').mockResolvedValue({}),
      stopMetaSession: vi.fn().mockRejectedValue(new Error('Stop refused')),
    });
    renderSection(api);
    fireEvent.click(await screen.findByLabelText(/^Metasession s1: Idle, 0 turns,/));
    let dialog = within(screen.getByRole('dialog', { name: 'Metasession s1' }));
    expect(dialog.getByText('Never leased yet')).toBeInTheDocument();
    expect(dialog.getByText(/No turns served yet/)).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Stop turn' })).toBeNull();
    const recycle = dialog.getByRole('button', { name: 'Recycle session' });
    expect(recycle).toHaveAttribute('title', 'Replace this session with a fresh one now');
    fireEvent.click(recycle);
    expect(recycle).toBeDisabled();
    expect(await dialog.findByText('nope')).toBeInTheDocument();
    expect(api.recycleMetaSession).toHaveBeenCalledOnce();
    fireEvent.click(dialog.getByRole('button', { name: /Usage history/ }));
    expect(dialog.queryByText(/No turns served yet/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByLabelText(/^Metasession s2: Busy, 1 turns,/));
    dialog = within(screen.getByRole('dialog', { name: 'Metasession s2' }));
    expect(dialog.getByText(/Waiting for the assistant to respond/)).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Recycle session' })).toHaveAttribute('title', 'Replace this session after its current turn');
    fireEvent.click(dialog.getByRole('button', { name: 'Stop turn' }));
    expect(await dialog.findByText('Stop refused')).toBeInTheDocument();
    const turn = dialog.getAllByRole('button', { expanded: false }).find((button) => button.classList.contains('metasession-history-row'))!;
    fireEvent.click(turn);
    expect(dialog.queryByText('Prompt')).toBeNull();
    expect(turn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(turn);
    expect(turn).toHaveAttribute('aria-expanded', 'false');
    const polls = vi.mocked(api.getMetaPools).mock.calls.length;
    fireEvent.click(dialog.getByRole('button', { name: 'Recycle session' }));
    await waitFor(() => expect(api.recycleMetaSession).toHaveBeenCalledWith('s2'));
    await waitFor(() => expect(vi.mocked(api.getMetaPools).mock.calls.length).toBeGreaterThan(polls));
  });

  it('shows the running command, its activity and streamed reply in the session console', async () => {
    const busy = session('s2', {
      state: 'busy', served: 1, lastActiveAt: 500,
      live: { purpose: 'review-board', label: 'Review lens · Security', prompt: 'Review this diff', response: 'Found 2 issues',
        activity: ['read_file src/a.ts', 'grep TODO'], startedAt: 0 },
    });
    renderSection(makeApi({ getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({ idle: 1, busy: 1, sessions: [session('s1'), busy] }) }) }));
    fireEvent.click(await screen.findByLabelText(/^Metasession s2: Busy, 1 turns,/));
    const console = within(screen.getByRole('region', { name: 'Metasession console' }));
    expect(console.getByText('Review lens · Security')).toBeInTheDocument();
    expect(console.getByText('Prompt sent (16 chars)')).toBeInTheDocument();
    expect(console.getByText('› read_file src/a.ts')).toBeInTheDocument();
    expect(console.getByText('Found 2 issues')).toBeInTheDocument();
    expect(console.getByRole('status').textContent).toMatch(/^Running · /);
    expect(console.getByLabelText('Prompt for this metasession')).toBeDisabled();
    const log = console.getByRole('log');
    fireEvent.scroll(log);
  });

  it('shows full lengths and a truncation note for a bounded live prompt and reply', async () => {
    const busy = session('s2', {
      state: 'busy', served: 1, lastActiveAt: 500,
      live: { purpose: 'review-board', prompt: 'Review this diff', promptChars: 30_000,
        response: 'Found 2 issues', responseChars: 50_000, startedAt: 0 },
    });
    renderSection(makeApi({ getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({ idle: 1, busy: 1, sessions: [session('s1'), busy] }) }) }));
    fireEvent.click(await screen.findByLabelText(/^Metasession s2: Busy, 1 turns,/));
    const console = within(screen.getByRole('region', { name: 'Metasession console' }));
    expect(console.getByText(`Prompt sent (${(30_000).toLocaleString()} chars)`)).toBeInTheDocument();
    expect(console.getByText('Showing the first 16 characters.')).toBeInTheDocument();
    expect(console.getByText(`Showing the last 14 of ${(50_000).toLocaleString()} characters.`)).toBeInTheDocument();
  });

  it('runs a prompt on an idle session from its console and shows the reply or the failure', async () => {
    let finish: (value: { text: string }) => void = () => undefined;
    const api = makeApi({
      promptMetaSession: vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
        .mockRejectedValueOnce(new Error('Metasession s1 is not idle.'))
        .mockRejectedValueOnce('raw failure'),
    });
    renderSection(api);
    fireEvent.click(await screen.findByLabelText(/^Metasession s1: Idle, 0 turns,/));
    const console = within(screen.getByRole('region', { name: 'Metasession console' }));
    expect(console.getByText(/No command running/)).toBeInTheDocument();
    expect(console.getByRole('status')).toHaveTextContent('Idle · ready for a prompt');
    const input = console.getByLabelText('Prompt for this metasession');
    const sendButton = console.getByRole('button', { name: 'Send' });
    expect(sendButton).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(api.promptMetaSession).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'What is 2+2?' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.promptMetaSession).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(api.promptMetaSession).toHaveBeenCalledWith('s1', 'What is 2+2?');
    expect(await console.findByText('Sending…')).toBeInTheDocument();
    expect(console.getByText('What is 2+2?')).toBeInTheDocument();
    await act(async () => finish({ text: '4' }));
    expect(await console.findByText('4')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'again' } });
    fireEvent.click(sendButton);
    expect(await console.findByText('Metasession s1 is not idle.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'third' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(await console.findByText('raw failure')).toBeInTheDocument();
  });

  it('explains when the console is unavailable while a session starts or retires', async () => {
    renderSection(makeApi({ getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({
      sessions: [session('s1', { state: 'warming' }), session('s2', { retiring: true })],
    }) }) }));
    const open = async (id: string, label: string, status: string) => {
      fireEvent.click(await screen.findByLabelText(new RegExp(`Metasession ${id}: ${label}`)));
      const console = within(screen.getByRole('region', { name: 'Metasession console' }));
      expect(console.getByRole('status')).toHaveTextContent(status);
      expect(console.getByLabelText('Prompt for this metasession')).toHaveAttribute('placeholder', 'Available when the session is idle');
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    await open('s1', 'Warming', 'Starting…');
    await open('s2', 'Idle', 'Retiring');
  });

  it('says when a session is being replaced instead of offering controls', async () => {
    renderSection(makeApi({ getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({ sessions: [session('s1', { retiring: true }), session('s2')] }) }) }));
    fireEvent.click(await screen.findByLabelText(/^Metasession s1: Idle, 0 turns,/));
    const dialog = within(screen.getByRole('dialog', { name: 'Metasession s1' }));
    expect(dialog.getByText('Being replaced — a fresh session takes its place.')).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Recycle session' })).toBeNull();
  });
});

describe('Metasession pool sizing', () => {
  it('applies the suggested size and previews which sessions retire on save', async () => {
    renderSection(makeApi({
      getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 3 } } } }),
      getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({
        size: 3, suggestedSize: 1, live: 3, idle: 3, sessions: [session('s1'), session('s2'), session('s3')],
        bootFailure: { sessionId: 's9', message: 'Timed out', at: 0, consecutive: 1, retryInMs: 500 },
      }) }),
    }));
    expect(await screen.findByRole('alert')).toHaveTextContent('s9 failed to startTimed out · retry in 1s');
    fireEvent.click(screen.getByRole('button', { name: 'Use suggested size 1' }));
    expect(screen.getByRole('status', { name: 'Agent sessions target' })).toHaveTextContent('1');
    expect(document.querySelector('.mf-delta-shrink')).toHaveTextContent('-2');
    expect(document.querySelectorAll('.mf-slot.is-surplus')).toHaveLength(2);
    const surplus = screen.getByLabelText(/^Metasession s3: .*, retires on save\. View details$/);
    expect(surplus).toHaveClass('is-surplus');
    fireEvent.focus(surplus);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Above the new target: retires when you save.');
    fireEvent.blur(surplus);
    const shrink = document.querySelector<HTMLElement>('.mf-delta-shrink')!;
    fireEvent.focus(shrink);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('2 sessions will retire when you save.');
  });

  it('shows the pool growing toward a saved size', async () => {
    renderSection(makeApi({
      getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({ idle: 1, sessions: [session('s1'), session('s2', { state: 'warming' })] }) }),
    }));
    expect(await screen.findByRole('status', { name: 'Starting sessions up to 2' })).toBeInTheDocument();
  });

  it('shows the pool shrinking and animates a retired session out', async () => {
    const getMetaPools = vi.fn()
      .mockResolvedValueOnce({ enabled: true, pool: pool({ size: 1, live: 2 }) })
      .mockResolvedValue({ enabled: true, pool: pool({ size: 1, live: 1, idle: 1, sessions: [session('s1')] }) });
    renderSection(makeApi({
      getConfig: vi.fn().mockResolvedValue({ current: { meta: { warmPool: { enabled: true, size: 1 } } } }),
      getMetaPools,
    }));
    expect(await screen.findByRole('status', { name: 'Retiring sessions down to 1' })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.mf-slot.is-exit')).not.toBeNull(), { timeout: 3000 });
    expect(document.querySelector('.mf-slot.is-exit')).toBeDisabled();
    await waitFor(() => expect(document.querySelector('.mf-slot.is-exit')).toBeNull(), { timeout: 2000 });
  });
});
describe('On-demand and stopped metasessions', () => {
  const entry = {
    id: 'meta:x', sessionId: null, kind: 'meta', transport: 'session', state: 'running', label: 'Summarize',
    purpose: null, featureId: null, featureName: null, projectName: null, operationId: null, provider: null, model: null,
  };

  it('shows a failed CLI start as a broken flow', async () => {
    renderSection(makeApi({
      getMetaPools: vi.fn().mockResolvedValue({ enabled: false, availability: { state: 'failed', providerId: 'copilot', message: 'Pool message.' } }),
      getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 0, pollMs: 60000, entries: [] }),
    }));
    expect(await screen.findByRole('alert')).toHaveTextContent('CLI failed to startPool message.');
    expect(screen.getByRole('group', { name: 'Copilot: failing' })).toBeInTheDocument();
  });

  it('shows unreported live details, retries failed debug reads and notices finished sessions', async () => {
    const getActiveSessions = vi.fn()
      .mockResolvedValueOnce({ sampledAt: 0, pollMs: 60000, entries: [entry] })
      .mockResolvedValueOnce({ sampledAt: 0, pollMs: 60000, entries: [entry] })
      .mockResolvedValue({ sampledAt: 0, pollMs: 60000, entries: [] });
    const getActiveSessionDebug = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ sampledAt: 0, entry, state: 'idle', activity: [], output: '', error: null, truncated: true });
    renderSection(makeApi({
      getMetaPools: vi.fn().mockResolvedValue({ enabled: false, availability: { state: 'unavailable', providerId: 'agency', message: 'On demand.' } }),
      getActiveSessions, getActiveSessionDebug,
    }));
    const chip = await screen.findByLabelText('Metasession Summarize: running. View live details');
    expect(chip).toHaveClass('mf-slot-busy');
    expect(chip).toHaveAttribute('title', 'meta:x · unknown provider · Summarize · running');
    fireEvent.click(chip);
    const dialog = within(screen.getByRole('dialog', { name: 'IDE metasession · Summarize' }));
    expect(dialog.getByText('Not reported / Not reported')).toBeInTheDocument();
    expect(dialog.getAllByText('Not associated')).toHaveLength(2);
    fireEvent.click(await dialog.findByRole('button', { name: 'Retry live details' }));
    expect(await dialog.findByText('Showing the retained activity/output tail.')).toBeInTheDocument();
    expect(dialog.getByText('No recorded activity.')).toBeInTheDocument();
    expect(dialog.getByText('No output available.')).toBeInTheDocument();
    expect(dialog.getByText('No longer active')).toBeInTheDocument();
  });

  it('offers to retry when active sessions cannot be read', async () => {
    const getActiveSessions = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ sampledAt: 0, pollMs: 60000, entries: [] });
    renderSection(makeApi({
      getMetaPools: vi.fn().mockResolvedValue({ enabled: false, availability: { state: 'disabled', providerId: 'copilot', message: 'Off.' } }),
      getActiveSessions,
    }));
    fireEvent.click(await screen.findByRole('button', { name: /Retry sessions/ }));
    await waitFor(() => expect(getActiveSessions).toHaveBeenCalledTimes(2));
  });
});

describe('Metasession model picker', () => {
  const catalog = [
    { id: 'gpt-x', name: 'GPT X', description: 'Fast model', usageMultiplier: 2, usageLabel: '2x', priceCategory: 'high', enabled: false },
    { id: 'auto', name: 'Auto', description: '', usageMultiplier: null, usageLabel: null, priceCategory: null, enabled: true },
  ];

  it('explains model costs, switches provider models and applies the choice', async () => {
    let finish!: (value: unknown) => void;
    const updateMetaSettings = vi.fn()
      .mockRejectedValueOnce(new Error('refused'))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const api = makeApi({
      getMetaSettings: vi.fn().mockResolvedValue({ providerId: 'copilot', model: 'gpt-x', warmPoolEnabled: true }),
      getMetaModels: vi.fn().mockResolvedValue(catalog),
      listProviders: vi.fn().mockResolvedValue([{ id: 'copilot', installed: true }, { id: 'claude', installed: true }, { id: 'agency', installed: false }]),
      listModels: vi.fn().mockResolvedValue([{ id: 'auto', label: 'Auto' }, { id: 'opus', label: 'Opus' }]),
      updateMetaSettings,
    });
    renderSection(api);
    await openAdvanced();
    const model = await screen.findByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(model).toHaveValue('gpt-x'));
    expect(screen.getByRole('option', { name: 'GPT X · 2x · high · unavailable' })).toBeInTheDocument();
    expect(screen.getByText('Fast model')).toBeInTheDocument();
    expect(screen.getByText('2x premium requests')).toBeInTheDocument();
    expect(screen.getByText('High cost')).toBeInTheDocument();
    expect(screen.getByText('Not available on your plan')).toBeInTheDocument();
    expect(screen.getByText(/Warm pools run the CLI default model/)).toBeInTheDocument();
    fireEvent.change(model, { target: { value: 'auto' } });
    expect(screen.getByText('Agency picks the best model per turn')).toBeInTheDocument();
    expect(screen.queryByText(/Warm pools run the CLI default model/)).toBeNull();
    const provider = screen.getByRole('combobox', { name: 'Provider' });
    expect(within(provider).queryByRole('option', { name: 'Agency' })).toBeNull();
    fireEvent.change(provider, { target: { value: 'claude' } });
    await waitFor(() => expect(api.listModels).toHaveBeenCalledWith('claude'));
    fireEvent.change(model, { target: { value: 'opus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply model' }));
    expect(await screen.findByText('Could not update the AI model. Try again.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply model' }));
    expect(await screen.findByText(/Applying…/)).toBeInTheDocument();
    await act(async () => finish({ providerId: 'claude', model: 'opus', warmPoolEnabled: false }));
    expect(screen.getByText('Saved — applied to new metasessions.')).toBeInTheDocument();
    expect(updateMetaSettings).toHaveBeenLastCalledWith({ providerId: 'claude', model: 'opus' });
  });

  it('retries model settings that failed to load and ignores answers after closing', async () => {
    const getMetaSettings = vi.fn().mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValue({ providerId: 'copilot', model: 'auto', warmPoolEnabled: false });
    renderSection(makeApi({ getMetaSettings }));
    await openAdvanced();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Apply model' })).toBeDisabled();
    cleanup();

    let settings!: (value: unknown) => void;
    let models!: (value: unknown) => void;
    const late = makeApi({
      getMetaSettings: vi.fn(() => new Promise((resolve) => { settings = resolve; })),
      getMetaModels: vi.fn(() => new Promise((resolve) => { models = resolve; })),
    });
    const view = renderSection(late);
    await openAdvanced();
    await waitFor(() => expect(late.getMetaModels).toHaveBeenCalled());
    view.unmount();
    await act(async () => {
      settings({ providerId: 'copilot', model: 'auto', warmPoolEnabled: false });
      models(catalog);
    });
  });
});

describe('Metasession pools section states', () => {
  it('reports failed configuration and pool reads, including reasonless failures', async () => {
    renderSection(makeApi({ getConfig: vi.fn().mockRejectedValue(new Error('config offline')), getMetaPools: vi.fn().mockRejectedValue(null) }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /: failing$/ })).toBeNull();
    cleanup();
    const getMetaPools = vi.fn().mockRejectedValueOnce(null).mockResolvedValue({ enabled: true, pool: pool() });
    renderSection(makeApi({ getMetaPools }));
    const fault = (await screen.findByText('Live status unavailable')).closest('li')!;
    expect(fault).toHaveAttribute('role', 'alert');
    fireEvent.click(within(fault).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Live status unavailable')).toBeNull());
  });

  it.each([new Error('Config locked'), 'disk full'])('reports a failed save (%s)', async (failure) => {
    renderSection(makeApi({ updateConfig: vi.fn().mockRejectedValue(failure) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(String(failure instanceof Error ? failure.message : failure))).toBeInTheDocument();
  });

  it('fixes health from the fault list and shows the full health panel under Advanced when embedded', async () => {
    const api = makeApi({
      getMetaPools: vi.fn().mockResolvedValue({ enabled: true, pool: pool({ ready: false }), health: health(), availability: { state: 'running', providerId: 'copilot', message: '' } }),
    });
    renderSection(api, true);
    const fault = (await screen.findByText('Degraded')).closest('li')!;
    expect(fault).toHaveTextContent('One session failed.');
    fireEvent.click(within(fault).getByRole('button', { name: 'Retry now' }));
    await waitFor(() => expect(api.recoverMetaPool).toHaveBeenCalledOnce());
    await waitFor(() => expect(vi.mocked(api.getMetaPools).mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByLabelText('Credential')).toBeNull();
    await openAdvanced();
    expect(await screen.findByLabelText('Credential')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Memory per session (MB)' })).toBeInTheDocument();
  });
});

describe('Metasession pool edge cases', () => {
  it('closes session details when the session leaves the pool', async () => {
    const getMetaPools = vi.fn().mockResolvedValueOnce({ enabled: true, pool: pool() })
      .mockResolvedValue({ enabled: true, pool: pool({ live: 1, idle: 1, size: 2, sessions: [session('s1'), session('s3', { state: 'warming' })] }) });
    renderSection(makeApi({ getMetaPools }));
    fireEvent.click(await screen.findByLabelText(/^Metasession s2: Idle, 0 turns,/));
    expect(screen.getByRole('dialog', { name: 'Metasession s2' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Metasession s2' })).toBeNull(), { timeout: 6000 });
  }, 10000);

  it('keeps trying to load the model catalog, tolerates missing provider lists and labels unknown price buckets', async () => {
    const getMetaModels = vi.fn().mockRejectedValueOnce(new Error('warming')).mockResolvedValueOnce([])
      .mockResolvedValue([{ id: 'odd', name: 'Odd', description: 'Odd', usageMultiplier: null, usageLabel: null, priceCategory: 'premium', enabled: true }]);
    const api = makeApi({
      getMetaSettings: vi.fn().mockResolvedValue({ model: 'odd', warmPoolEnabled: false }),
      getMetaModels,
      listProviders: vi.fn().mockRejectedValue(new Error('offline')),
      updateMetaSettings: vi.fn().mockResolvedValue({ providerId: 'copilot', model: 'auto', warmPoolEnabled: false }),
    });
    renderSection(api);
    await openAdvanced();
    expect(await screen.findByText('premium', { selector: '.metamodel-badge' }, { timeout: 6000 })).toBeInTheDocument();
    expect(getMetaModels).toHaveBeenCalledTimes(3);
    const provider = screen.getByRole('combobox', { name: 'Provider' });
    fireEvent.change(provider, { target: { value: 'other' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'auto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply model' }));
    await waitFor(() => expect(api.updateMetaSettings).toHaveBeenCalledWith({ providerId: undefined, model: 'auto' }));
  }, 15000);

  it('reports a reasonless configuration failure and a configuration without a warm pool', async () => {
    renderSection(makeApi({ getConfig: vi.fn().mockRejectedValue(null) }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    cleanup();
    renderSection(makeApi({ getConfig: vi.fn().mockResolvedValue({ current: {} }) }));
    expect(await screen.findByText('Warm pool configuration is unavailable.')).toBeInTheDocument();
  });

  it('closes Advanced again and keeps the editor without a live pool chart', async () => {
    renderSection(makeApi({ getMetaPools: vi.fn().mockResolvedValue({ enabled: false }),
      getActiveSessions: vi.fn().mockResolvedValue({ sampledAt: 0, pollMs: 60000, entries: [] }) }), true);
    await openAdvanced();
    expect(await screen.findByText('Memory per session')).toBeInTheDocument();
    expect(screen.queryByText('Capacity trends')).toBeNull();
    const advanced = screen.getByText(/^Advanced:/).closest('details')!;
    advanced.open = false;
    fireEvent(advanced, new Event('toggle'));
    expect(screen.queryByText('Memory per session')).toBeNull();
  });
});