import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceTerminalPermission, SessionPermissionIcon, TerminalPermissions } from './terminal-permissions.js';

const h = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('../lib/api.js', () => ({
  createApiClient: () => ({ getTerminalPermission: h.get, setTerminalPermission: h.set }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const standard = { mode: 'standard' as const, supported: true, reason: null, switching: false, needsConsent: false };
const client = { getTerminalPermission: h.get, setTerminalPermission: h.set };

describe('terminal permission controls', () => {
  it('confirms reopening the existing session and announces successful elevation only', async () => {
    h.get.mockResolvedValue(standard);
    h.set.mockResolvedValue({ ...standard, mode: 'administrator' });
    const changed = vi.fn();
    const closed = vi.fn();
    render(<><SessionPermissionIcon sessionId="existing" sessionStatus="running" client={client} />
      <TerminalPermissions sessionId="existing" client={client} dialogOnly onChanged={changed} onClose={closed} /></>);
    const confirm = screen.getByRole('button', { name: 'Reopen as administrator' });
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(h.set).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(await screen.findByRole('img', { name: 'Administrator session' })).toBeInTheDocument();
    expect(h.set).toHaveBeenCalledWith('existing', 'administrator');
    expect(changed).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
  });
  it('cancels a reopen confirmation without requesting UAC or opening the session', async () => {
    h.get.mockResolvedValue(standard);
    const changed = vi.fn();
    const closed = vi.fn();
    render(<TerminalPermissions sessionId="existing" client={client} dialogOnly onChanged={changed} onClose={closed} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })));
    expect(h.set).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledOnce();
  });
  it('never requests elevation on mount or opening/cancelling the confirmation dialog', async () => {
    h.get.mockResolvedValue(standard);
    render(<TerminalPermissions sessionId="s1" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Session permissions' }));
    expect(await screen.findByText(/restarts only this session/)).toBeInTheDocument();
    expect(screen.getByText(/app and other sessions are not elevated/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(3));
    expect(h.set).not.toHaveBeenCalled();
  });

  describe('administrator session indicators', () => {
    it('shares a permission read between tab and Explorer and updates only the changed session', async () => {
      h.get.mockResolvedValue({ ...standard, mode: 'administrator' });
      render(<><SessionPermissionIcon sessionId="s1" sessionStatus="running" client={client} />
        <SessionPermissionIcon sessionId="s1" sessionStatus="running" client={client} /></>);
      await waitFor(() => expect(screen.getAllByRole('img', { name: 'Administrator session' })).toHaveLength(2));
      expect(h.get).toHaveBeenCalledOnce();
      act(() => announceTerminalPermission('s2', standard));
      expect(screen.getAllByRole('img', { name: 'Administrator session' })).toHaveLength(2);
      act(() => announceTerminalPermission('s1', standard));
      expect(screen.queryByRole('img', { name: 'Administrator session' })).not.toBeInTheDocument();
    });
    it('does not overwrite successful elevation with an older permission check', async () => {
      let finish!: (value: unknown) => void;
      h.get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      render(<SessionPermissionIcon sessionId="s1" sessionStatus="running" client={client} />);
      await waitFor(() => expect(finish).toBeTypeOf('function'));
      act(() => announceTerminalPermission('s1', { ...standard, mode: 'administrator' }));
      await act(async () => finish(standard));
      expect(screen.getByRole('img', { name: 'Administrator session' })).toBeInTheDocument();
    });
    it.each(['expired', 'switching', 'unavailable'])('removes a stale administrator indicator when permissions become %s', async (result) => {
      h.get.mockResolvedValue({ ...standard, mode: 'administrator' });
      render(<SessionPermissionIcon sessionId="s1" sessionStatus="running" client={client} />);
      await screen.findByRole('img', { name: 'Administrator session' });
      if (result === 'expired') h.get.mockResolvedValue({ ...standard, mode: 'administrator', needsConsent: true });
      else if (result === 'switching') h.get.mockResolvedValue({ ...standard, mode: 'administrator', switching: true });
      else h.get.mockRejectedValue(new Error('Backend restarted'));
      fireEvent(window, new Event('focus'));
      await waitFor(() => expect(screen.queryByRole('img', { name: 'Administrator session' })).not.toBeInTheDocument());
    });
  });
  it('requests administrator permission once on explicit confirmation and reconnects only on success', async () => {
    h.get.mockResolvedValue(standard);
    let approve!: (value: unknown) => void;
    h.set.mockImplementation(() => new Promise((resolve) => { approve = resolve; }));
    const changed = vi.fn();
    render(<TerminalPermissions sessionId="s1" onChanged={changed} />);
    fireEvent.click(screen.getByRole('button', { name: 'Session permissions' }));
    const run = await screen.findByRole('button', { name: 'Run this session as administrator' });
    await waitFor(() => expect(run).not.toBeDisabled());
    fireEvent.click(run);
    fireEvent.click(run);
    expect(h.set).toHaveBeenCalledTimes(1);
    expect(h.set).toHaveBeenCalledWith('s1', 'administrator');
    expect(changed).not.toHaveBeenCalled();
    approve({ ...standard, mode: 'administrator' });
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  });
  it('keeps the existing terminal on UAC rejection and displays the actual failure', async () => {
    h.get.mockResolvedValue(standard);
    h.set.mockRejectedValue(new Error('UAC cancelled; existing session unchanged.'));
    const changed = vi.fn();
    render(<TerminalPermissions sessionId="s1" onChanged={changed} />);
    fireEvent.click(screen.getByRole('button', { name: 'Session permissions' }));
    const run = await screen.findByRole('button', { name: 'Run this session as administrator' });
    await waitFor(() => expect(run).not.toBeDisabled());
    fireEvent.click(run);
    expect(await screen.findByRole('alert')).toHaveTextContent('UAC cancelled');
    expect(changed).not.toHaveBeenCalled();
  });
  it('offers demotion and requires a fresh explicit request after the administrator host ends', async () => {
    h.get.mockResolvedValue({ ...standard, mode: 'administrator' });
    h.set.mockResolvedValue(standard);
    const changed = vi.fn();
    const { rerender } = render(<TerminalPermissions sessionId="s1" onChanged={changed} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Administrator session' }));
    const demote = await screen.findByRole('button', { name: 'Switch to standard permissions' });
    await waitFor(() => expect(demote).not.toBeDisabled());
    fireEvent.click(demote);
    await waitFor(() => expect(h.set).toHaveBeenCalledWith('s1', 'standard'));
    h.get.mockResolvedValue({ ...standard, mode: 'administrator', needsConsent: true });
    rerender(<TerminalPermissions sessionId="s2" onChanged={changed} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Administrator session' }));
    expect(await screen.findByRole('button', { name: 'Run this session as administrator' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to standard permissions' })).toBeInTheDocument();
    expect(screen.getByText(/previous administrator process ended/)).toBeInTheDocument();
  });
  it('explains unavailable elevation instead of claiming support', async () => {
    h.get.mockResolvedValue({ ...standard, supported: false, reason: 'Windows only' });
    render(<TerminalPermissions sessionId="s1" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Session permissions' }));
    expect(await screen.findByText('Windows only')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run this session as administrator' })).toBeDisabled();
  });
});

describe('terminal permission edge cases', () => {
  it('polls created sessions only and ignores stopped ones', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const ownClient = { getTerminalPermission: vi.fn().mockResolvedValue(standard), setTerminalPermission: h.set };
      render(<><SessionPermissionIcon sessionId="new" sessionStatus="created" client={ownClient} />
        <SessionPermissionIcon sessionId="old" sessionStatus="exited" client={ownClient} /></>);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      const calls = ownClient.getTerminalPermission.mock.calls.map(([id]) => id);
      expect(calls.filter((id) => id === 'new').length).toBeGreaterThan(1);
      expect(calls.filter((id) => id === 'old')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-requests consent for an ended administrator process, ignores repeat clicks and Escape while pending, and reports plain failures', async () => {
    h.get.mockResolvedValue({ ...standard, mode: 'administrator', needsConsent: true });
    let reject!: (reason: unknown) => void;
    h.set.mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    render(<TerminalPermissions sessionId="s1" client={client} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Administrator session' }));
    await screen.findByRole('button', { name: 'Switch to standard permissions' });
    const rerun = screen.getByRole('button', { name: 'Run this session as administrator' });
    await waitFor(() => expect(rerun).toBeEnabled());
    fireEvent.click(rerun);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to standard permissions' }));
    expect(h.set).toHaveBeenCalledOnce();
    expect(h.set).toHaveBeenCalledWith('s1', 'administrator');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => reject('UAC cancelled'));
    expect(screen.getByRole('alert')).toHaveTextContent('UAC cancelled');
  });
});
