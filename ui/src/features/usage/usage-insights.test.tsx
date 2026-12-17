import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsageRollup } from '../../lib/types.js';
import type { LiveState } from '../../lib/stream.js';
import { MonitoringProvider } from '../monitoring/monitoring-host.js';
import { RecordedUsageInsights, UsageInsights, WorkspaceDaySessions } from './usage-insights.js';

const api = vi.hoisted(() => ({
  getUsageRollup: vi.fn(), getIdeUsageRollup: vi.fn(), listUsageSessions: vi.fn(), listMetaOperations: vi.fn(), getSession: vi.fn(),
}));
vi.mock('../../app/api-context.js', () => ({ useApi: () => api }));
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.restoreAllMocks());

const window = { from: '2026-01-01', to: '2026-01-10' };
const period = (start: string, nanoAiu: number | null) => ({
  key: start, label: start, start, end: start, sessions: 1, inputTokens: 10, outputTokens: 5, reasoningOutputTokens: 1,
  nanoAiu, credits: null, cost: null,
});
const rollup = (periods: ReturnType<typeof period>[]) => ({ periods } as unknown as UsageRollup);
const open = (name: string) => {
  const details = screen.getByText(name).closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
};

describe('usage insights', () => {
  it('shows IDE day totals, outside-window days and source operations for a selected day', async () => {
    api.getIdeUsageRollup.mockResolvedValue(rollup([period('2026-01-01', 2e9), period('2026-01-02', null)]));
    api.listMetaOperations.mockResolvedValue({ items: [], nextCursor: null });
    render(<UsageInsights scope="ide" signal={0} window={window} />);
    expect(screen.getByText('Loading usage insights...')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /2026-01-01: 2/ }));
    expect(screen.getByText('2026-01-02: Unavailable')).toBeInTheDocument();
    expect(screen.getByText('2026-01-03: Not recorded')).toBeInTheDocument();
    expect(screen.getAllByText('Outside window').length).toBeGreaterThan(0);
    expect(screen.getByText('2026-01-01 recorded totals')).toBeInTheDocument();
    open('Source operations for this UTC day');
    await waitFor(() => expect(api.listMetaOperations).toHaveBeenCalledWith(expect.objectContaining({
      from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' })));
    fireEvent.change(screen.getByLabelText('View'), { target: { value: 'trend' } });
    expect(screen.getByRole('img', { name: /ide usage trend: 1 measured of 2 points, maximum 2 AIC/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('View'), { target: { value: 'calendar' } });
    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'tokens' } });
    expect(screen.getByRole('button', { name: /2026-01-02: 16/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('View'), { target: { value: 'trend' } });
    fireEvent.click(screen.getByRole('button', { name: 'Data table' }));
    fireEvent.click(screen.getByRole('button', { name: '2026-01-02, tokens: 16' }));
    expect(screen.getByText('2026-01-02 recorded totals')).toBeInTheDocument();
  });

  it('keeps the previous snapshot visible when a refresh fails and validates custom windows', async () => {
    api.getUsageRollup.mockResolvedValueOnce(rollup([period('2026-01-01', 1e9)]))
      .mockRejectedValueOnce(new Error('Rollup offline')).mockRejectedValueOnce('down');
    const view = render(<UsageInsights scope="workspace" signal={0} />);
    await screen.findByRole('table');
    view.rerender(<UsageInsights scope="workspace" signal={1} />);
    expect(await screen.findByText('Showing previous snapshot. Rollup offline')).toBeInTheDocument();
    view.rerender(<UsageInsights scope="workspace" signal={2} />);
    expect(await screen.findByText(/Could not load usage insights/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('To (UTC, exclusive)'), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: '2030-01-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a valid UTC window');
  });

  it('lists source sessions for a workspace day', async () => {
    api.getUsageRollup.mockResolvedValue(rollup([period('2026-01-01', 1e9)]));
    api.listUsageSessions.mockRejectedValueOnce(new Error('Sessions offline'));
    render(<UsageInsights scope="workspace" signal={0} window={window} />);
    fireEvent.click(await screen.findByRole('button', { name: /2026-01-01: 1/ }));
    open('Source sessions for this UTC day');
    expect(await screen.findByRole('alert')).toHaveTextContent('Sessions offline');
  });

  it('ignores rollups that arrive after closing', async () => {
    let finish!: (value: UsageRollup) => void;
    let fail!: (reason: unknown) => void;
    api.getUsageRollup.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(<UsageInsights scope="workspace" signal={0} window={window} />).unmount();
    render(<UsageInsights scope="workspace" signal={1} window={window} />).unmount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { finish(rollup([])); fail(new Error('late')); });
    expect(api.getUsageRollup).toHaveBeenCalledTimes(2);
  });

  it('waits for a visible window before reading', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    render(<><UsageInsights scope="workspace" signal={0} window={window} /><WorkspaceDaySessions date="2026-01-01" /></>);
    await act(async () => { await Promise.resolve(); });
    expect(api.getUsageRollup).not.toHaveBeenCalled();
    expect(api.listUsageSessions).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
  });
});

describe('workspace day sessions', () => {
  it('opens an available session through the host and reports when it cannot', async () => {
    api.listUsageSessions.mockResolvedValue({ items: [
      { sessionId: 's1', featureId: 'f', name: 'Live session', available: true, retained: false, inputTokens: 1, outputTokens: 1, nanoAiu: 1e9 },
    ], nextCursor: null });
    api.getSession.mockRejectedValueOnce(new Error('Session moved')).mockRejectedValueOnce('gone');
    render(<MonitoringProvider live={{} as LiveState} onOpen={vi.fn()}><WorkspaceDaySessions date="2026-01-01" /></MonitoringProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Live session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Session moved');
    fireEvent.click(screen.getByRole('button', { name: 'Live session' }));
    expect(await screen.findByText('Could not open session.')).toBeInTheDocument();
  });

  it('uses a generic message when sessions cannot be listed and ignores late pages', async () => {
    api.listUsageSessions.mockRejectedValueOnce('down');
    const view = render(<WorkspaceDaySessions date="2026-01-01" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load sessions.');
    view.unmount();
    let finish!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    api.listUsageSessions.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(<WorkspaceDaySessions date="2026-01-02" />).unmount();
    render(<WorkspaceDaySessions date="2026-01-03" />).unmount();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { finish({ items: [], nextCursor: null }); fail(new Error('late')); });
  });
});

describe('recorded usage insights', () => {
  it('skips undated records and keeps a day unavailable once any billing is missing', () => {
    render(<RecordedUsageInsights events={[
      { startedAt: 'not a date', nanoAiu: 1e9, inputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0 },
      { startedAt: '2026-01-01T01:00:00Z', nanoAiu: null, inputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0 },
      { startedAt: '2026-01-01T02:00:00Z', nanoAiu: 1e9, inputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0 },
    ] as never} />);
    expect(screen.getByText('No measured samples yet.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'tokens' } });
    expect(screen.getByRole('img', { name: /Recorded daily usage: 1 measured of 1 points, maximum 4 tokens/ })).toBeInTheDocument();
  });
});
