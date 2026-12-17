import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecutionTimeline, HistoryChart, InsightMatrix, Insights } from './insights.js';
import { McpInsights } from './mcp-insights.js';
import { MonitoringProvider } from './monitoring-host.js';
import type { LiveState } from '../../lib/stream.js';

const api = vi.hoisted(() => ({ getMcpHistory: vi.fn() }));
vi.mock('../../app/api-context.js', () => ({ useApi: () => api }));
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.restoreAllMocks());

function openDetails(container: HTMLElement) {
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}

describe('insight presentation edge cases', () => {
  it('renders static insight content under the default title', () => {
    const { container } = render(<Insights><p>Static body</p></Insights>);
    expect(screen.getByText('Insights')).toBeInTheDocument();
    openDetails(container);
    expect(screen.getByText('Static body')).toBeInTheDocument();
  });

  it('explains an empty matrix instead of showing zeros', () => {
    render(<InsightMatrix title="Empty" columns={['A']} rows={[]} explanation="None." />);
    expect(screen.getByRole('status')).toHaveTextContent('Missing telemetry is not a measured zero');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('labels missing values as unavailable, pages back and forth and can drop intensity', () => {
    const select = vi.fn();
    const rows = Array.from({ length: 31 }, (_, i) => ({ id: String(i), label: `Row ${i}`, cells: [
      { value: null, select }, { value: 3, text: 'three', select }, { value: null },
    ] }));
    const { container } = render(<InsightMatrix title="Paged" columns={Array.from({ length: 20 }, (_, i) => `C${i}`)} rows={rows} explanation="x" intensity={false} />);
    expect(screen.getByRole('button', { name: 'Row 0, C0: Unavailable' })).toHaveTextContent('Unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Row 0, C1: three' }));
    expect(select).toHaveBeenCalledOnce();
    expect(container.querySelector('td[style*="color-mix"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('2 / 2 · 31 subjects')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByText('1 / 2 · 31 subjects')).toBeInTheDocument();
  });

  it('shows a status when no samples were measured and limits long histories', () => {
    const points = Array.from({ length: 601 }, (_, i) => ({ id: String(i), label: `p${i}`, at: i, value: null }));
    render(<HistoryChart title="Memory" unit="MB" points={points} explain="Host." />);
    expect(screen.getByText('Showing the latest 600 points.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('No measured samples yet.');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('treats samples without a valid time as unmeasured', () => {
    render(<HistoryChart title="Disk" unit="MB" points={[{ id: 'x', label: 'x', at: NaN, value: 4 }]} explain="Host." />);
    expect(screen.getByRole('status')).toHaveTextContent('No measured samples yet.');
  });

  it('labels a single-instant history by its only sample and restarts lines that go back in time', () => {
    const { container, unmount } = render(<HistoryChart title="CPU" unit="%" explain="x"
      points={[{ id: 'a', label: 'Only', at: 5, value: 1 }, { id: 'b', label: 'Same', at: 5, value: 2 }]} />);
    expect(screen.getByText(/Only — Only/)).toBeInTheDocument();
    unmount();
    const view = render(<HistoryChart title="CPU" unit="%" explain="x"
      points={[{ id: 'a', label: 'late', at: 10, value: 1 }, { id: 'b', label: 'early', at: 2, value: 2 }]} />);
    expect(view.container.querySelector('path')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
    expect(container).toBeDefined();
  });

  it('reports measured, missing and invalid execution timings and caps drawn lanes', () => {
    const many = Array.from({ length: 61 }, (_, i) => ({ id: `l${i}`, label: `Lane ${i}`, status: 'completed', start: i, end: i + 1 }));
    render(<ExecutionTimeline items={[
      { id: 'measured', label: 'Measured', status: 'completed', start: 0, end: null, durationMs: 1500 },
      { id: 'missing', label: 'Missing', status: 'queued', start: null, end: null },
      { id: 'backwards', label: 'Backwards', status: 'completed', start: 10, end: 5 },
      ...many,
    ]} />);
    expect(screen.getByRole('region', { name: 'Execution timeline' })).toBeInTheDocument();
    expect(screen.getByText('1.50 s')).toBeInTheDocument();
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
    expect(screen.getByText('End boundary unavailable')).toBeInTheDocument();
    expect(screen.getByText(/First 60 lanes drawn/)).toBeInTheDocument();
  });
});

describe('MCP insights', () => {
  it('waits for visibility, loads feature-free history, refreshes and keeps the previous snapshot on failure', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const times = Array.from({ length: 21 }, (_, i) => ({ callId: String(i), tool: '', at: '2026-01-02T00:00:00.000Z', durationMs: i + 1, outcome: 'succeeded' }));
    api.getMcpHistory.mockResolvedValue({ limited: false, items: [...times, { callId: 'w', tool: 'write', at: '2026-01-02T00:00:00.000Z', durationMs: null }] });
    render(<McpInsights provider="claude" server="files" />);
    await act(async () => { await Promise.resolve(); });
    expect(api.getMcpHistory).not.toHaveBeenCalled();
    expect(screen.getByText('Loading observed calls...')).toBeInTheDocument();
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    const row = (await screen.findByRole('rowheader', { name: 'Unknown tool · 2026-01-02' })).parentElement!;
    expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['21', '21', '11', '20', '0', '21', '0', '0']);
    expect(api.getMcpHistory.mock.calls[0][0]).not.toHaveProperty('featureId');
    api.getMcpHistory.mockRejectedValueOnce(new Error('History offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh observed calls' }));
    expect(await screen.findByText(/Showing previous snapshot\. History offline/)).toBeInTheDocument();
    api.getMcpHistory.mockRejectedValueOnce('nope');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh observed calls' }));
    expect(await screen.findByText(/Call history unavailable/)).toBeInTheDocument();
  });

  it('follows the monitoring host visibility instead of its own listener', async () => {
    api.getMcpHistory.mockResolvedValue({ limited: false, items: [] });
    render(<MonitoringProvider live={{} as LiveState}><McpInsights provider="copilot" server="x" /></MonitoringProvider>);
    await waitFor(() => expect(api.getMcpHistory).toHaveBeenCalledOnce());
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(api.getMcpHistory).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/No recorded data in this scope/)).toBeInTheDocument();
  });
});
