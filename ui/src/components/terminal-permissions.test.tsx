import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalPermissions } from './terminal-permissions.js';

const h = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('../lib/api.js', () => ({
  createApiClient: () => ({ getTerminalPermission: h.get, setTerminalPermission: h.set }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const standard = { mode: 'standard', supported: true, reason: null, switching: false, needsConsent: false };

describe('terminal permission controls', () => {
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
