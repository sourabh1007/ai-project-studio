import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from './app/api-context.js';
import { App } from './App.js';
import type { ApiClient } from './lib/api.js';

const h = vi.hoisted(() => ({
  terminalKeyDown: vi.fn(),
  applyZoom: vi.fn(),
}));

vi.mock('./hooks/use-usage-stream.js', () => ({
  useLiveStreamConnection: () => undefined,
  useUsageStream: () => ({
    sessions: {},
    usageByKey: {},
    repositoryContexts: {},
    prReviews: {},
    contextStatus: {},
    automations: {},
    subagents: {},
    reviewBoardActivity: {},
    fileChangesBySession: {},
  }),
}));
vi.mock('./hooks/use-theme.js', () => ({
  useTheme: () => ({ mode: 'dark', theme: 'dark', cycle: () => {} }),
}));
vi.mock('./hooks/use-global-clipboard.js', () => ({
  useGlobalClipboard: () => null,
}));
vi.mock('./hooks/use-ide-usage.js', () => ({
  useIdeUsage: () => ({ totals: { nanoAiu: 0 } }),
}));
vi.mock('./hooks/use-plan-usage.js', () => ({
  usePlanUsage: () => ({ status: 'ready', usage: null, error: null }),
}));
vi.mock('./hooks/use-activity.js', () => ({
  useActivity: () => ({ pending: 0, error: null, label: null }),
}));
vi.mock('./hooks/use-ui-preferences.js', () => ({
  useApplyUiPreferences: () => undefined,
  applyUiZoomCommand: h.applyZoom,
}));
vi.mock('./components/command-palette.js', () => ({
  CommandPalette: ({
    open,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
  }) =>
    open ? (
      <div role="dialog" aria-modal="true" aria-label="Command palette">
        <input aria-label="Command palette search" />
        <button type="button" onClick={onClose}>Close palette</button>
      </div>
    ) : null,
}));
vi.mock('./components/shortcuts-sheet.js', () => ({
  ShortcutsSheet: () => null,
}));
vi.mock('./features/network-center/network-center.js', () => ({
  NetworkCenter: () => null,
}));
vi.mock('./features/status-bar/meta-model-status.js', () => ({
  MetaModelStatus: () => null,
}));
vi.mock('./components/plan-usage-indicator.js', () => ({
  PlanUsageIndicator: () => null,
}));
vi.mock('./components/top-loading-bar.js', () => ({
  TopLoadingBar: () => null,
}));
vi.mock('./components/connection-banner.js', () => ({
  ConnectionBanner: () => null,
}));
vi.mock('./features/updates/update-banner.js', () => ({
  UpdateBanner: () => null,
}));
vi.mock('./components/view-skeleton.js', () => ({
  ViewSkeleton: () => <div>Loading…</div>,
}));
vi.mock('./features/settings/settings-view.js', () => ({
  SettingsView: () => <div>Settings panel</div>,
}));
vi.mock('./features/skills/skills-manager.js', () => ({
  SkillsManager: () => <div>Skills panel</div>,
}));
vi.mock('./features/mcp/mcp-manager.js', () => ({
  McpManager: () => <div>MCP panel</div>,
}));
vi.mock('./features/automations/automations-view.js', () => ({
  AutomationsView: () => <div>Monitors panel</div>,
}));
vi.mock('./features/workspace/workspace-view.js', () => ({
  WorkspaceView: () => (
    <div>
      <input
        aria-label="Terminal shell"
        className="xterm-helper-textarea"
        onKeyDown={(event) => h.terminalKeyDown(event.key)}
      />
    </div>
  ),
}));

function apiClient(): ApiClient {
  return {
    listFeatures: vi.fn().mockResolvedValue([]),
    listRepos: vi.fn().mockResolvedValue([]),
    listSessions: vi.fn().mockResolvedValue([]),
    getAgencyStatus: vi.fn().mockResolvedValue({ installed: false }),
    getProviderBootstrap: vi.fn().mockResolvedValue({
      defaultProvider: 'copilot',
      providers: [],
      microsoftSignedIn: false,
    }),
  } as unknown as ApiClient;
}

function renderApp(client = apiClient()) {
  return render(
    <ApiProvider value={client}>
      <App />
    </ApiProvider>,
  );
}

describe('App keyboard ownership and navigation semantics', () => {
  beforeEach(() => {
    h.terminalKeyDown.mockReset();
    h.applyZoom.mockReset();
    window.localStorage.clear();
    delete (globalThis as { desktop?: unknown }).desktop;
  });

  it('starts with a skip link to the labelled main landmark and labels the status bar', async () => {
    renderApp();
    await screen.findByRole('textbox', { name: 'Terminal shell' });
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(document.querySelector('a, button, input, [tabindex]')).toBe(skip);
    const main = screen.getByRole('main', { name: 'Workspace' });
    expect(skip).toHaveAttribute('href', '#main-content');
    fireEvent.click(skip);
    expect(main).toHaveFocus();
    expect(screen.getByRole('contentinfo', { name: 'Status bar' })).toBeInTheDocument();
  });

  it('owns Ctrl/Cmd zoom chords and View-menu zoom commands only in the desktop shell', async () => {
    let menuZoom: ((command: 'in' | 'out' | 'reset') => void) | undefined;
    const stop = vi.fn();
    (globalThis as { desktop?: unknown }).desktop = {
      setZoomFactor: vi.fn(),
      onZoomCommand: (callback: typeof menuZoom) => { menuZoom = callback; return stop; },
    };
    const view = renderApp();
    const shell = await screen.findByRole('textbox', { name: 'Terminal shell' });
    shell.focus();
    fireEvent.keyDown(shell, { key: '=', ctrlKey: true });
    fireEvent.keyDown(shell, { key: '-', metaKey: true });
    fireEvent.keyDown(shell, { key: '0', ctrlKey: true });
    expect(h.applyZoom.mock.calls).toEqual([['in'], ['out'], ['reset']]);
    expect(h.terminalKeyDown).not.toHaveBeenCalled();
    menuZoom?.('in');
    expect(h.applyZoom).toHaveBeenLastCalledWith('in');
    view.unmount();
    expect(stop).toHaveBeenCalled();

    delete (globalThis as { desktop?: unknown }).desktop;
    h.applyZoom.mockReset();
    renderApp();
    const browserShell = await screen.findByRole('textbox', { name: 'Terminal shell' });
    browserShell.focus();
    fireEvent.keyDown(browserShell, { key: '=', ctrlKey: true });
    expect(h.applyZoom).not.toHaveBeenCalled();
    expect(h.terminalKeyDown).toHaveBeenCalledWith('=');
  });

  it('places the CLI picker immediately above theme and captures the platform shortcut from the focused terminal', async () => {
    renderApp();
    const shell = await screen.findByRole('textbox', { name: 'Terminal shell' });
    const picker = screen.getByRole('button', { name: 'Choose active CLI' });
    const groupButtons: HTMLElement[] = [...(picker.closest('.activitybar-group')?.querySelectorAll('button') ?? [])];
    expect(groupButtons[groupButtons.indexOf(picker) + 1]).toHaveAccessibleName('Theme: Dark');
    shell.focus();
    fireEvent.keyDown(shell, { key: 'L', ctrlKey: true, shiftKey: true, isComposing: true });
    expect(screen.queryByRole('dialog', { name: 'Choose active CLI' })).toBeNull();
    h.terminalKeyDown.mockClear();
    fireEvent.keyDown(shell, { key: 'L', metaKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Choose active CLI' })).toBeInTheDocument();
    expect(h.terminalKeyDown).not.toHaveBeenCalled();
  });

  it('persists disabled and alternative CLI shortcuts without intercepting the default', async () => {
    window.localStorage.setItem('cw-cli-shortcut', JSON.stringify('y'));
    renderApp();
    await screen.findByRole('textbox', { name: 'Terminal shell' });
    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Choose active CLI' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Y', ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Choose active CLI' })).toBeInTheDocument();
  });

  it('keeps the picker clickable when shortcuts are disabled and leaves ordinary composers untouched', async () => {
    window.localStorage.setItem('cw-cli-shortcut', JSON.stringify('off'));
    renderApp();
    await screen.findByRole('textbox', { name: 'Terminal shell' });
    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Choose active CLI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Choose active CLI' }));
    expect(await screen.findByRole('dialog', { name: 'Choose active CLI' })).toBeInTheDocument();
  });

  it('hides and restores the icon dock without removing the workspace and remembers the choice', async () => {
    const first = renderApp();
    await screen.findByRole('textbox', { name: 'Terminal shell' });
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide icon dock' }));
    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Terminal shell' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show icon dock' })).toHaveAttribute('aria-expanded', 'false');
    expect(window.localStorage.getItem('cw-dock-visible')).toBe('false');
    first.unmount();
    renderApp();
    await screen.findByRole('textbox', { name: 'Terminal shell' });
    expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show icon dock' }));
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(window.localStorage.getItem('cw-dock-visible')).toBe('true');
  });

  it('handles app-owned shortcuts before terminal inputs and leaves Ctrl+C alone', async () => {
    renderApp();
    const shell = await screen.findByRole('textbox', { name: 'Terminal shell' });
    shell.focus();

    fireEvent.keyDown(shell, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    expect(h.terminalKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(shell, { key: 'c', ctrlKey: true });
    expect(h.terminalKeyDown).toHaveBeenCalledWith('c');
  });

  it('lets an open dialog own the keyboard so app shortcuts do not toggle underneath it', async () => {
    renderApp();
    const shell = await screen.findByRole('textbox', { name: 'Terminal shell' });
    fireEvent.keyDown(shell, { key: 'k', ctrlKey: true });

    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    const search = screen.getByRole('textbox', { name: 'Command palette search' });
    fireEvent.keyDown(search, { key: 'p', ctrlKey: true });

    expect(palette).toBeInTheDocument();
  });

  it('announces the current view and explorer expansion state', async () => {
    renderApp();

    const explorer = screen.getByRole('button', { name: 'Explorer' });
    const settings = screen.getByRole('button', { name: 'Settings' });
    expect(explorer).toHaveAttribute('aria-current', 'page');
    expect(explorer).toHaveAttribute('aria-expanded', 'true');
    expect(settings).not.toHaveAttribute('aria-current');

    fireEvent.click(settings);
    expect(await screen.findByText('Settings panel')).toBeInTheDocument();
    expect(settings).toHaveAttribute('aria-current', 'page');
    expect(explorer).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(explorer);
    expect(await screen.findByRole('textbox', { name: 'Terminal shell' })).toBeInTheDocument();
    expect(explorer).toHaveAttribute('aria-current', 'page');
    expect(explorer).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(explorer);
    expect(explorer).toHaveAttribute('aria-expanded', 'false');
  });
});
