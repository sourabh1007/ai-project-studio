import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, createApiClient } from '../../lib/api.js';
import type { Session } from '../../lib/types.js';
import { NewSessionForm } from './new-session-form.js';
import { announceProvider } from '../../lib/provider-selection.js';

function mount(selectionRequired = false, unavailable = false) {
  const api = createApiClient();
  vi.spyOn(api, 'listGithubAccounts').mockResolvedValue([]);
  const bootstrap = vi.spyOn(api, 'getProviderBootstrap').mockResolvedValue({
    defaultProvider: 'copilot', selectionRequired,
    providers: [{ id: 'copilot', installed: true }, { id: 'claude', installed: true }],
  });
  if (unavailable) bootstrap.mockRejectedValue(new Error('CLI status unavailable'));
  const create = vi.spyOn(api, 'createTerminalSession').mockRejectedValue(new Error('Blocked by active CLI policy.'));
  render(<ApiProvider value={api}><NewSessionForm featureId="feature" onCreated={vi.fn()} onCancel={vi.fn()} /></ApiProvider>);
  return { api, bootstrap, create };
}

afterEach(cleanup);
describe('New session active CLI', () => {
  it('only allows the persisted active installed CLI and displays backend rejection', async () => {
    const h = mount();
    const open = screen.getByRole('button', { name: 'Open session' });
    await waitFor(() => expect(open).not.toBeDisabled());
    expect(screen.queryByRole('option', { name: 'Claude Code' })).toBeNull();
    fireEvent.click(open);
    expect(await screen.findByRole('alert')).toHaveTextContent('Blocked by active CLI policy.');
    expect(h.create).toHaveBeenCalledWith('feature', { providerId: 'copilot', kind: 'dev' }, { operationKey: expect.stringMatching(/^op-/) });
  });

  it('does not silently choose an installed CLI when explicit selection is required', async () => {
    const h = mount(true);
    await screen.findByText(/Select and install an active CLI/);
    expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it('does not fall back to an arbitrary installed CLI when bootstrap is unavailable', async () => {
    const h = mount(false, true);
    expect(await screen.findByRole('alert')).toHaveTextContent('CLI status unavailable');
    expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it('rechecks selection before creating a session and preserves the draft and administrator choice', async () => {
    const h = mount();
    await ready();
    fireEvent.change(promptBox(), { target: { value: 'keep my task' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Run as administrator/ }));
    h.bootstrap.mockResolvedValue({
      defaultProvider: 'copilot', selectionRequired: true,
      providers: [{ id: 'copilot', installed: true }],
    });
    const permission = vi.spyOn(h.api, 'setTerminalPermission');
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose an active CLI provider');
    expect(h.create).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
    expect(promptBox()).toHaveValue('keep my task');
    expect(screen.getByRole('checkbox', { name: /Run as administrator/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Choose active CLI' })).toBeEnabled();
  });

  it('recovers missing selection through explicit CLI confirmation without submitting the draft', async () => {
    const h = mount(true);
    await screen.findByText(/Select and install an active CLI/);
    fireEvent.change(promptBox(), { target: { value: 'keep my task' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Run as administrator/ }));
    const selected = {
      defaultProvider: 'agency', selectionRequired: false, revision: 1,
      providers: [{ id: 'agency', installed: true }],
    };
    h.bootstrap.mockResolvedValue({ ...selected, selectionRequired: true, revision: 0 });
    const switchProvider = vi.spyOn(h.api, 'switchProvider').mockImplementation(async () => {
      h.bootstrap.mockResolvedValue(selected);
      return selected;
    });
    h.create.mockResolvedValue({ ...made, provider: 'agency' });
    const permission = vi.spyOn(h.api, 'setTerminalPermission').mockResolvedValue({
      mode: 'administrator', supported: true, reason: null, switching: false, needsConsent: false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Choose active CLI' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use Agency' }));
    expect(switchProvider).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Stop CLI work and switch' }), { key: 'Enter', ctrlKey: true });
    expect(h.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop CLI work and switch' }));
    await ready();
    expect(switchProvider).toHaveBeenCalledWith({ providerId: 'agency', remember: false, expectedRevision: 0 });
    expect(h.create).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
    expect(promptBox()).toHaveValue('keep my task');
    expect(screen.getByRole('checkbox', { name: /Run as administrator/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith('feature',
      { providerId: 'agency', kind: 'dev', prompt: 'keep my task' }, expect.any(Object)));
    await waitFor(() => expect(permission).toHaveBeenCalledWith('s1', 'administrator'));
  });

  it('refreshes a stale selection after a concurrent backend rejection', async () => {
    const h = mount();
    await ready();
    h.create.mockImplementation(async () => {
      h.bootstrap.mockResolvedValue({
        defaultProvider: 'copilot', selectionRequired: true, providers: [{ id: 'copilot', installed: true }],
      });
      throw new ApiError(409, 'Choose an active CLI provider before starting work', 'provider_selection_required');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose an active CLI provider');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled());
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it('requires review rather than silently creating with a different CLI selected during launch', async () => {
    const h = mount();
    await ready();
    h.bootstrap.mockResolvedValue({
      defaultProvider: 'claude', selectionRequired: false, providers: [{ id: 'claude', installed: true }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The active CLI changed');
    expect(h.create).not.toHaveBeenCalled();
    await ready();
    h.create.mockResolvedValue(made);
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith('feature',
      { providerId: 'claude', kind: 'dev' }, expect.any(Object)));
  });

  it.each(['focus', 'selection'])('refreshes eligibility after %s changes and blocks an unavailable provider', async (event) => {
    const h = mount();
    await ready();
    const info = {
      defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: false }],
    };
    h.bootstrap.mockResolvedValue(info);
    if (event === 'selection') act(() => announceProvider(info));
    else fireEvent(window, new Event('focus'));
    await screen.findByText(/Select and install an active CLI/);
    expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled();
    expect(h.create).not.toHaveBeenCalled();
  });
});

function mountForm(over: { onCreated?: (s: Session) => void; onCancel?: () => void } = {}) {
  const api = createApiClient();
  vi.spyOn(api, 'listGithubAccounts').mockResolvedValue([]);
  vi.spyOn(api, 'getProviderBootstrap').mockResolvedValue({
    defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }],
  });
  const create = vi.spyOn(api, 'createTerminalSession');
  const onCreated = over.onCreated ?? vi.fn();
  const onCancel = over.onCancel ?? vi.fn();
  const view = render(<ApiProvider value={api}><NewSessionForm featureId="feature" onCreated={onCreated} onCancel={onCancel} /></ApiProvider>);
  return { api, create, onCreated, onCancel, view };
}
const made = { id: 's1', provider: 'copilot' } as Session;
const promptBox = () => screen.getByRole('textbox', { name: /Initial prompt/ });
const ready = () => waitFor(() => expect(screen.getByRole('button', { name: 'Open session' })).not.toBeDisabled());

describe('New session GitHub accounts', () => {
  const saved = [{ login: 'personal', active: true }, { login: 'work_company', active: false }];
  const picker = () => screen.getByRole('combobox', { name: 'GitHub account for this session' });
  async function loadAccounts(h: ReturnType<typeof mountForm>) {
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh GitHub accounts' })).toBeEnabled());
    vi.mocked(h.api.listGithubAccounts).mockResolvedValue(saved);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh GitHub accounts' }));
    await screen.findByRole('option', { name: 'work_company' });
  }

  it.each(['personal', 'work_company'])('pins %s explicitly without signing out or changing the native default', async (login) => {
    const h = mountForm();
    await loadAccounts(h);
    const signOut = vi.spyOn(h.api, 'githubSignOut');
    expect(picker()).toHaveValue('');
    fireEvent.change(picker(), { target: { value: login } });
    h.create.mockResolvedValue({ ...made, githubAccount: login });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledWith({ ...made, githubAccount: login }));
    expect(h.create).toHaveBeenCalledWith('feature',
      { providerId: 'copilot', githubAccount: login, kind: 'dev' }, expect.any(Object));
    expect(signOut).not.toHaveBeenCalled();
  });

  it('retains the selected account across administrator consent failure and reuses the same session', async () => {
    const h = mountForm();
    await loadAccounts(h);
    fireEvent.change(picker(), { target: { value: 'work_company' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Run as administrator/ }));
    h.create.mockResolvedValue({ ...made, githubAccount: 'work_company' });
    const permission = vi.spyOn(h.api, 'setTerminalPermission')
      .mockRejectedValueOnce(new Error('UAC cancelled'))
      .mockResolvedValue({ mode: 'administrator', supported: true, reason: null, switching: false, needsConsent: false });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await screen.findByRole('alert');
    expect(picker()).toHaveValue('work_company');
    expect(picker()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(permission).toHaveBeenCalledTimes(2);
  });

  it('never silently substitutes the personal account when the selected enterprise account disappears', async () => {
    const h = mountForm();
    await loadAccounts(h);
    fireEvent.change(picker(), { target: { value: 'work_company' } });
    vi.mocked(h.api.listGithubAccounts).mockResolvedValue([saved[0]]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh GitHub accounts' }));
    await screen.findByText(/Add or recheck work_company/);
    expect(picker()).toHaveValue('work_company');
    expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled();
    expect(h.create).not.toHaveBeenCalled();
    fireEvent.change(picker(), { target: { value: '' } });
    await ready();
  });
});

describe('New session administrator consent', () => {
  it('starts as administrator only when explicitly selected and does not open the terminal until consent succeeds', async () => {
    const h = mountForm();
    h.create.mockResolvedValue(made);
    let approve!: (value: Awaited<ReturnType<typeof h.api.setTerminalPermission>>) => void;
    const permission = vi.spyOn(h.api, 'setTerminalPermission')
      .mockImplementation(() => new Promise((resolve) => { approve = resolve; }));
    await ready();
    expect(screen.getByRole('checkbox', { name: /Run as administrator/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: /Run as administrator/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(permission).toHaveBeenCalledWith('s1', 'administrator'));
    expect(h.onCreated).not.toHaveBeenCalled();
    approve({ mode: 'administrator', supported: true, reason: null, switching: false, needsConsent: false });
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledWith(made));
  });

  it('does not silently launch standard or create duplicate sessions after UAC cancellation', async () => {
    const h = mountForm();
    h.create.mockResolvedValue(made);
    const permission = vi.spyOn(h.api, 'setTerminalPermission').mockRejectedValue(new Error('UAC cancelled'));
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: /Run as administrator/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('UAC cancelled');
    expect(h.onCreated).not.toHaveBeenCalled();
    expect(screen.getByText(/Retry reuses that session/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(permission).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.onCreated).not.toHaveBeenCalled();
  });

  it('pins a created session to its original CLI while provider selection is repaired', async () => {
    const h = mountForm();
    h.create.mockResolvedValue(made);
    const permission = vi.spyOn(h.api, 'setTerminalPermission')
      .mockRejectedValueOnce(new Error('UAC cancelled'))
      .mockResolvedValue({ mode: 'administrator', supported: true, reason: null, switching: false, needsConsent: false });
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: /Run as administrator/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await screen.findByRole('alert');
    const other = {
      defaultProvider: 'claude', selectionRequired: false, providers: [{ id: 'claude', installed: true }],
    };
    vi.mocked(h.api.getProviderBootstrap).mockResolvedValue(other);
    act(() => announceProvider(other));
    await screen.findByText(/This session belongs to copilot/);
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue('copilot');
    expect(screen.getByRole('button', { name: 'Open session' })).toBeDisabled();
    expect(permission).toHaveBeenCalledTimes(1);
    const restored = {
      defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }],
    };
    vi.mocked(h.api.getProviderBootstrap).mockResolvedValue(restored);
    act(() => announceProvider(restored));
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledWith(made));
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(permission).toHaveBeenCalledTimes(2);
  });
});

describe('New session prompt and keyboard UX', () => {
  it('focuses the labelled prompt and sends it through the provider-neutral prompt field', async () => {
    const h = mountForm();
    h.create.mockResolvedValue(made);
    expect(promptBox()).toHaveFocus();
    await ready();
    fireEvent.change(promptBox(), { target: { value: '  fix it  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledWith(made));
    expect(h.create).toHaveBeenCalledWith('feature', { providerId: 'copilot', kind: 'dev', prompt: 'fix it' }, { operationKey: expect.stringMatching(/^op-/) });
  });

  it('submits with Ctrl or Cmd+Enter once, never during IME composition or before a provider is ready', async () => {
    const h = mountForm();
    const pending = new Promise<Session>(() => {});
    h.create.mockReturnValue(pending);
    fireEvent.keyDown(promptBox(), { key: 'Enter', ctrlKey: true });
    expect(h.create).not.toHaveBeenCalled();
    await ready();
    fireEvent.keyDown(promptBox(), { key: 'Enter', ctrlKey: true, isComposing: true });
    fireEvent.keyDown(promptBox(), { key: 'Enter', ctrlKey: true, keyCode: 229 });
    fireEvent.keyDown(promptBox(), { key: 'Enter' });
    expect(h.create).not.toHaveBeenCalled();
    fireEvent.keyDown(promptBox(), { key: 'Enter', metaKey: true });
    fireEvent.keyDown(promptBox(), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(promptBox(), { key: 'Enter', ctrlKey: true, repeat: true });
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledWith('feature', { providerId: 'copilot', kind: 'dev' }, { operationKey: expect.stringMatching(/^op-/) });
    expect(promptBox()).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('cancels with Escape only when empty and idle', async () => {
    const h = mountForm();
    await ready();
    fireEvent.change(promptBox(), { target: { value: 'keep me' } });
    fireEvent.keyDown(promptBox(), { key: 'Escape' });
    expect(h.onCancel).not.toHaveBeenCalled();
    fireEvent.change(promptBox(), { target: { value: '' } });
    fireEvent.keyDown(promptBox(), { key: 'Escape', isComposing: true });
    expect(h.onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(promptBox(), { key: 'Escape' });
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });

  it('retains the draft and shows the error after a failed start, then retries once', async () => {
    const h = mountForm();
    h.create.mockRejectedValueOnce(new Error('remote 500')).mockResolvedValueOnce(made);
    await ready();
    fireEvent.change(promptBox(), { target: { value: 'my draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('remote 500');
    expect(promptBox()).toHaveValue('my draft');
    expect(promptBox()).not.toHaveAttribute('readonly');
    fireEvent.keyDown(promptBox(), { key: 'Escape' });
    expect(h.onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledTimes(2);
  });

  it('keeps Escape inert while starting and still delivers a session created after unmount', async () => {
    const h = mountForm();
    let resolve!: (s: Session) => void;
    h.create.mockReturnValue(new Promise<Session>((r) => { resolve = r; }));
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    fireEvent.keyDown(promptBox(), { key: 'Escape' });
    expect(h.onCancel).not.toHaveBeenCalled();
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    h.view.unmount();
    resolve(made);
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledWith(made));
  });

  it('delivers a late failure after unmount without updating state', async () => {
    const h = mountForm();
    let reject!: (e: Error) => void;
    h.create.mockReturnValue(new Promise<Session>((_, r) => { reject = r; }));
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    h.view.unmount();
    reject(new Error('late'));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.onCreated).not.toHaveBeenCalled();
  });

  it('does not create a session if the form closes during the provider recheck', async () => {
    const h = mountForm();
    await ready();
    let resolve!: (value: Awaited<ReturnType<typeof h.api.getProviderBootstrap>>) => void;
    vi.mocked(h.api.getProviderBootstrap).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    h.view.unmount();
    await act(async () => resolve({
      defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }],
    }));
    expect(h.create).not.toHaveBeenCalled();
    expect(h.onCreated).not.toHaveBeenCalled();
  });
});

describe('New session durable operation key', () => {
  beforeEach(() => window.localStorage.clear());

  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
  const keyOf = (call: unknown[]) => (call[2] as { operationKey: string }).operationKey;

  it('retries a lost response with the same key, then uses a new key for a genuine second create', async () => {
    const h = mountForm();
    h.create.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(made);
    await ready();
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
    open();
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledTimes(1));
    expect(keyOf(h.create.mock.calls[1])).toBe(keyOf(h.create.mock.calls[0]));

    open();
    await waitFor(() => expect(h.onCreated).toHaveBeenCalledTimes(2));
    expect(keyOf(h.create.mock.calls[2])).not.toBe(keyOf(h.create.mock.calls[0]));
  });

  it('keeps the key while a retry is pending and an edited prompt is a new intent', async () => {
    const h = mountForm();
    h.create.mockRejectedValue(new ApiError(409, 'still pending', 'operation_pending'));
    await ready();
    open();
    await screen.findByRole('alert');
    open();
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(2));
    expect(keyOf(h.create.mock.calls[1])).toBe(keyOf(h.create.mock.calls[0]));
    fireEvent.change(promptBox(), { target: { value: 'something else' } });
    open();
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(3));
    expect(keyOf(h.create.mock.calls[2])).not.toBe(keyOf(h.create.mock.calls[0]));
  });

  it('shows a storage failure and sends nothing', async () => {
    const h = mountForm();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    await ready();
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent(/nothing was created/);
    expect(h.create).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});