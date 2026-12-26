import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { SystemHealthReport } from '../../lib/types.js';
import { HealthSection } from './health-section.js';

afterEach(cleanup);

function report(overrides: Partial<SystemHealthReport> = {}): SystemHealthReport {
  return {
    generatedAt: '2024-01-01T00:00:00.000Z',
    overall: 'ok',
    checks: [
      { id: 'api', title: 'Backend API', state: 'ok', latencyMs: 1 },
      { id: 'persistence', title: 'Persistence (database)', state: 'down', detail: 'Timed out after 2000ms', latencyMs: 2000 },
    ],
    providers: [
      { id: 'copilot', title: 'GitHub Copilot CLI', installed: true, version: '1.2.3' },
      { id: 'agency', title: 'Agency', installed: false, detail: 'Not installed — installs automatically on first use.' },
    ],
    ...overrides,
  };
}

function makeApi(over: Partial<ApiClient> = {}): Partial<ApiClient> {
  return {
    getSystemHealth: vi.fn().mockResolvedValue(report()),
    checkHealth: vi.fn().mockResolvedValue({ status: 'ok', uptimeMs: 3_661_000 }),
    getConfig: vi.fn().mockResolvedValue({ current: {}, schema: {}, namespaces: [] }),
    getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'copilot', providers: [] }),
    getAgencyStatus: vi.fn().mockResolvedValue({ installed: true }),
    ...over,
  };
}

function renderSection(
  api: Partial<ApiClient>,
  props: Partial<Parameters<typeof HealthSection>[0]> = {},
) {
  return render(
    <ApiProvider value={api as ApiClient}>
      <HealthSection pollMs={0} {...props} />
    </ApiProvider>,
  );
}

it('renders the overall hero, app info, live endpoints, checks, and providers', async () => {
  renderSection(makeApi(), { version: '9.9.9', logDirectory: 'C:/logs' });
  expect(await screen.findByText('All systems operational')).toBeInTheDocument();
  expect(screen.getByText('App version')).toBeInTheDocument();
  expect(screen.getByText('9.9.9')).toBeInTheDocument();
  expect(screen.getByText('1h 1m')).toBeInTheDocument();
  expect(screen.getByText('C:/logs')).toBeInTheDocument();
  expect(screen.getByText('GET /health')).toBeInTheDocument();
  expect(screen.getByText('GET /system-health')).toBeInTheDocument();
  expect(screen.getByText('Backend API')).toBeInTheDocument();
  expect(screen.getByText('Timed out after 2000ms')).toBeInTheDocument();
  expect(screen.getByText('GitHub Copilot CLI')).toBeInTheDocument();
  expect(screen.getByText('v1.2.3')).toBeInTheDocument();
  expect(screen.getByText('Not installed — installs automatically on first use.')).toBeInTheDocument();
});

it('shows a degraded headline', async () => {
  renderSection(makeApi({ getSystemHealth: vi.fn().mockResolvedValue(report({ overall: 'degraded' })) }));
  expect(await screen.findByText('Running with degraded subsystems')).toBeInTheDocument();
});

it('renders a route row even when that endpoint ping fails', async () => {
  renderSection(makeApi({ getConfig: vi.fn().mockRejectedValue(new Error('boom')) }));
  await screen.findByText('All systems operational');
  expect(screen.getByText('GET /config')).toBeInTheDocument();
});

it('still renders live endpoints when the system report is unavailable', async () => {
  renderSection(makeApi({ getSystemHealth: vi.fn().mockRejectedValue(new Error('down')) }));
  await screen.findByText('GET /health');
  expect(screen.getByText('Subsystem report unavailable.')).toBeInTheDocument();
  expect(screen.getByText('Provider report unavailable.')).toBeInTheDocument();
  expect(screen.getByText('System health unknown')).toBeInTheDocument();
  expect(screen.queryByText('All systems operational')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Refresh/ })).toBeEnabled();
});

it('refreshes on demand', async () => {
  const api = makeApi();
  renderSection(api);
  await screen.findByText('All systems operational');
  const before = (api.getSystemHealth as ReturnType<typeof vi.fn>).mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
  await waitFor(() =>
    expect((api.getSystemHealth as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before),
  );
});

it('restarts the app via the desktop bridge', async () => {
  const relaunch = vi.fn().mockResolvedValue(true);
  renderSection(makeApi(), { bridge: { relaunch } });
  await screen.findByText('All systems operational');
  fireEvent.click(screen.getByRole('button', { name: /Restart app/ }));
  await waitFor(() => expect(relaunch).toHaveBeenCalled());
});

it('force restarts through the desktop bridge, even in the embedded System & health card', async () => {
  const forceRestart = vi.fn().mockResolvedValue(true);
  renderSection(makeApi(), { bridge: { forceRestart }, embedded: true });
  await screen.findByText('All systems operational');
  fireEvent.click(screen.getByRole('button', { name: /Force restart/ }));
  await waitFor(() => expect(forceRestart).toHaveBeenCalledTimes(1));
});

it('reveals the log directory when clicked', async () => {
  const revealFile = vi.fn();
  renderSection(makeApi(), { bridge: { revealFile }, logDirectory: 'C:/logs' });
  await screen.findByText('All systems operational');
  fireEvent.click(screen.getByRole('button', { name: /Log directory/ }));
  expect(revealFile).toHaveBeenCalledWith('C:/logs');
});

it('colours endpoint latency tiers, explains failed pings and formats long and short uptimes', async () => {
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const slow = <T,>(ms: number, result: () => Promise<T>) => vi.fn(() => { clock += ms; return result(); });
  try {
    const view = renderSection(makeApi({
      checkHealth: slow(300, () => Promise.resolve({ status: 'ok', uptimeMs: 2 * 86_400_000 + 3_600_000 })),
      getSystemHealth: slow(300, () => Promise.resolve(report())),
      getConfig: slow(100, () => Promise.reject('config offline')),
      getProviderBootstrap: slow(60, () => Promise.resolve({ defaultProvider: 'copilot', providers: [] })),
    } as Partial<ApiClient>));
    expect(await screen.findByText('2d 1h')).toBeInTheDocument();
    expect(view.container.querySelector('.health-endpoint-bar-ok')).not.toBeNull();
    expect(view.container.querySelector('.health-endpoint-bar-slow')).not.toBeNull();
    expect(view.container.querySelector('.health-endpoint-bar-bad')).not.toBeNull();
    expect(screen.getByTitle('config offline')).toBeInTheDocument();
  } finally {
    now.mockRestore();
  }
  cleanup();
  renderSection(makeApi({ checkHealth: vi.fn().mockResolvedValue({ status: 'ok', uptimeMs: 125_000 }) }));
  expect(await screen.findByText('2m 5s')).toBeInTheDocument();
  cleanup();
  renderSection(makeApi({ checkHealth: vi.fn().mockResolvedValue({ status: 'ok', uptimeMs: 9_000 }) }));
  expect(await screen.findByText('9s')).toBeInTheDocument();
});

it('summarizes provider upgrades and failed upgrades as degraded', async () => {
  renderSection(makeApi({
    getSystemHealth: vi.fn().mockResolvedValue(report({
      providers: [
        { id: 'copilot', title: 'GitHub Copilot CLI', installed: true, upgradePhase: 'upgrading' },
        { id: 'claude', title: 'Claude Code', installed: true, version: '2.0.0', upgradePhase: 'error' },
      ],
    })),
  }));
  expect(await screen.findByText('upgrade: upgrading')).toBeInTheDocument();
  expect(screen.getByText('v2.0.0 · upgrade: error')).toBeInTheDocument();
  expect(screen.getByText('Claude Code').parentElement!.querySelector('.health-ic-degraded')).not.toBeNull();
});

it('reports an unreachable health client and an unknown platform when embedded', async () => {
  vi.stubGlobal('navigator', undefined);
  try {
    renderSection(makeApi({ getSystemHealth: vi.fn(() => { throw new Error('client crashed'); }) }), { embedded: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the backend health endpoint');
    expect(screen.getByText('Status unavailable')).toBeInTheDocument();
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'System' })).toHaveClass('sr-only');
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restart app/ })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('polls while visible and skips polls while the window is hidden', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = makeApi();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  try {
    renderSection(api, { pollMs: 15_000 });
    await screen.findByText('All systems operational');
    const loads = (api.getSystemHealth as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.getSystemHealth).toHaveBeenCalledTimes(loads);
    visibility.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect((api.getSystemHealth as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(loads));
  } finally {
    visibility.mockRestore();
    vi.useRealTimers();
  }
});

it('shares one health check between consumers and pings the remaining endpoints one at a time', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let active = 0;
  let peak = 0;
  const track = <T,>(value: T) => vi.fn(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active -= 1;
    return value;
  });
  const api = makeApi({
    getSystemHealth: track(report()),
    checkHealth: track({ status: 'ok', uptimeMs: 1 }),
    getConfig: track({ current: {}, schema: {}, namespaces: [] }),
    getProviderBootstrap: track({ defaultProvider: 'copilot', providers: [] }),
    getAgencyStatus: track({ installed: true }),
  } as unknown as Partial<ApiClient>);
  const requests = () => Object.values(api).reduce((sum, fn) => sum + (fn as ReturnType<typeof vi.fn>).mock.calls.length, 0);
  try {
    render(
      <ApiProvider value={api as ApiClient}>
        <HealthSection pollMs={15_000} />
        <HealthSection pollMs={15_000} embedded />
      </ApiProvider>,
    );
    await waitFor(() => expect(screen.getAllByText('All systems operational')).toHaveLength(2));
    // Two consumers, one check: system + liveness in parallel, then config/bootstrap/agency sequentially.
    expect(api.getSystemHealth).toHaveBeenCalledTimes(1);
    expect(requests()).toBe(5);
    expect(peak).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    await waitFor(() => expect(requests()).toBe(10));
    expect(api.getSystemHealth).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('reuses a fresh shared check for a newly mounted consumer and forces a new one on Refresh', async () => {
  const api = makeApi();
  const first = renderSection(api);
  await screen.findByText('All systems operational');
  first.unmount();
  renderSection(api);
  await screen.findByText('All systems operational');
  expect(api.getSystemHealth).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
  await waitFor(() => expect(api.getSystemHealth).toHaveBeenCalledTimes(2));
});
