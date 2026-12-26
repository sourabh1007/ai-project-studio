import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from './app/api-context.js';
import { App } from './App.js';
import type { ApiClient } from './lib/api.js';
import { initialLiveState } from './lib/stream.js';
import { CLI_SHORTCUT_CHANGED, PROVIDER_CHANGED, PROVIDER_PREFERENCES_CHANGED } from './lib/provider-selection.js';
import { OPEN_METASESSIONS_EVENT } from './lib/metasession-view.js';
import { OPEN_PROMPT_SETTINGS_EVENT } from './features/settings/prompts-nav.js';
import { OPEN_PROMPT_USAGE_EVENT } from './features/usage/prompt-usage.js';
import { OPEN_TOOL_OWNER_EVENT } from './features/settings/tools-section.js';
import { notify } from './lib/toasts.js';
import { failActivity } from './lib/activity.js';
import { getNotificationCenter } from './lib/notification-center.js';
import { reviewBoardRunStore } from './features/review-board-page/review-board-run-store.js';
import type { ActiveSessionEntry } from './features/active-sessions/active-session-types.js';

const h = vi.hoisted(() => ({
  theme: { mode: 'dark', theme: 'dark' },
  clipboardError: null as string | null,
  ideUsage: { totals: { nanoAiu: 2e9 } } as null | { totals: { nanoAiu: number } },
  bridge: undefined as unknown,
  workspaceProps: null as null | Record<string, unknown>,
}));

vi.mock('./hooks/use-usage-stream.js', () => ({ useLiveStreamConnection: () => undefined, useUsageStream: () => initialLiveState }));
vi.mock('./hooks/use-theme.js', () => ({
  useTheme: () => ({ ...h.theme, cycle: vi.fn(), toggle: vi.fn(), setMode: vi.fn() }),
}));
vi.mock('./hooks/use-global-clipboard.js', () => ({ useGlobalClipboard: () => h.clipboardError }));
vi.mock('./hooks/use-ide-usage.js', () => ({ useIdeUsage: () => h.ideUsage }));
vi.mock('./hooks/use-plan-usage.js', () => ({ usePlanUsage: () => ({ status: 'capturing', usage: null, error: null }) }));
vi.mock('./hooks/use-ui-preferences.js', () => ({ useApplyUiPreferences: () => undefined }));
vi.mock('./hooks/use-connection-status.js', () => ({ useConnectionStatus: () => ({ state: 'online' }) }));
vi.mock('./hooks/use-microsoft-identity.js', () => ({ useMicrosoftIdentitySync: () => undefined }));
vi.mock('./hooks/use-metasession-health.js', () => ({ useMetasessionHealthAlerts: () => undefined }));
vi.mock('./lib/toasts.js', async (original) => ({ ...(await original<object>()), notify: vi.fn() }));
vi.mock('./lib/activity.js', async (original) => ({ ...(await original<object>()), failActivity: vi.fn() }));
vi.mock('./lib/desktop-bridge.js', () => ({ desktopBridge: () => h.bridge }));
vi.mock('./features/review-board-page/review-board-run-store.js', () => ({ reviewBoardRunStore: { enqueueBulk: vi.fn() } }));
vi.mock('./components/command-palette.js', () => ({
  CommandPalette: ({ open, commands }: { open: boolean; commands: Array<{ id: string; title: string; run: () => void }> }) =>
    open ? <div role="dialog" aria-label="Command palette">
      {commands.map((command) => <button key={command.id} onClick={command.run}>{command.title}</button>)}
    </div> : null,
}));
vi.mock('./components/shortcuts-sheet.js', () => ({
  ShortcutsSheet: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? <button onClick={onClose}>Close shortcuts</button> : null,
}));
vi.mock('./components/connection-banner.js', () => ({ ConnectionBanner: () => null }));
vi.mock('./components/plan-usage-indicator.js', () => ({ PlanUsageIndicator: () => null }));
vi.mock('./components/toaster.js', () => ({ Toaster: () => null }));
vi.mock('./features/monitoring/monitoring-host.js', () => ({
  MonitoringProvider: ({ children, onOpen, onCapacity }: { children: ReactNode; onOpen: (tab: unknown) => void; onCapacity: () => void }) => <>
    <button onClick={() => onOpen({ kind: 'monitor', id: 'm1', label: 'Monitor tab' })}>Open monitored tab</button>
    <button onClick={onCapacity}>Open capacity</button>
    {children}
  </>,
}));
vi.mock('./features/ide-control/ide-command-host.js', () => ({ IdeCommandHost: () => null }));
vi.mock('./features/notifications/notifications-host.js', () => ({ NotificationsHost: () => null }));
vi.mock('./features/status-bar/active-sessions-status.js', () => ({
  ActiveSessionsStatus: ({ onOpen }: { onOpen: (entry: ActiveSessionEntry) => void }) => <>
    <button onClick={() => onOpen({ kind: 'meta', sessionId: 'x', label: 'IDE' } as ActiveSessionEntry)}>Open IDE session</button>
    <button onClick={() => onOpen({ kind: 'session', sessionId: null, label: 'Ghost' } as ActiveSessionEntry)}>Open ghost session</button>
    <button onClick={() => onOpen({ kind: 'session', sessionId: 'meta-1', label: 'Meta' } as ActiveSessionEntry)}>Open meta session</button>
    <button onClick={() => onOpen({ kind: 'session', sessionId: 'broken', label: 'Broken' } as ActiveSessionEntry)}>Open broken session</button>
    <button onClick={() => onOpen({ kind: 'session', sessionId: 'live', label: 'Live' } as ActiveSessionEntry)}>Open live session</button>
  </>,
}));
vi.mock('./features/status-bar/resource-status.js', () => ({
  ResourceStatus: ({ onManageWorktrees }: { onManageWorktrees: () => void }) => <button onClick={onManageWorktrees}>Manage worktrees</button>,
}));
vi.mock('./features/status-bar/meta-model-status.js', () => ({ MetaModelStatus: () => null }));
vi.mock('./features/status-bar/activity-status.js', () => ({ ActivityStatus: () => null }));
vi.mock('./features/account/account-button.js', () => ({ AccountButton: () => null }));
vi.mock('./features/updates/update-banner.js', () => ({ UpdateBanner: () => null }));
vi.mock('./features/updates/agency-update-popup.js', () => ({ AgencyUpdatePopup: () => <p>Agency update popup</p> }));
vi.mock('./features/workspace/feature-deletion-status.js', () => ({ FeatureDeletionStatus: () => null }));
vi.mock('./features/network-center/network-center.js', () => ({
  NetworkCenter: ({ open, onClose }: { open: boolean; onClose: () => void }) => open ? <button onClick={onClose}>Close network center</button> : null,
}));
vi.mock('./features/bootstrap/cli-selector.js', () => ({
  CliSelector: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>Close CLI selector</button>,
}));
vi.mock('./features/workspace/workspace-view.js', () => ({
  WorkspaceView: (props: Record<string, unknown> & {
    onToggleSidebar: () => void; onLaunchConsumed: () => void; onMonitoringOrigin: (restore: () => void, key: string) => void;
  }) => {
    h.workspaceProps = props;
    return <div>
      <p>Workspace sidebar {String(props.sidebarOpen)}</p>
      <button onClick={props.onToggleSidebar}>Toggle sidebar from workspace</button>
      <button onClick={props.onLaunchConsumed}>Consume launch</button>
      <button onClick={() => props.onMonitoringOrigin(restoreSpy, 'owner-1')}>Capture origin</button>
    </div>;
  },
}));
const restoreSpy = vi.fn();
vi.mock('./features/planner/planner-view.js', () => ({
  PlannerView: ({ onLaunch }: { onLaunch: (intent: unknown) => void }) => <button onClick={() => onLaunch({ kind: 'task' })}>Launch from planner</button>,
}));
vi.mock('./features/settings/settings-view.js', () => ({
  SettingsView: ({ worktreesRequest, capacityRequest }: { worktreesRequest?: number; capacityRequest?: number }) =>
    <p>Settings view {String(worktreesRequest)} {String(capacityRequest)}</p>,
}));
vi.mock('./features/skills/skills-manager.js', () => ({ SkillsManager: () => <p>Skills view</p> }));
vi.mock('./features/mcp/mcp-manager.js', () => ({ McpManager: () => <p>MCP view</p> }));
vi.mock('./features/automations/automations-view.js', () => ({ AutomationsView: () => <p>Monitors view</p> }));
vi.mock('./features/usage/usage-view.js', () => ({
  UsageView: ({ promptTarget }: { promptTarget?: { promptRef: string } }) => <p>Usage view {promptTarget?.promptRef ?? 'none'}</p>,
}));
vi.mock('./features/agents/agents-view.js', () => ({ AgentsView: () => <p>Agents view</p> }));

function client(overrides: Partial<Record<keyof ApiClient, unknown>> = {}): ApiClient {
  return {
    getPendingReviewBoards: vi.fn().mockResolvedValue(['f1']),
    getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'copilot', providers: [] }),
    getSession: vi.fn(async (id: string) => {
      if (id === 'broken') throw 'gone';
      return id === 'meta-1' ? { id, kind: 'meta', status: 'running' } : { id, kind: 'dev', status: 'running' };
    }),
    ...overrides,
  } as unknown as ApiClient;
}

function renderApp(api = client()) {
  return render(<ApiProvider value={api}><App /></ApiProvider>);
}

const statusLabel = () => document.querySelector('.statusbar-accent')!.textContent;
const ctrl = (key: string, shiftKey = false) => fireEvent.keyDown(window, { key, ctrlKey: true, shiftKey });

beforeEach(() => {
  h.theme = { mode: 'dark', theme: 'dark' };
  h.clipboardError = null;
  h.ideUsage = { totals: { nanoAiu: 2e9 } };
  h.bridge = undefined;
  vi.mocked(notify).mockClear();
  vi.mocked(failActivity).mockClear();
  vi.mocked(reviewBoardRunStore.enqueueBulk).mockClear();
  restoreSpy.mockClear();
});
afterEach(() => window.localStorage.clear());

describe('App shell', () => {
  it('restores pending reviews, opens the last non-workspace view and reports clipboard failures', async () => {
    window.localStorage.setItem('cw-active-view', JSON.stringify('planner'));
    h.clipboardError = 'Copy failed (denied).';
    h.theme = { mode: 'light', theme: 'light' };
    h.ideUsage = null;
    const api = client();
    renderApp(api);
    expect(await screen.findByRole('button', { name: 'Launch from planner' })).toBeInTheDocument();
    expect(statusLabel()).toBe('Task Tracker');
    await waitFor(() => expect(reviewBoardRunStore.enqueueBulk).toHaveBeenCalledWith(['f1'], api));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Copy failed' }));
    expect(screen.getByText(/0\.00 IDE AI|0 IDE AI/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Launch from planner' }));
    expect(statusLabel()).toBe('Workspace');
    await waitFor(() => expect(h.workspaceProps?.launch).toMatchObject({ intent: { kind: 'task' }, nonce: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Task Tracker' }));
    fireEvent.click(screen.getByRole('button', { name: 'Launch from planner' }));
    await waitFor(() => expect(h.workspaceProps?.launch).toMatchObject({ nonce: 2 }));
    fireEvent.click(screen.getByRole('button', { name: 'Consume launch' }));
    expect(h.workspaceProps?.launch).toBeNull();
  });

  it('reports pending-review restore failures', async () => {
    renderApp(client({ getPendingReviewBoards: vi.fn().mockRejectedValue(new Error('board store offline')) }));
    await waitFor(() => expect(failActivity).toHaveBeenCalledWith('board store offline'));
    vi.mocked(failActivity).mockClear();
    renderApp(client({ getPendingReviewBoards: vi.fn().mockRejectedValue('opaque') }));
    await waitFor(() => expect(failActivity).toHaveBeenCalledWith('Could not restore pending PR reviews.'));
  });

  it('navigates with the dock, keyboard cycling, palette commands and owner events', async () => {
    renderApp();
    await screen.findByText(/Workspace sidebar/);
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Agents' }));
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
    expect(await screen.findByText('Agents view')).toBeInTheDocument();
    expect(statusLabel()).toBe('Agents');
    fireEvent.click(screen.getByRole('button', { name: 'Task Tracker' }));
    expect(statusLabel()).toBe('Task Tracker');
    ctrl('Tab', true);
    expect(statusLabel()).toBe('Workspace');
    ctrl('Tab', true);
    expect(statusLabel()).toBe('Settings');
    ctrl('Tab');
    expect(statusLabel()).toBe('Workspace');
    ctrl('Tab');
    expect(statusLabel()).toBe('Task Tracker');
    ctrl(',');
    expect(statusLabel()).toBe('Settings');

    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }));
    const palette = () => screen.getByRole('dialog', { name: 'Command palette' });
    fireEvent.click(within(palette()).getByRole('button', { name: 'Open Explorer' }));
    expect(statusLabel()).toBe('Workspace');
    fireEvent.click(within(palette()).getByRole('button', { name: 'Choose active CLI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close CLI selector' }));
    fireEvent.click(within(palette()).getByRole('button', { name: 'Open Network Activity Center' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close network center' }));
    fireEvent.click(within(palette()).getByRole('button', { name: 'Toggle Sidebar' }));
    expect(screen.getByText('Workspace sidebar false')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar from workspace' }));
    expect(screen.getByText('Workspace sidebar true')).toBeInTheDocument();
    fireEvent.click(within(palette()).getByRole('button', { name: 'Toggle Icon Dock' }));
    expect(document.getElementById('icon-dock')).not.toBeVisible();
    fireEvent.click(within(palette()).getByRole('button', { name: 'Show Keyboard Shortcuts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close shortcuts' }));
    expect(screen.queryByRole('button', { name: 'Close shortcuts' })).toBeNull();
    fireEvent.click(within(palette()).getByRole('button', { name: 'Open Notifications' }));
    expect(getNotificationCenter().openRequest).toEqual({ count: 1, mode: 'open' });
    ctrl('N', true);
    expect(getNotificationCenter().openRequest).toEqual({ count: 2, mode: 'toggle' });

    act(() => { window.dispatchEvent(new CustomEvent(OPEN_TOOL_OWNER_EVENT, { detail: 'elsewhere' })); });
    expect(statusLabel()).toBe('Workspace');
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_TOOL_OWNER_EVENT, { detail: 'mcp' })); });
    expect(statusLabel()).toBe('MCP Servers');
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_PROMPT_USAGE_EVENT, { detail: '' })); });
    expect(statusLabel()).toBe('MCP Servers');
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_PROMPT_USAGE_EVENT, { detail: 'review.prompt' })); });
    expect(await screen.findByText('Usage view review.prompt')).toBeInTheDocument();
    act(() => { window.dispatchEvent(new Event(OPEN_PROMPT_SETTINGS_EVENT)); });
    expect(statusLabel()).toBe('Settings');
    fireEvent.click(screen.getByRole('button', { name: 'Manage worktrees' }));
    expect(await screen.findByText('Settings view 1 undefined')).toBeInTheDocument();
    act(() => { window.dispatchEvent(new Event(OPEN_METASESSIONS_EVENT)); });
    expect(screen.getByText('Settings view 1 1')).toBeInTheDocument();
    const transition = screen.getByText('Settings view 1 1').closest('.view-transition')!;
    fireEvent.animationEnd(transition.firstElementChild ?? transition);
    fireEvent.animationEnd(transition);
    fireEvent.animationEnd(transition);
    expect(transition).not.toHaveClass('is-entering');
  });

  it('follows provider, shortcut and agency availability events', async () => {
    renderApp();
    await screen.findByText(/Workspace sidebar/);
    expect(screen.queryByText('Agency update popup')).toBeNull();
    act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_PREFERENCES_CHANGED, { detail: { providers: [{ id: 'agency' }] } })); });
    expect(screen.getByText('Agency update popup')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_CHANGED, { detail: { defaultProvider: 'claude', resumeSession: false } })); });
    expect(statusLabel()).toBe('Workspace');
    expect(h.workspaceProps?.providerSwitch).toMatchObject({ providerId: 'claude', nonce: 1, resumeSession: false });
    act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_CHANGED, { detail: { defaultProvider: 'copilot' } })); });
    expect(h.workspaceProps?.providerSwitch).toMatchObject({ providerId: 'copilot', nonce: 2 });
    act(() => { window.dispatchEvent(new CustomEvent(CLI_SHORTCUT_CHANGED, { detail: 'bogus' })); });
    act(() => { window.dispatchEvent(new CustomEvent(CLI_SHORTCUT_CHANGED, { detail: 'y' })); });
    expect(window.localStorage.getItem('cw-cli-shortcut')).toBe('"y"');
  });

  it('opens active terminals and explains sessions that cannot be opened', async () => {
    renderApp();
    await screen.findByText(/Workspace sidebar/);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    for (const [name, message] of [
      ['Open IDE session', 'IDE sessions can only be opened in the read-only debugger.'],
      ['Open ghost session', 'IDE sessions can only be opened in the read-only debugger.'],
      ['Open meta session', 'This session is no longer an active workspace terminal.'],
      ['Open broken session', 'Could not open active session. Refresh the list and retry.'],
    ] as const) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
      expect(failActivity).toHaveBeenLastCalledWith(message);
    }
    expect(statusLabel()).toBe('Settings');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open live session' })); });
    expect(statusLabel()).toBe('Workspace');
    expect(h.workspaceProps?.reopen).toMatchObject({ tab: { kind: 'session', id: 'live', label: 'Live' }, label: 'Live' });
  });

  it('reopens popped-in tabs and returns to the monitoring origin', async () => {
    let onReturn!: (payload: unknown) => void;
    h.bridge = { windows: { onReturn: (callback: typeof onReturn) => { onReturn = callback; return () => {}; } } };
    renderApp();
    await screen.findByText(/Workspace sidebar/);
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    act(() => onReturn(undefined));
    act(() => onReturn({ tab: { id: 7 } }));
    expect(statusLabel()).toBe('Usage');
    act(() => onReturn({ tab: { kind: 'file', id: 'f', label: 'File' }, label: 42 }));
    expect(statusLabel()).toBe('Workspace');
    expect(h.workspaceProps?.reopen).toMatchObject({ tab: { id: 'f' }, label: '' });
    act(() => onReturn({ tab: { kind: 'file', id: 'g' }, label: 'Named' }));
    expect(h.workspaceProps?.reopen).toMatchObject({ label: 'Named' });

    fireEvent.click(screen.getByRole('button', { name: 'Capture origin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open monitored tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open capacity' }));
    expect(await screen.findByText('Settings view undefined 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Return to monitoring' }));
    expect(restoreSpy).toHaveBeenCalledOnce();
    expect(statusLabel()).toBe('Workspace');
    expect(screen.queryByRole('button', { name: 'Return to monitoring' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open monitored tab' }));
    expect(statusLabel()).toBe('Workspace');
    fireEvent.click(screen.getByRole('button', { name: 'Return to monitoring' }));
    expect(statusLabel()).toBe('Skills');
    expect(restoreSpy).toHaveBeenCalledOnce();
  });
});
