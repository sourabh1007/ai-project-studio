import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { ResourcePanel } from './resource-panel.js';
import { ResourceInsights } from './resource-insights.js';
import type { AppResourceSnapshot, ResourceCleanup } from './resource-types.js';
const bridge = vi.hoisted(() => ({ clearHttpCache: vi.fn() }));
const desktop = vi.hoisted(() => ({ enabled: false }));
vi.mock('../../lib/desktop-bridge.js', () => ({ desktopBridge: () => desktop.enabled ? bridge : null }));

function snapshot(): AppResourceSnapshot {
  return {
    measuredAt: 1000, staleAfterMs: 30_000,
    processes: {
      status: 'ready', sampledAt: 1000, error: null, rootPid: 1, cpuPercent: 12.5, memoryBytes: 1024 ** 3,
      items: [
        { pid: 2, parentPid: 1, name: 'node', role: 'Backend', startedAt: null, cpuPercent: 10, memoryBytes: 1024 },
        { pid: 3, parentPid: 1, name: 'electron', role: 'UI renderer', startedAt: null, cpuPercent: 2.5, memoryBytes: 2048 },
      ],
    },
    storage: {
      status: 'ready', scannedAt: 1000, error: null,
      categories: [
        { id: 'trees', kind: 'worktrees', label: 'Worktrees', paths: ['C:\\app\\trees'], bytes: 4096, cleanupSupported: false, cleanupReason: 'Use Worktree settings', error: null },
        { id: 'logs', kind: 'logs', label: 'App logs', paths: ['C:\\app\\logs'], bytes: 1024, cleanupSupported: true, cleanupReason: 'Active logs are protected', error: null },
        { id: 'cache', kind: 'cache', label: 'App cache', paths: ['C:\\app\\cache'], bytes: 2048, cleanupSupported: true, cleanupReason: null, error: null },
      ],
      volumes: [{ path: 'C:\\', totalBytes: 1024 ** 4, freeBytes: 1024 ** 3, error: null }],
    },
    cleanups: [],
  };
}
const connection = { state: 'online' as const, healthy: true, title: 'Online', detail: '', probeFailed: false };
function setup(data: AppResourceSnapshot | null = snapshot(), api: Partial<ApiClient> = {}) {
  const callbacks = { refresh: vi.fn().mockResolvedValue(undefined), onClose: vi.fn(), onManageWorktrees: vi.fn() };
  const renderPanel = (next: AppResourceSnapshot | null, error: string | null = null) =>
    <ApiProvider value={api as ApiClient}><ResourcePanel {...callbacks} snapshot={next} error={error} loading={false} now={2000} connection={connection} /></ApiProvider>;
  const view = render(renderPanel(data));
  return { ...callbacks, view, rerender: (next: AppResourceSnapshot | null, error: string | null = null) => view.rerender(renderPanel(next, error)) };
}
afterEach(() => { desktop.enabled = false; vi.restoreAllMocks(); });

describe('app resource panel', () => {
  it('uses the safe Electron HTTP cache API only after confirmation and surfaces failures', async () => {
    desktop.enabled = true;
    bridge.clearHttpCache.mockResolvedValueOnce({ status: 'completed', error: null })
      .mockResolvedValueOnce({ status: 'failed', error: 'Cache busy' });
    const cleanResourceStorage = vi.fn();
    setup(snapshot(), { cleanResourceStorage, refreshResourceStorage: vi.fn().mockResolvedValue(snapshot()) });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Electron HTTP cache' }));
    expect(bridge.clearHttpCache).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Confirm cache cleanup' })).toHaveTextContent('Cookies, sign-in');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean cache' }));
    await screen.findByText(/Electron HTTP cache cleared/);
    expect(bridge.clearHttpCache).toHaveBeenCalledOnce();
    expect(cleanResourceStorage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Electron HTTP cache' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean cache' }));
    await screen.findByText('Cache busy');
  });
  it('separates app totals, per-process details, storage paths and host measurements', () => {
    setup();
    expect(screen.getByRole('dialog', { name: 'App resources' })).toBeTruthy();
    expect(screen.getByText('12.5%')).toBeTruthy();
    expect(screen.getByText('Backend')).toBeTruthy();
    expect(screen.getByText('UI renderer')).toBeTruthy();
    expect(screen.getByText('C:\\app\\trees')).toBeTruthy();
    expect(screen.getByText('1 GB free / 1024 GB capacity')).toBeTruthy();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')[1].textContent).toContain('node');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'memory' } });
    expect(within(table).getAllByRole('row')[1].textContent).toContain('electron');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'cpu' } });
    expect(within(table).getAllByRole('row')[1].textContent).toContain('node');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '3' } });
    expect(within(table).queryByText('node')).toBeNull();
    expect(within(table).getByText('electron')).toBeTruthy();
  });
  it('navigates to worktree settings, never deletes worktrees from resource cleanup', () => {
    const { onManageWorktrees } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Manage worktrees' }));
    expect(onManageWorktrees).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Clean worktrees' })).toBeNull();
  });
  it('confirms scoped cleanup and shows independent asynchronous progress and completion', async () => {
    const job: ResourceCleanup = { id: 'job', category: 'logs', status: 'running', removedBytes: 0, removedFiles: 0, skippedFiles: 0, error: null };
    const cleanResourceStorage = vi.fn().mockResolvedValue(job);
    const { rerender, refresh } = setup(snapshot(), { cleanResourceStorage });
    fireEvent.click(screen.getByRole('button', { name: 'Clean logs' }));
    expect(cleanResourceStorage).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Confirm logs cleanup' })).toHaveTextContent('C:\\app\\logs');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean logs' }));
    await act(async () => {});
    expect(cleanResourceStorage).toHaveBeenCalledWith('logs');
    expect(screen.getByRole('button', { name: 'Cleaning logs…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clean cache' })).toBeEnabled();
    expect(refresh).toHaveBeenCalled();
    const next = snapshot(); next.cleanups = [{ ...job, status: 'completed', removedBytes: 1024, removedFiles: 2, skippedFiles: 1 }];
    next.storage.categories[1].bytes = 128;
    next.storage.categories[1].pathDetails = [{
      path: 'C:\\app\\logs', bytes: 128, measuredAt: 2000, status: 'ready', errors: [],
    }];
    rerender(next);
    expect(within(screen.getByRole('region', { name: 'App logs' })).getAllByText(/128 B/).length).toBeGreaterThan(0);
    expect(screen.getByText('6.1 KB')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clean logs' })).toBeEnabled();
    expect(screen.getByText(/Logs: completed/)).toHaveTextContent('2 files removed (1 KB) · 1 protected/busy files skipped');
  });
  it('shows actionable errors and preserves navigation when a scan or cleanup fails', async () => {
    const api = { refreshResourceStorage: vi.fn().mockRejectedValue(new Error('Disk inaccessible')), cleanResourceStorage: vi.fn().mockRejectedValue(new Error('Protected path')) };
    setup(snapshot(), api);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh disk usage' }));
    await screen.findByText('Disk inaccessible');
    expect(screen.getByRole('button', { name: 'Manage worktrees' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clean cache' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.cleanResourceStorage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clean cache' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean cache' }));
    await screen.findByText('Protected path');
    expect(screen.getByRole('button', { name: 'Clean cache' })).toBeEnabled();
  });
  it('does not invent zero usage and exposes stale measurements through the corner indicator without a banner', () => {
    const data = snapshot();
    data.measuredAt = -50_000;
    data.processes.cpuPercent = null;
    data.processes.memoryBytes = null;
    data.storage.categories[0].bytes = null;
    const { rerender, refresh } = setup(data);
    expect(screen.queryByText(/^Measurements are stale/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh app resources' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('At least 3 KB')).toBeTruthy();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(1);
    rerender(null, 'Backend unreachable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry resource measurements' }));
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Clean logs' })).toBeNull();
  });
  it('keeps content, focus, scroll and disclosures stable across fresh, stale and sampling updates', () => {
    const data = snapshot();
    const { rerender, refresh } = setup(data);
    const dialog = screen.getByRole('dialog');
    const system = screen.getByRole('region', { name: 'System' });
    const control = screen.getByRole('button', { name: 'Refresh app resources' });
    const filter = screen.getByRole('searchbox');
    const details = screen.getByText('Measurement details').parentElement!;
    const body = dialog.querySelector('.modal-body')!;
    body.scrollTop = 100;
    fireEvent.click(screen.getByText('Measurement details'));
    fireEvent.change(filter, { target: { value: 'node' } });
    filter.focus();
    const stale = snapshot();
    stale.measuredAt = -50_000;
    stale.processes.sampledAt = -50_000;
    stale.processes.status = 'sampling';
    stale.processes.error = 'Process measurements are stale; waiting for a fresh sample.';
    stale.storage.stale = true;
    rerender(stale);
    expect(screen.queryByText('Sampling processes…')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Measurements are stale/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Disk measurements are stale/)).not.toBeInTheDocument();
    expect(control).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('12.5%')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'System' })).toBe(system);
    expect(filter).toHaveFocus();
    expect(filter).toHaveValue('node');
    expect(details).toHaveAttribute('open');
    expect(body.scrollTop).toBe(100);
    rerender(snapshot());
    expect(control).toBe(screen.getByRole('button', { name: 'Refresh app resources' }));
    expect(control).toHaveAttribute('aria-busy', 'false');
    expect(body.scrollTop).toBe(100);
    fireEvent.click(control);
    expect(refresh).toHaveBeenCalledOnce();
  });
  it('uses only the fixed corner indicator for initial loading and background requests', () => {
    const callbacks = { refresh: vi.fn().mockResolvedValue(undefined), onClose: vi.fn(), onManageWorktrees: vi.fn() };
    const panel = (data: AppResourceSnapshot | null, loading: boolean, refreshing: boolean) =>
      <ApiProvider value={{} as ApiClient}><ResourcePanel {...callbacks} snapshot={data} error={null}
        loading={loading} refreshing={refreshing} now={2000} connection={connection} /></ApiProvider>;
    const { rerender } = render(panel(null, true, true));
    const control = screen.getByRole('button', { name: 'Refresh app resources' });
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Loading app resources…')).not.toBeInTheDocument();
    rerender(panel(snapshot(), false, true));
    expect(screen.getByText('12.5%')).toBeInTheDocument();
    expect(control).toHaveAttribute('aria-busy', 'true');
    rerender(panel(snapshot(), false, false));
    expect(control).toBeEnabled();
    expect(control).toHaveAttribute('aria-busy', 'false');
  });
  it('keeps genuine process measurement failures visible', () => {
    const data = snapshot();
    data.processes.status = 'unavailable';
    data.processes.error = 'Process inspection permission denied';
    setup(data);
    expect(screen.getByRole('alert')).toHaveTextContent('Process inspection permission denied');
  });
  it('shows per-path progress and partial measured bytes instead of hiding a large unfinished tree', () => {
    const data = snapshot();
    data.storage.status = 'scanning';
    data.storage.progress = { visitedEntries: 1234, scannedBytes: 8192, currentPath: 'Q:\\trees\\large' };
    data.storage.categories[0].bytes = null;
    data.storage.categories[0].pathDetails = [{
      path: 'C:\\app\\trees', bytes: 8192, measuredAt: 1000, status: 'partial', errors: ['Still scanning'],
    }];
    setup(data);
    expect(screen.getByText('At least 11 KB')).toBeTruthy();
    expect(screen.getByText(/1,234 entries/)).toHaveTextContent('8 KB measured');
    expect(screen.getByText('Q:\\trees\\large')).toBeTruthy();
    expect(screen.getByText('Still scanning', { exact: false })).toBeTruthy();
  });
  it('keeps storage actions within App categories and drive capacity only in System', () => {
    setup();
    const system = screen.getByRole('region', { name: 'System' });
    const app = screen.getByRole('region', { name: 'App' });
    const logs = within(app).getByRole('region', { name: 'App logs' });
    const trees = within(app).getByRole('region', { name: 'Worktrees' });
    expect(within(logs).getByRole('button', { name: 'Clean logs' })).toBeTruthy();
    expect(within(trees).getByRole('button', { name: 'Manage worktrees' })).toBeTruthy();
    expect(within(system).queryByText('C:\\app\\trees')).toBeNull();
    expect(within(system).getByText('C:\\')).toBeTruthy();
    expect(within(app).getByRole('columnheader', { name: 'Hard disk' })).toBeTruthy();
    expect(screen.getByRole('dialog')).toHaveClass('resource-modal');
    fireEvent.click(within(logs).getByRole('button', { name: 'Clean logs' }));
    expect(within(logs).getByRole('group', { name: 'Confirm logs cleanup' })).toBeTruthy();
  });
  it('keeps the default process order stable during live metric changes', () => {
    const data = snapshot();
    const { rerender } = setup(data);
    const firstPid = () => within(screen.getByRole('table')).getAllByRole('row')[1].textContent;
    expect(firstPid()).toContain('node');
    data.processes.items[0].memoryBytes = 1e9;
    rerender({ ...data, processes: { ...data.processes, items: [...data.processes.items] } });
    expect(firstPid()).toContain('node');
  });
  it('shows fresh host measurements, unusual disk paths and ranks processes with missing metrics last', () => {
    Element.prototype.scrollIntoView = vi.fn();
    const data = snapshot();
    data.measuredAt = 5000;
    data.processes.items = [
      { pid: 9, parentPid: null, name: 'orphan', role: 'Helper', startedAt: '2026-01-01T00:00:00Z', cpuPercent: null, memoryBytes: null },
      { pid: 8, parentPid: null, name: 'idle', role: 'Helper', startedAt: null, cpuPercent: null, memoryBytes: null },
      ...data.processes.items,
    ];
    data.storage.volumes = [
      { path: '\\\\server\\share\\folder', totalBytes: 100, freeBytes: 25, error: null },
      { path: '/mnt/data', totalBytes: null, freeBytes: null, error: 'Volume offline' },
    ];
    data.storage.categories[1].bytes = null;
    data.storage.categories[1].pathDetails = [
      { path: 'C:\\app\\logs', bytes: null, measuredAt: null, status: 'excluded', errors: ['Skipped', 'Skipped'] },
      { path: 'C:\\app\\logs2', bytes: null, measuredAt: null, status: 'unavailable', errors: [] },
    ];
    data.storage.categories[2].error = 'Cache unreadable';
    data.storage.progress = { visitedEntries: 10, scannedBytes: 1024, currentPath: null };
    const fresh = { ...connection, resources: { status: 'normal' as const, reasons: [], measuredAt: 1500, staleAfterMs: 10_000,
      cpuPercent: 33.3, freeMemoryBytes: 1024, totalMemoryBytes: 4096, eventLoopDelayMs: 12.4 } };
    render(<ApiProvider value={{} as ApiClient}><ResourcePanel refresh={vi.fn()} onClose={vi.fn()} onManageWorktrees={vi.fn()}
      snapshot={data} error={null} loading={false} now={2000} connection={fresh} /></ApiProvider>);
    expect(screen.getByRole('button', { name: 'Refresh app resources' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('33.3%')).toBeInTheDocument();
    expect(screen.getByText('12 ms')).toBeInTheDocument();
    expect(screen.getByText('\\\\server\\share')).toHaveAttribute('title', '\\\\server\\share\\folder');
    expect(screen.getByRole('meter', { name: 'Used disk space on \\\\server\\share' })).toHaveAttribute('aria-valuenow', '75');
    expect(screen.getByText('/mnt/data')).toBeInTheDocument();
    expect(screen.getByText('Volume offline')).toBeInTheDocument();
    expect(screen.getByText(/Unavailable \(excluded\)/)).toBeInTheDocument();
    expect(screen.getByText('Cache unreadable')).toBeInTheDocument();
    expect(screen.getByText(/Last scan: 10 entries/)).toBeInTheDocument();
    const table = screen.getByRole('table');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'memory' } });
    expect(within(table).getAllByRole('row').at(-1)!.textContent).toContain('orphan');
    expect(within(table).getAllByRole('row').at(-2)!.textContent).toContain('idle');
    expect(within(table).getAllByRole('row').at(-1)!.textContent).toContain('Parent: —');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'cpu' } });
    expect(within(table).getAllByRole('row').at(-1)!.textContent).toContain('orphan');
    expect(within(table).getAllByRole('row').at(-2)!.textContent).toContain('idle');
    fireEvent.click(within(table).getAllByRole('button', { name: 'Shared storage' })[0]!);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing-matches' } });
    expect(screen.getByText('No matching processes.')).toBeInTheDocument();
  });

  it('reports cleanup outcomes and unexpected failures with generic messages', async () => {
    desktop.enabled = true;
    bridge.clearHttpCache.mockResolvedValueOnce({ status: 'unavailable', error: null }).mockRejectedValueOnce('boom');
    const data = snapshot();
    data.cleanups = [{ id: 'old', category: 'logs', status: 'failed', removedBytes: 0, removedFiles: 0, skippedFiles: 0, error: 'Access denied' }];
    const api = { refreshResourceStorage: vi.fn().mockRejectedValue('x'), cleanResourceStorage: vi.fn().mockRejectedValue('y') };
    setup(data, api);
    expect(screen.getByRole('alert')).toHaveTextContent('Logs: failed · 0 files removed (0 B) · Access denied');
    fireEvent.click(screen.getByRole('button', { name: 'Clear Electron HTTP cache' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean cache' }));
    expect(await screen.findByText('Electron HTTP cache cleanup is unavailable.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Electron HTTP cache' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean cache' }));
    expect(await screen.findByText('Electron HTTP cache cleanup failed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clean logs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clean logs' }));
    expect(await screen.findByText('Cleanup could not start.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh disk usage' }));
    expect(await screen.findByText('Storage scan could not start.')).toBeInTheDocument();
  });

  it('explains missing storage and process data and opens resource trends on demand', () => {
    const data = snapshot();
    data.measuredAt = 9000;
    data.processes.items = [];
    data.processes.error = 'Sampling slowly';
    data.storage.categories = [];
    data.storage.volumes = [];
    data.history = { startedAt: 0, maxGapMs: 1000, error: null, samples: [], storage: [] };
    setup(data);
    expect(screen.getByText('Not yet measured')).toBeInTheDocument();
    expect(screen.getByText('No process measurements available yet.')).toBeInTheDocument();
    expect(screen.getByText('Storage locations have not been loaded yet.')).toBeInTheDocument();
    expect(screen.getByText('Disk capacity has not been measured yet.')).toBeInTheDocument();
    expect(screen.getByText('Sampling slowly')).toBeInTheDocument();
    for (const details of document.querySelectorAll('details.monitor-insights')) {
      (details as HTMLDetailsElement).open = true;
      fireEvent(details, new Event('toggle'));
    }
    expect(screen.getByRole('region', { name: 'Resource history' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Storage history' })).toBeInTheDocument();
  });
  it('ignores host measurements without a usable timestamp and tracks queued cache cleanup', () => {
    const data = snapshot();
    data.cleanups = [{ id: 'c', category: 'cache', status: 'queued', removedBytes: 0, removedFiles: 0, skippedFiles: 0, error: null }];
    const host = { status: 'normal' as const, reasons: [], measuredAt: null as number | null, staleAfterMs: 10_000,
      cpuPercent: 50, freeMemoryBytes: 1, totalMemoryBytes: 2, eventLoopDelayMs: 1 };
    const panel = (resources: typeof host) => <ApiProvider value={{} as ApiClient}><ResourcePanel refresh={vi.fn()} onClose={vi.fn()} onManageWorktrees={vi.fn()}
      snapshot={data} error={null} loading={false} now={2000} connection={{ ...connection, resources }} /></ApiProvider>;
    const view = render(panel(host));
    expect(screen.queryByText('50.0%')).toBeNull();
    view.rerender(panel({ ...host, measuredAt: 1000, staleAfterMs: 500 }));
    expect(screen.queryByText('50.0%')).toBeNull();
    view.rerender(panel({ ...host, measuredAt: 3000 }));
    expect(screen.queryByText('50.0%')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cleaning cache…' })).toBeDisabled();
    expect(screen.getByText(/Cache: queued/)).toHaveAttribute('role', 'status');
  });
});

it('rescans storage and refreshes the measurements', async () => {
  const refreshResourceStorage = vi.fn().mockResolvedValue(undefined);
  const { refresh } = setup(snapshot(), { refreshResourceStorage });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh disk usage' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(refreshResourceStorage).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Refresh disk usage' })).toBeEnabled();
});

describe('resource history insights', () => {
  const history = (): NonNullable<AppResourceSnapshot['history']> => ({
    startedAt: 0, maxGapMs: 60_000, error: 'Sampling paused',
    samples: [{ at: 1000, hostCpu: 5, freeMemory: 2097152, appCpu: null, appMemory: 1048576, eventLoopDelay: 3 }],
    storage: [{ at: 1000, category: 'logs', scope: JSON.stringify(['C:\\app\\logs']), bytes: 2097152 },
      { at: 2000, category: 'logs', scope: JSON.stringify(['C:\\app\\logs']), bytes: null }],
  });

  it('explains unavailable history and switches resource metrics', () => {
    const view = render(<ResourceInsights snapshot={null} />);
    expect(screen.getByText('History is unavailable from this backend.')).toBeInTheDocument();
    view.unmount();
    const data = snapshot();
    data.history = history();
    render(<ResourceInsights snapshot={data} />);
    expect(screen.getByText('Sampling paused')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Resource metric'), { target: { value: 'freeMemory' } });
    expect(screen.getByRole('img', { name: /Host available RAM: 1 measured of 1 points, maximum 2 MiB/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Resource metric'), { target: { value: 'appCpu' } });
    expect(screen.getByText('No measured samples yet.')).toBeInTheDocument();
  });

  it('charts storage history for the selected category scope only', () => {
    const missing = render(<ResourceInsights snapshot={null} storage />);
    expect(screen.getByText('app storage')).toBeInTheDocument();
    missing.unmount();
    const data = snapshot();
    data.history = history();
    data.storage.categories[1].pathDetails = [{ path: 'C:\\app\\logs', bytes: 1, measuredAt: 1, status: 'ready', errors: [] }];
    render(<ResourceInsights snapshot={data} storage />);
    expect(screen.getByRole('region', { name: 'Storage history' })).toBeInTheDocument();
    expect(screen.getByText('No measured samples yet.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Storage category'), { target: { value: 'logs' } });
    expect(screen.getByRole('img', { name: /App logs storage: 1 measured of 2 points, maximum 2 MiB/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Storage category'), { target: { value: 'cache' } });
    expect(screen.getByText('No measured samples yet.')).toBeInTheDocument();
  });
});
