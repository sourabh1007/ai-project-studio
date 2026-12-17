import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ClipboardResult } from '../../lib/clipboard.js';
import { DiagnosticsSection } from './diagnostics-section.js';
import { clearFailures, listFailures, recordFailure } from '../../lib/failure-log.js';

vi.mock('../../hooks/use-connection-status.js', () => ({
  useConnectionStatus: () => ({ state: 'online' }),
}));
afterEach(() => {
  cleanup();
  delete (window as unknown as { desktop?: unknown }).desktop;
  vi.useRealTimers();
});

it('copies diagnostics through the acknowledged bridge and never shows premature success', async () => {
  vi.useFakeTimers();
  let finish!: (result: ClipboardResult) => void;
  const copyText = vi.fn(() => new Promise<ClipboardResult>((resolve) => { finish = resolve; }));
  (window as unknown as { desktop: unknown }).desktop = { copyText };
  render(<DiagnosticsSection version="0.10.3" logDirectory={null} />);
  act(() => { screen.getByRole('button', { name: 'Copy diagnostics' }).click(); });
  expect(copyText).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  await act(async () => { finish({ ok: false, error: 'too-large', writeState: 'not-written' }); });
  expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  act(() => { screen.getByRole('button', { name: 'Copy diagnostics' }).click(); });
  await act(async () => { finish({ ok: true }); });
  expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
});

it.each([false, 'reject'] as const)('reports a rejected diagnostics restart (%s) and permits retry', async (failure) => {
  const relaunch = vi.fn().mockImplementationOnce(() => failure === 'reject'
    ? Promise.reject(new Error('private detail')) : Promise.resolve(false))
    .mockResolvedValueOnce(true);
  render(<DiagnosticsSection version="0.10.3" logDirectory={null} bridge={{ relaunch }} />);
  await act(async () => { screen.getByRole('button', { name: 'Restart app' }).click(); });
  expect(screen.getByRole('alert')).toHaveTextContent('Restart not confirmed');
  expect(screen.queryByText('private detail')).toBeNull();
  await act(async () => { screen.getByRole('button', { name: 'Restart app' }).click(); });
  expect(relaunch).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('renders diagnostics body without the page heading when embedded', () => {
  render(<DiagnosticsSection version="0.10.3" logDirectory="logs" embedded />);
  expect(screen.queryByRole('heading', { name: 'Diagnostics & recovery' })).toBeNull();
  expect(screen.getByText('Recent failures')).toBeInTheDocument();
  expect(screen.getByText('logs')).toBeInTheDocument();
});

it('shows backend crash evidence, its log directory and recent client failures with refresh and clear', async () => {
  clearFailures();
  const copyText = vi.fn().mockResolvedValue({ ok: true });
  (window as unknown as { desktop: unknown }).desktop = { copyText };
  const backendDiagnostics = vi.fn().mockResolvedValue({
    logDirectory: 'C:/logs/backend',
    failures: [
      { at: '2026-01-01T00:00:00.000Z', kind: 'exit', code: 1, stderrTail: 'boot\nError: port in use\n' },
      { at: '2026-01-01T00:01:00.000Z', kind: 'exit', signal: 'SIGKILL' },
    ],
  });
  render(<DiagnosticsSection version={null} logDirectory={null} bridge={{ backendDiagnostics }} />);
  expect(await screen.findByText('Why the backend stopped')).toBeInTheDocument();
  expect(screen.getByText('Backend exited with code 1')).toBeInTheDocument();
  expect(screen.getByText('Error: port in use')).toBeInTheDocument();
  expect(screen.getByText('Backend was terminated by SIGKILL')).toBeInTheDocument();
  expect(screen.getByText('C:/logs/backend')).toBeInTheDocument();
  expect(screen.getByText('—')).toBeInTheDocument();
  expect(screen.getByText('No failures recorded this session.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

  recordFailure('Saving settings', new Error('Disk full'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(screen.getByText('Saving settings')).toBeInTheDocument();
  expect(screen.getByText('Disk full')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' })); });
  expect(copyText.mock.calls[0]![0]).toContain('SIGKILL');
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.getByText('No failures recorded this session.')).toBeInTheDocument();
  expect(listFailures()).toHaveLength(0);
});

it('degrades when an older shell cannot report backend diagnostics or answers after unmount', async () => {
  const failing = render(<DiagnosticsSection version="1" logDirectory={null} bridge={{ backendDiagnostics: vi.fn().mockRejectedValue(new Error('no channel')) }} />);
  await act(async () => {});
  expect(screen.queryByText('Why the backend stopped')).toBeNull();
  failing.unmount();
  let answer!: (value: unknown) => void;
  const late = render(<DiagnosticsSection version="1" logDirectory={null} bridge={{ backendDiagnostics: () => new Promise((resolve) => { answer = resolve; }) }} />);
  late.unmount();
  await act(async () => { answer({ logDirectory: 'late', failures: [] }); });
  expect(screen.queryByText('late')).toBeNull();
});

it('reports an unknown platform outside a browser-like environment', () => {
  vi.stubGlobal('navigator', undefined);
  try {
    render(<DiagnosticsSection version="1" logDirectory={null} />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('offers embedded copy and restart actions and adds a single heading to a collapsible host', async () => {
  vi.useFakeTimers();
  (window as unknown as { desktop: unknown }).desktop = { copyText: vi.fn().mockResolvedValue({ ok: true }) };
  const host = document.createElement('div');
  host.className = 'settings-collapsible-body';
  document.body.append(host);
  try {
    const relaunch = vi.fn().mockResolvedValue(true);
    const first = render(<DiagnosticsSection version="1" logDirectory={null} bridge={{ relaunch }} embedded />, { container: host.appendChild(document.createElement('div')) });
    const second = render(<DiagnosticsSection version="1" logDirectory={null} embedded />, { container: host.appendChild(document.createElement('div')) });
    expect(host.querySelectorAll('[data-embedded-heading="diagnostics"]')).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Copy diagnostics' })[0]!); });
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restart app' })); });
    expect(relaunch).toHaveBeenCalledTimes(1);
    second.unmount();
    first.unmount();
    expect(host.querySelector('[data-embedded-heading="diagnostics"]')).toBeNull();
  } finally {
    host.remove();
  }
});