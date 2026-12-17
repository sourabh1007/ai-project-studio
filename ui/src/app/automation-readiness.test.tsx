import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from './api-context.js';
import { createApiClient, type ProviderSelectionInfo } from '../lib/api.js';
import { AutomationBoundary, AutomationReadinessProvider } from './automation-readiness.js';
import { CliSection } from '../features/settings/cli-section.js';
import { UNAVAILABLE_FEATURES_KEY } from '../lib/provider-features.js';

afterEach(() => { cleanup(); localStorage.clear(); });

it('shows checking and timeout recovery directly without inventing missing CLI setup', async () => {
  const api = createApiClient();
  let reject!: (error: Error) => void;
  vi.spyOn(api, 'getProviderBootstrap').mockReturnValue(new Promise<ProviderSelectionInfo>((_resolve, fail) => { reject = fail; }));
  render(<ApiProvider value={api}><AutomationReadinessProvider>
    <AutomationBoundary><button>Start agent</button></AutomationBoundary>
  </AutomationReadinessProvider></ApiProvider>);
  expect(screen.getByText('Checking AI readiness')).toBeVisible();
  expect(screen.queryByText('Needs setup')).toBeNull();
  await act(async () => reject(new Error('Request timed out')));
  expect(screen.getByRole('status')).toHaveTextContent('Request timed out');
  expect(screen.getByRole('status').closest('details')).toBeNull();
  expect(screen.getByRole('button', { name: 'Refresh automation readiness' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Choose another CLI' })).toBeVisible();
  expect(screen.queryByText('IDE feature readiness')).toBeNull();
  expect(screen.queryByText('Needs setup')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start agent' })).toBeNull();
});

it('hides unavailable controls by default and reveals them only through Settings without claiming support', async () => {
  const api = createApiClient();
  vi.spyOn(api, 'getProviderBootstrap').mockResolvedValue({
    defaultProvider: 'copilot', selectionRequired: false,
    providers: [{ id: 'copilot', installed: true, automation: { supported: false, reason: 'Policy not verified.' } }],
  });
  const run = vi.fn();
  render(<ApiProvider value={api}><AutomationReadinessProvider>
    <AutomationBoundary><button onClick={run}>Experimental AI action</button></AutomationBoundary>
    <CliSection />
  </AutomationReadinessProvider></ApiProvider>);
  const setting = await screen.findByRole('checkbox', { name: 'Show unavailable IDE features (experimental)' });
  expect(setting).not.toBeChecked();
  expect(screen.queryByRole('button', { name: 'Experimental AI action' })).toBeNull();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(setting);
  expect(await screen.findByRole('button', { name: 'Experimental AI action' })).toBeEnabled();
  expect(run).not.toHaveBeenCalled();
  await waitFor(() => expect(localStorage.getItem(UNAVAILABLE_FEATURES_KEY)).toBe('true'));
  fireEvent.click(setting);
  expect(screen.queryByRole('button', { name: 'Experimental AI action' })).toBeNull();
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: UNAVAILABLE_FEATURES_KEY, newValue: 'true' })));
  expect(await screen.findByRole('button', { name: 'Experimental AI action' })).toBeEnabled();
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null })));
  expect(screen.queryByRole('button', { name: 'Experimental AI action' })).toBeNull();
});

function mount(api = createApiClient()) {
  return render(<ApiProvider value={api}><AutomationReadinessProvider>
    <AutomationBoundary><button>Start agent</button></AutomationBoundary>
  </AutomationReadinessProvider></ApiProvider>);
}

it('times out an unanswered readiness check and retries on refresh', async () => {
  vi.useFakeTimers();
  const api = createApiClient();
  const bootstrap = vi.spyOn(api, 'getProviderBootstrap').mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce('opaque failure');
  mount(api);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.getByRole('status')).toHaveTextContent('could not be confirmed in time');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh automation readiness' })); });
  expect(bootstrap).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('status')).toHaveTextContent('Automation readiness is unknown: opaque failure.');
  vi.useRealTimers();
});

it.each([
  [{ defaultProvider: 'claude', selectionRequired: false, providers: [] }, 'Choose an installed active CLI'],
  [{ defaultProvider: 'copilot', selectionRequired: true, providers: [{ id: 'copilot', installed: true }] }, 'Choose an installed active CLI'],
  [{ defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: false }] }, 'Choose an installed active CLI'],
  [{ defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true, automation: { supported: 'yes' } }] }, 'did not report valid automation readiness'],
  [{ defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true, automation: { supported: false, reason: 42 } }] }, ''],
])('explains why automation is unavailable (%#)', async (info, reason) => {
  const api = createApiClient();
  vi.spyOn(api, 'getProviderBootstrap').mockResolvedValue(info as unknown as ProviderSelectionInfo);
  mount(api);
  expect(await screen.findByText('AI automation is not ready')).toBeVisible();
  if (reason) expect(screen.getByRole('status')).toHaveTextContent(reason);
  else expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('adopts a provider switch immediately and runs children once automation is supported', async () => {
  const api = createApiClient();
  vi.spyOn(api, 'getProviderBootstrap').mockReturnValue(new Promise(() => {}));
  mount(api);
  expect(screen.getByText('Checking AI readiness')).toBeVisible();
  const { PROVIDER_CHANGED } = await import('../lib/provider-selection.js');
  act(() => {
    window.dispatchEvent(new CustomEvent(PROVIDER_CHANGED, { detail: {
      defaultProvider: 'copilot', selectionRequired: false,
      providers: [{ id: 'copilot', installed: true, automation: { supported: true, reason: 'Ready' } }],
    } }));
  });
  expect(screen.getByRole('button', { name: 'Start agent' })).toBeVisible();
  expect(screen.queryByLabelText('Automation unavailable')).toBeNull();
});

it('opens the CLI picker and re-checks readiness when it closes', async () => {
  const api = createApiClient();
  const bootstrap = vi.spyOn(api, 'getProviderBootstrap').mockRejectedValue(new Error('down'));
  mount(api);
  fireEvent.click(await screen.findByRole('button', { name: 'Choose another CLI' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(bootstrap.mock.calls.length).toBeGreaterThanOrEqual(2);
});

it('renders children directly without a readiness provider', () => {
  render(<AutomationBoundary><button>Standalone</button></AutomationBoundary>);
  expect(screen.getByRole('button', { name: 'Standalone' })).toBeVisible();
});

it('shows no readiness notice outside a readiness provider', async () => {
  const { AutomationReadinessNotice } = await import('./automation-readiness.js');
  const { container } = render(<AutomationReadinessNotice />);
  expect(container).toBeEmptyDOMElement();
});
