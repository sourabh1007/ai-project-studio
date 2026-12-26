import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { preloadableView, warmViewsWhenIdle } from './app/lazy-view.js';
import { MonitoringProvider } from './features/monitoring/monitoring-host.js';
import { IdeCommandHost, type IdeCommandHostControls } from './features/ide-control/ide-command-host.js';
import { publishScreen } from './lib/ide-commands.js';
import { PageCacheProvider, PageVisibility } from './app/page-cache.js';
import { useApi } from './app/api-context.js';
import { failActivity } from './lib/activity.js';
import { reviewBoardRunStore } from './features/review-board-page/review-board-run-store.js';
import { ActiveSessionsStatus } from './features/status-bar/active-sessions-status.js';
import type { ActiveSessionEntry } from './features/active-sessions/active-session-types.js';
import { useLiveStreamConnection } from './hooks/use-usage-stream.js';
import { useLiveSelector } from './lib/live-store.js';
import type { ComponentProps } from 'react';
import { useTheme } from './hooks/use-theme.js';
import { useGlobalClipboard } from './hooks/use-global-clipboard.js';
import { themeModeLabel } from './lib/theme.js';
import { useIdeUsage } from './hooks/use-ide-usage.js';
import { usePlanUsage } from './hooks/use-plan-usage.js';
import { liveSignal } from './lib/stream.js';
import { formatAic } from './lib/format.js';
import { ConnectionBanner } from './components/connection-banner.js';
import { BrandMark } from './components/brand-mark.js';
import { Tooltip } from './components/tooltip.js';
import { AccountButton } from './features/account/account-button.js';
import { UpdateBanner } from './features/updates/update-banner.js';
import { OperationNoticeBanner } from './components/operation-notice-banner.js';
import { Toaster } from './components/toaster.js';
import { NotificationsHost } from './features/notifications/notifications-host.js';
import { requestNotificationCenter } from './lib/notification-center.js';
import { notify } from './lib/toasts.js';
import { useMetasessionHealthAlerts } from './hooks/use-metasession-health.js';
import { OPEN_METASESSIONS_EVENT } from './lib/metasession-view.js';
import { FeatureDeletionStatus } from './features/workspace/feature-deletion-status.js';
import { AgencyUpdatePopup } from './features/updates/agency-update-popup.js';
import { OPEN_PROMPT_SETTINGS_EVENT } from './features/settings/prompts-nav.js';
import { OPEN_PROMPT_USAGE_EVENT, type PromptUsageTarget } from './features/usage/prompt-usage.js';
import { OPEN_TOOL_OWNER_EVENT } from './features/settings/tools-section.js';
import { ViewSkeleton } from './components/view-skeleton.js';
import { ViewErrorBoundary } from './components/view-error-boundary.js';
import { useMicrosoftIdentitySync } from './hooks/use-microsoft-identity.js';
import { CliSelector } from './features/bootstrap/cli-selector.js';
import { CLI_SHORTCUT_CHANGED, CLI_SHORTCUT_KEY, PROVIDER_CHANGED, cliShortcutBinding, cliShortcutLabel, isCliShortcut, ownsCliShortcut, type CliShortcut, type ProviderSelectionChange } from './lib/provider-selection.js';
import { useProviderBootstrap } from './hooks/use-provider-bootstrap.js';
import { focusViewHeading } from './app/view-focus.js';

// Heavy views are code-split so the initial bundle stays small. Each view is
// warmed during idle time after startup (and on hover/focus of its dock icon),
// so switching windows renders immediately instead of waiting for a chunk.
const VIEWS = {
  workspace: preloadableView(() => import('./features/workspace/workspace-view.js'), (m) => m.WorkspaceView),
  settings: preloadableView(() => import('./features/settings/settings-view.js'), (m) => m.SettingsView),
  skills: preloadableView(() => import('./features/skills/skills-manager.js'), (m) => m.SkillsManager),
  mcp: preloadableView(() => import('./features/mcp/mcp-manager.js'), (m) => m.McpManager),
  automations: preloadableView(() => import('./features/automations/automations-view.js'), (m) => m.AutomationsView),
  usage: preloadableView(() => import('./features/usage/usage-view.js'), (m) => m.UsageView),
  agents: preloadableView(() => import('./features/agents/agents-view.js'), (m) => m.AgentsView),
  planner: preloadableView(() => import('./features/planner/planner-view.js'), (m) => m.PlannerView),
};
const WorkspaceView = VIEWS.workspace.Component;
const SettingsView = VIEWS.settings.Component;
const SkillsManager = VIEWS.skills.Component;
const McpManager = VIEWS.mcp.Component;
const AutomationsView = VIEWS.automations.Component;
const UsageView = VIEWS.usage.Component;
const AgentsView = VIEWS.agents.Component;
const PlannerView = VIEWS.planner.Component;
/** Hover/focus intent on a dock icon starts loading that view's code. */
function prefetchView(id: keyof typeof VIEWS) {
  const preload = () => { void VIEWS[id].preload().catch(() => undefined); };
  return { onPointerEnter: preload, onFocus: preload };
}

// Small live-bound leaves: each selects only what it shows, so a stream event
// re-renders the leaf instead of the whole shell.
function LiveUsageView(props: Omit<ComponentProps<typeof UsageView>, 'signal'>) {
  return <UsageView {...props} signal={useLiveSelector(liveSignal)} />;
}

function LiveConnectionBanner({ status }: { status: NonNullable<ComponentProps<typeof ConnectionBanner>>['status'] }) {
  const interrupted = useLiveSelector((live) => live.streamInterrupted);
  const truncated = useLiveSelector((live) => live.liveCacheTruncated);
  return <ConnectionBanner status={status} liveInterrupted={interrupted} liveHistoryLimited={truncated} />;
}

/**
 * Authoritative persisted IDE stats, refreshed as live events arrive. The live
 * SSE feed alone is incomplete after reloads, so the figure is never derived
 * from it directly.
 */
function IdeUsageStatus() {
  const ideUsage = useIdeUsage(useLiveSelector(liveSignal));
  return (
    <span
      className="statusbar-item statusbar-ide"
      title="IDE AI overhead — AIC spent by the assistant's own meta sessions (summaries, task plans). Separate from feature dev cost."
    >
      <SkillsIcon size={12} /> {formatAic(ideUsage?.totals.nanoAiu ?? 0)} IDE AI
    </span>
  );
}
import {
  CommandPalette,
  type PaletteCommand,
} from './components/command-palette.js';
import { ShortcutsSheet } from './components/shortcuts-sheet.js';
import { NetworkCenter } from './features/network-center/network-center.js';
import { MetaModelStatus } from './features/status-bar/meta-model-status.js';
import { ResourceStatus } from './features/status-bar/resource-status.js';
import { ActivityStatus } from './features/status-bar/activity-status.js';
import { useConnectionStatus } from './hooks/use-connection-status.js';
import { PlanUsageIndicator } from './components/plan-usage-indicator.js';
import {
  matchShortcut,
  matchZoomShortcut,
  type ShortcutBinding,
} from './lib/keyboard-shortcuts.js';
import { usePersistentState } from './hooks/use-persistent-state.js';
import { applyUiZoomCommand, useApplyUiPreferences } from './hooks/use-ui-preferences.js';
import { isOneOf } from './lib/persisted-state.js';
import { hasOpenModalDialog } from './lib/focus-ownership.js';
import { desktopBridge } from './lib/desktop-bridge.js';
import { forceRestartCommands } from './lib/force-restart.js';
import type { PoppableTab } from './features/workspace/tab-popout.js';
import type { WorkspaceLaunchIntent } from './lib/planner-launch.js';
import {
  AutomationIcon,
  AiChatIcon,
  CollapseSidebarIcon,
  FilesIcon,
  McpIcon,
  MoonIcon,
  PlannerIcon,
  SettingsIcon,
  SessionIcon,
  SkillsIcon,
  SunIcon,
  UsageIcon,
} from './components/icons.js';

type View = 'workspace' | 'planner' | 'skills' | 'mcp' | 'automations' | 'usage' | 'agents' | 'settings';

/** View cycle order for Ctrl+Tab / Ctrl+Shift+Tab. */
const VIEW_ORDER: View[] = ['workspace', 'planner', 'skills', 'mcp', 'automations', 'usage', 'agents', 'settings'];
const KEEP_ALIVE_VIEWS = 3;

/** The global keyboard shortcuts, shown in the discoverable shortcuts sheet. */
const SHORTCUT_BINDINGS: ShortcutBinding[] = [
  { id: 'palette', title: 'Open command palette', key: 'k', ctrlOrMeta: true },
  { id: 'quick-open', title: 'Quick open', key: 'p', ctrlOrMeta: true },
  { id: 'next-view', title: 'Next view', key: 'Tab', ctrlOrMeta: true },
  { id: 'prev-view', title: 'Previous view', key: 'Tab', ctrlOrMeta: true, shift: true },
  { id: 'toggle-sidebar', title: 'Toggle sidebar', key: 'b', ctrlOrMeta: true },
  { id: 'open-settings', title: 'Open settings', key: ',', ctrlOrMeta: true },
  { id: 'show-shortcuts', title: 'Show keyboard shortcuts', key: '/', ctrlOrMeta: true },
  { id: 'notifications', title: 'Open notifications', key: 'n', ctrlOrMeta: true, shift: true },
];
/** Desktop-only UI zoom chords, matched by `matchZoomShortcut` and listed for discovery. */
const ZOOM_BINDINGS: ShortcutBinding[] = [
  { id: 'zoom-in', title: 'Zoom in', key: '=', ctrlOrMeta: true },
  { id: 'zoom-out', title: 'Zoom out', key: '-', ctrlOrMeta: true },
  { id: 'zoom-reset', title: 'Reset zoom', key: '0', ctrlOrMeta: true },
];
const VIEW_LABELS: Record<View, string> = {
  workspace: 'Workspace', planner: 'Task Tracker', skills: 'Skills', mcp: 'MCP Servers',
  automations: 'Monitors', usage: 'Usage', agents: 'Agents', settings: 'Settings',
};
/** How long a view counts as on its first load (entrance animations may play). */
const FRESH_VIEW_MS = 1500;

export function App() {
  const [promptUsageTarget, setPromptUsageTarget] = useState<PromptUsageTarget>();
  const api = useApi();
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => api.getPendingReviewBoards()).then((ids) => {
      if (!cancelled) reviewBoardRunStore.enqueueBulk(ids, api);
    }).catch((error) => {
      if (!cancelled) failActivity(error instanceof Error ? error.message : 'Could not restore pending PR reviews.');
    });
    return () => { cancelled = true; };
  }, [api]);
  // App only keeps the stream connected; each consumer selects its own slice so
  // a live event never re-renders the shell or the kept-alive views.
  useLiveStreamConnection();
  useMicrosoftIdentitySync();
  // The shared bootstrap store also follows provider preference/selection events.
  const internalAgencyAvailable = useProviderBootstrap()?.providers.some((provider) => provider.id === 'agency') ?? false;
  const { mode, theme, cycle, toggle, setMode } = useTheme();
  useApplyUiPreferences(theme);
  const [view, setView] = usePersistentState<View>('cw-active-view', 'workspace', {
    validate: isOneOf(VIEW_ORDER),
  });
  useEffect(() => { publishScreen({ view }); }, [view]);
  const [workspaceVisited, setWorkspaceVisited] = useState(view === 'workspace');
  // Recently visited views stay mounted (hidden) so switching back is instant
  // instead of remounting, refetching and reflowing. Hidden pages pause their
  // loaders via PageVisibility; the bound keeps memory proportional to use.
  const [recentViews, setRecentViews] = useState<View[]>(() => (view === 'workspace' ? [] : [view]));
  // Views that already played their entrance; re-showing them is instant so
  // switching menus never dims and re-brightens the whole content area.
  const [settledViews, setSettledViews] = useState<ReadonlySet<View>>(() => new Set());
  // Views whose first-load window has passed. Dashboard entrance animations
  // only run while a view is still "fresh" (styles/motion.css), so keep-alive
  // re-shows and data refreshes never replay them.
  const [loadedViews, setLoadedViews] = useState<ReadonlySet<View>>(() => new Set());
  useEffect(() => {
    if (loadedViews.has(view)) return undefined;
    const timer = window.setTimeout(() => setLoadedViews((previous) => new Set(previous).add(view)), FRESH_VIEW_MS);
    return () => window.clearTimeout(timer);
  }, [view, loadedViews]);
  // Navigating moves focus to the new view's heading (WCAG 2.4.3), unless the
  // view already focused something itself (e.g. a terminal) or a dialog is open.
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return undefined;
    }
    return focusViewHeading(view);
  }, [view]);
  useEffect(() => {
    if (view === 'workspace') setWorkspaceVisited(true);
    else setRecentViews((previous) => previous[0] === view ? previous
      : [view, ...previous.filter((id) => id !== view)].slice(0, KEEP_ALIVE_VIEWS));
  }, [view]);
  useEffect(() => warmViewsWhenIdle(
    (['workspace', 'planner', 'settings', 'skills', 'mcp', 'agents', 'usage', 'automations'] as const)
      .map((id) => VIEWS[id].preload),
  ), []);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [dockVisible, setDockVisible] = usePersistentState('cw-dock-visible', true, {
    validate: (value): value is boolean => typeof value === 'boolean',
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [networkOpen, setNetworkOpen] = useState(false);
  const [cliOpen, setCliOpen] = useState(false);
  const [cliShortcut, setCliShortcut] = usePersistentState<CliShortcut>(CLI_SHORTCUT_KEY, 'l', { validate: isCliShortcut });
  const [providerSwitch, setProviderSwitch] = useState<{ providerId: string; nonce: number; resumeSession?: boolean } | null>(null);
  // Native zoom exists only in the desktop shell; browsers keep their own zoom keys.
  const canZoom = typeof desktopBridge()?.setZoomFactor === 'function';
  const shortcutBindings = useMemo(() => [...SHORTCUT_BINDINGS, ...(canZoom ? ZOOM_BINDINGS : []),
    ...cliShortcutBinding(cliShortcut)], [cliShortcut, canZoom]);
  useEffect(() => desktopBridge()?.onZoomCommand?.(applyUiZoomCommand), []);
  useEffect(() => {
    const changed = (event: Event) => {
      const info = (event as CustomEvent<ProviderSelectionChange>).detail;
      setProviderSwitch((previous) => ({
        providerId: info.defaultProvider, nonce: (previous?.nonce ?? 0) + 1, resumeSession: info.resumeSession,
      }));
      setView('workspace');
    };
    const shortcutChanged = (event: Event) => {
      const value: unknown = (event as CustomEvent<unknown>).detail;
      if (isCliShortcut(value)) setCliShortcut(value);
    };
    window.addEventListener(PROVIDER_CHANGED, changed);
    window.addEventListener(CLI_SHORTCUT_CHANGED, shortcutChanged);
    return () => {
      window.removeEventListener(PROVIDER_CHANGED, changed);
      window.removeEventListener(CLI_SHORTCUT_CHANGED, shortcutChanged);
    };
  }, [setView, setCliShortcut]);
  const [worktreesRequest, setWorktreesRequest] = useState<number>();
  const [capacityRequest, setCapacityRequest] = useState<number>();
  const monitoringRestore = useRef<() => void>(() => {});
  const [monitoringOwnerKey, setMonitoringOwnerKey] = useState('');
  const captureMonitoringOrigin = useCallback((restore: () => void, key: string) => {
    monitoringRestore.current = restore;
    setMonitoringOwnerKey(key);
  }, []);
  const [monitoringOrigin, setMonitoringOrigin] = useState<{ view: View; restore?: () => void } | null>(null);
  function rememberMonitoringOrigin() {
    setMonitoringOrigin((previous) => previous ?? { view, restore: view === 'workspace' ? monitoringRestore.current : undefined });
  }
  // A tab returned from a detached ("popped out") window re-opens in the
  // workspace. The nonce lets the workspace treat repeated returns of the same
  // tab as distinct events.
  const [reopenTab, setReopenTab] = useState<{
    tab: PoppableTab;
    label: string;
    nonce: number;
  } | null>(null);
  // A launch requested from the Planner is handed to the workspace view, which
  // opens the matching tab. The nonce makes repeated launches distinct events.
  const [workspaceLaunch, setWorkspaceLaunch] = useState<{
    intent: WorkspaceLaunchIntent;
    nonce: number;
  } | null>(null);
  function launchInWorkspace(intent: WorkspaceLaunchIntent) {
    setWorkspaceLaunch((prev) => ({ intent, nonce: (prev?.nonce ?? 0) + 1 }));
    setView('workspace');
  }
  const ideControls: IdeCommandHostControls = {
    setView, setSidebarOpen, setTheme: setMode, launchInWorkspace,
  };
  async function openActiveSession(entry: ActiveSessionEntry) {
    try {
      if (entry.kind !== 'session' || !entry.sessionId) {
        throw new Error('IDE sessions can only be opened in the read-only debugger.');
      }
      const session = await api.getSession(entry.sessionId);
      if (session.kind === 'meta' || session.status !== 'running') {
        throw new Error('This session is no longer an active workspace terminal.');
      }
      setView('workspace');
      setSidebarOpen(true);
      setReopenTab({
        tab: { kind: 'session', id: session.id, label: entry.label, session },
        label: entry.label, nonce: Date.now(),
      });
    } catch (error) {
      failActivity(error instanceof Error ? error.message : 'Could not open active session. Refresh the list and retry.');
    }
  }

  useEffect(() => {
    const windows = desktopBridge()?.windows;
    if (!windows?.onReturn) {
      return undefined;
    }
    return windows.onReturn((payload) => {
      const tab = payload?.tab as PoppableTab | undefined;
      if (!tab || typeof tab.id !== 'string') {
        return;
      }
      setView('workspace');
      setSidebarOpen(true);
      setReopenTab({
        tab,
        label: typeof payload.label === 'string' ? payload.label : '',
        nonce: Date.now(),
      });
    });
  }, [setView]);

  // App-wide clipboard hardening so Ctrl/Cmd+C on any selected UI text reaches
  // the OS clipboard (the app's non-secure localhost origin disables the web
  // Clipboard API). See use-global-clipboard.
  const clipboardError = useGlobalClipboard();
  // Metasessions are what every AI feature runs on: say when they need the
  // user, and let the alert's Fix action open their Settings page.
  useMetasessionHealthAlerts();
  useEffect(() => {
    const open = () => {
      setCapacityRequest((previous) => (previous ?? 0) + 1);
      setView('settings');
    };
    window.addEventListener(OPEN_METASESSIONS_EVENT, open);
    return () => window.removeEventListener(OPEN_METASESSIONS_EVENT, open);
  }, [setView]);
  useEffect(() => {
    if (clipboardError) notify({ kind: 'error', title: 'Copy failed', message: clipboardError, key: 'clipboard' });
  }, [clipboardError]);

  const cycleView = (delta: number) => {
    setView((current) => {
      const index = VIEW_ORDER.indexOf(current);
      const next =
        VIEW_ORDER[(index + delta + VIEW_ORDER.length) % VIEW_ORDER.length];
      if (next === 'workspace') {
        setSidebarOpen(true);
      }
      return next;
    });
  };

  // Single global shortcut handler driven by the shared, tested binding table.
  // Keeps all app-level chords in one place instead of scattered listeners.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const zoom = canZoom ? matchZoomShortcut(event) : null;
      if (zoom) {
        event.preventDefault();
        event.stopPropagation();
        applyUiZoomCommand(zoom);
        return;
      }
      if (hasOpenModalDialog()) {
        return;
      }
      const binding = matchShortcut(event, shortcutBindings);
      if (!binding) return;
      if (binding.id === 'switch-cli' && !ownsCliShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      switch (binding.id) {
        case 'switch-cli':
          setCliOpen((prev) => !prev);
          break;
        case 'palette':
        case 'quick-open':
          setPaletteOpen((prev) => !prev);
          break;
        case 'next-view':
          cycleView(1);
          break;
        case 'prev-view':
          cycleView(-1);
          break;
        case 'toggle-sidebar':
          setSidebarOpen((prev) => !prev);
          break;
        case 'open-settings':
          setView('settings');
          break;
        case 'show-shortcuts':
          setShortcutsOpen((prev) => !prev);
          break;
        case 'notifications':
          requestNotificationCenter('toggle');
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [shortcutBindings, canZoom]);

  // A prompt "Edit in Settings" deep-link can fire from any view (e.g. the
  // review board inside the workspace); switch to Settings so its own listener
  // can open the Prompts & Commands tab and scroll to the entry.
  useEffect(() => {
    const onPromptUsage = (event: Event) => {
      const promptRef: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof promptRef !== 'string' || promptRef.length === 0 || promptRef.length > 200) return;
      setPromptUsageTarget((previous) => ({ promptRef, nonce: (previous?.nonce ?? 0) + 1 }));
      setView('usage');
    };
    window.addEventListener(OPEN_PROMPT_USAGE_EVENT, onPromptUsage);
    return () => window.removeEventListener(OPEN_PROMPT_USAGE_EVENT, onPromptUsage);
  }, [setView]);
  useEffect(() => {
    const onOpenPromptSettings = () => setView('settings');
    window.addEventListener(
      OPEN_PROMPT_SETTINGS_EVENT,
      onOpenPromptSettings,
    );
    return () =>
      window.removeEventListener(
        OPEN_PROMPT_SETTINGS_EVENT,
        onOpenPromptSettings,
      );
  }, [setView]);

  useEffect(() => {
    const openOwner = (event: Event) => {
      const owner = (event as CustomEvent<unknown>).detail;
      if (owner === 'mcp' || owner === 'automations') setView(owner);
    };
    window.addEventListener(OPEN_TOOL_OWNER_EVENT, openOwner);
    return () => window.removeEventListener(OPEN_TOOL_OWNER_EVENT, openOwner);
  }, [setView]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const goto = (next: View) => () => {
      setView(next);
      if (next === 'workspace') {
        setSidebarOpen(true);
      }
    };
    return [
      { id: 'view-monitoring', title: 'Open monitoring insights', section: 'Navigation',
        keywords: ['monitoring', 'telemetry', 'timeline', 'capacity', 'usage'], run: goto('usage') },
      {
        id: 'view-workspace',
        icon: <FilesIcon size={14} />,
        title: 'Open Explorer',
        section: 'Navigation',
        keywords: ['workspace', 'files', 'sessions'],
        run: goto('workspace'),
      },
      {
        id: 'view-planner',
        icon: <PlannerIcon size={14} />,
        title: 'Open Task Tracker',
        section: 'Navigation',
        keywords: ['tasks', 'checklist', 'todo', 'priority', 'planner', 'tracker', 'meetings'],
        run: goto('planner'),
      },
      {
        id: 'view-skills',
        icon: <SkillsIcon size={14} />,
        title: 'Open Skills',
        section: 'Navigation',
        keywords: ['prompts'],
        run: goto('skills'),
      },
      {
        id: 'view-mcp',
        icon: <McpIcon size={14} />,
        title: 'Open MCP Servers',
        section: 'Navigation',
        keywords: ['tools', 'model context protocol'],
        run: goto('mcp'),
      },
      {
        id: 'view-automations',
        icon: <AutomationIcon size={14} />,
        title: 'Open Monitors',
        section: 'Navigation',
        keywords: ['monitors', 'automations', 'agents', 'pipelines', 'watch'],
        run: goto('automations'),
      },
      {
        id: 'view-usage',
        icon: <UsageIcon size={14} />,
        title: 'Open Usage',
        section: 'Navigation',
        keywords: ['usage', 'credits', 'aic', 'cost', 'analytics', 'metasession', 'billing'],
        run: goto('usage'),
      },
      {
        id: 'view-agents',
        icon: <AiChatIcon size={14} />,
        title: 'Open Agents',
        section: 'Navigation',
        keywords: ['agents', 'review board', 'analysis', 'attach'],
        run: goto('agents'),
      },
      {
        id: 'view-settings',
        icon: <SettingsIcon size={14} />,
        title: 'Open Settings',
        section: 'Navigation',
        keywords: ['preferences', 'config'],
        run: goto('settings'),
      },
      {
        id: 'switch-cli',
        icon: <SessionIcon size={14} />,
        title: 'Choose active CLI',
        section: 'Navigation',
        keywords: ['provider', 'claude', 'copilot', 'agency'],
        shortcut: cliShortcutLabel(cliShortcut, navigator.platform),
        run: () => setCliOpen(true),
      },
      {
        id: 'toggle-theme',
        icon: theme === 'dark' ? <SunIcon size={14} /> : <MoonIcon size={14} />,
        title: `Theme: ${themeModeLabel(mode)} (cycle)`,
        section: 'Appearance',
        keywords: ['dark', 'light', 'system', 'appearance', 'theme'],
        run: cycle,
      },
      {
        id: 'open-network-center',
        title: 'Open Network Activity Center',
        section: 'Help',
        keywords: ['network', 'egress', 'transparency', 'privacy', 'endpoints', 'data'],
        run: () => setNetworkOpen(true),
      },
      {
        id: 'toggle-sidebar',
        icon: <CollapseSidebarIcon size={14} />,
        title: 'Toggle Sidebar',
        section: 'View',
        keywords: ['explorer', 'panel', 'hide', 'show'],
        shortcut: 'Ctrl+B',
        run: () => setSidebarOpen((prev) => !prev),
      },
      {
        id: 'toggle-dock',
        title: 'Toggle Icon Dock',
        section: 'View',
        keywords: ['activity bar', 'navigation', 'hide', 'show'],
        run: () => setDockVisible((prev) => !prev),
      },
      {
        id: 'show-shortcuts',
        title: 'Show Keyboard Shortcuts',
        section: 'Help',
        keywords: ['keys', 'bindings', 'hotkeys'],
        shortcut: 'Ctrl+/',
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'open-notifications',
        title: 'Open Notifications',
        section: 'View',
        keywords: ['notification', 'alerts', 'inbox', 'history', 'bell'],
        shortcut: 'Ctrl+Shift+N',
        run: () => requestNotificationCenter('open'),
      },
      ...forceRestartCommands(),
    ];
  }, [mode, theme, cycle, cliShortcut]);

  const planUsage = usePlanUsage();
  const connection = useConnectionStatus();

  return (
    <MonitoringProvider navigationKey={JSON.stringify([view, monitoringOwnerKey])} onOpen={(tab) => {
      rememberMonitoringOrigin();
      setReopenTab((previous) => ({ tab, label: tab.label, nonce: (previous?.nonce ?? 0) + 1 }));
      setView('workspace');
    }} onCapacity={() => {
      rememberMonitoringOrigin();
      setCapacityRequest((previous) => (previous ?? 0) + 1);
      setView('settings');
    }}><div className="ide-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault();
        document.getElementById('main-content')?.focus();
      }}>Skip to main content</a>
      <Toaster />
      <IdeCommandHost controls={ideControls} />
      <CommandPalette
        open={paletteOpen}
        commands={commands}
        onClose={() => setPaletteOpen(false)}
      />
      <ShortcutsSheet
        open={shortcutsOpen}
        bindings={shortcutBindings}
        onClose={() => setShortcutsOpen(false)}
      />
      <NetworkCenter open={networkOpen} onClose={() => setNetworkOpen(false)} />
      {cliOpen && <CliSelector onClose={() => setCliOpen(false)} />}
      <div className={`ide-main${dockVisible ? '' : ' is-dock-hidden'}`}>
        <nav id="icon-dock" className="activitybar" aria-label="Primary" hidden={!dockVisible}>
          <div className="activitybar-group">
            <Tooltip placement="right" label="Command palette (Ctrl+K)">
            <button
              type="button"
              className="activitybar-brand"
              title="Command palette (Ctrl+K)"
              aria-label="Open command palette"
              onClick={() => setPaletteOpen(true)}
            >
              <BrandMark size={28} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Explorer (Ctrl+B)">
            <button
              type="button"
              className={`activity-item ${
                view === 'workspace' && sidebarOpen ? 'is-active' : ''
              }`.trim()}
              title="Explorer"
              aria-label="Explorer"
              {...prefetchView('workspace')}
              aria-current={view === 'workspace' ? 'page' : undefined}
              aria-expanded={view === 'workspace' && sidebarOpen}
              onClick={() => {
                if (view === 'workspace') {
                  setSidebarOpen((v) => !v);
                } else {
                  setView('workspace');
                  setSidebarOpen(true);
                }
              }}
            >
              <FilesIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Task Tracker">
            <button
              type="button"
              className={`activity-item ${view === 'planner' ? 'is-active' : ''}`.trim()}
              title="Task Tracker"
              aria-label="Task Tracker"
              {...prefetchView('planner')}
              aria-current={view === 'planner' ? 'page' : undefined}
              onClick={() => setView('planner')}
            >
              <PlannerIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Skills">
            <button
              type="button"
              className={`activity-item ${view === 'skills' ? 'is-active' : ''}`.trim()}
              title="Skills"
              aria-label="Skills"
              {...prefetchView('skills')}
              aria-current={view === 'skills' ? 'page' : undefined}
              onClick={() => setView('skills')}
            >
              <SkillsIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="MCP Servers">
            <button
              type="button"
              className={`activity-item ${view === 'mcp' ? 'is-active' : ''}`.trim()}
              title="MCP Servers"
              aria-label="MCP Servers"
              {...prefetchView('mcp')}
              aria-current={view === 'mcp' ? 'page' : undefined}
              onClick={() => setView('mcp')}
            >
              <McpIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Monitors">
            <button
              type="button"
              className={`activity-item ${
                view === 'automations' ? 'is-active' : ''
              }`.trim()}
              title="Monitors"
              aria-label="Monitors"
              {...prefetchView('automations')}
              aria-current={view === 'automations' ? 'page' : undefined}
              onClick={() => setView('automations')}
            >
              <AutomationIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Usage">
            <button
              type="button"
              className={`activity-item ${view === 'usage' ? 'is-active' : ''}`.trim()}
              title="Usage"
              aria-label="Usage"
              {...prefetchView('usage')}
              aria-current={view === 'usage' ? 'page' : undefined}
              onClick={() => setView('usage')}
            >
              <UsageIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Agents">
            <button
              type="button"
              className={`activity-item ${view === 'agents' ? 'is-active' : ''}`.trim()}
              title="Agents"
              aria-label="Agents"
              {...prefetchView('agents')}
              aria-current={view === 'agents' ? 'page' : undefined}
              onClick={() => setView('agents')}
            >
              <AiChatIcon size={22} />
            </button>
            </Tooltip>
            <Tooltip placement="right" label="Settings">
            <button
              type="button"
              className={`activity-item ${view === 'settings' ? 'is-active' : ''}`.trim()}
              title="Settings"
              aria-label="Settings"
              {...prefetchView('settings')}
              aria-current={view === 'settings' ? 'page' : undefined}
              onClick={() => setView('settings')}
            >
              <SettingsIcon size={22} />
            </button>
            </Tooltip>
          </div>
          <div className="activitybar-group">
            <AccountButton />
            <Tooltip placement="right" label={`Choose active CLI (${cliShortcutLabel(cliShortcut, navigator.platform)})`}>
              <button type="button" className="activity-item" aria-label="Choose active CLI"
                title={`Choose active CLI — ${cliShortcutLabel(cliShortcut, navigator.platform)}`}
                onClick={() => setCliOpen(true)}>
                <SessionIcon size={20} />
              </button>
            </Tooltip>
            <Tooltip placement="right" label={`Theme: ${themeModeLabel(mode)}; switch to ${theme === 'dark' ? 'light' : 'dark'}`}>
            <button
              type="button"
              className="activity-item"
              title={`Theme: ${themeModeLabel(mode)} — click to toggle`}
              aria-label={`Theme: ${themeModeLabel(mode)}`}
              onClick={toggle}
            >
              {theme === 'dark' ? <SunIcon size={20} /> : <MoonIcon size={20} />}
            </button>
            </Tooltip>
          </div>
        </nav>

        <main id="main-content" className="ide-content" tabIndex={-1} aria-label={VIEW_LABELS[view]}>
          {/* Notices float over the active view so they never take layout space. */}
          <div className="ide-notices">
            {monitoringOrigin && <div className="monitor-controls"><button type="button" className="ghost-button" onClick={() => {
              monitoringOrigin.restore?.();
              setView(monitoringOrigin.view);
              setMonitoringOrigin(null);
              setReopenTab(null);
              setCapacityRequest(undefined);
            }}>Return to monitoring</button></div>}
            <LiveConnectionBanner status={connection} />
            <UpdateBanner />
            <OperationNoticeBanner />
            <FeatureDeletionStatus />
            {internalAgencyAvailable && <AgencyUpdatePopup />}
          </div>
          <PageCacheProvider scope={api}>
          {VIEW_ORDER.filter((id) => id === view || id === monitoringOrigin?.view || recentViews.includes(id) || (id === 'workspace' && workspaceVisited)).map((shownView) => <div
            className={`view-transition${settledViews.has(shownView) ? '' : ' is-entering'}${loadedViews.has(shownView) ? '' : ' is-fresh'}`}
            key={shownView} data-view={shownView} hidden={shownView !== view}
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) setSettledViews((previous) => previous.has(shownView) ? previous : new Set(previous).add(shownView));
            }}>
            <PageVisibility.Provider value={shownView === view}>
            <ViewErrorBoundary label={VIEW_LABELS[shownView]}>
            <Suspense fallback={<ViewSkeleton label={shownView === 'workspace' ? 'Explorer' : shownView} />}>
              {shownView === 'workspace' ? (
                <WorkspaceView
                  providerSwitch={providerSwitch}
                  onMonitoringOrigin={captureMonitoringOrigin}
                  sidebarOpen={sidebarOpen}
                  onToggleSidebar={() => setSidebarOpen((v) => !v)}
                  reopen={reopenTab}
                  launch={workspaceLaunch}
                  onLaunchConsumed={() => setWorkspaceLaunch(null)}
                />
              ) : shownView === 'planner' ? (
                <div className="settings-pane">
                  <PlannerView onLaunch={launchInWorkspace} />
                </div>
              ) : shownView === 'skills' ? (
                <div className="settings-pane">
                  <SkillsManager />
                </div>
              ) : shownView === 'mcp' ? (
                <div className="settings-pane">
                  <McpManager />
                </div>
              ) : shownView === 'automations' ? (
                <div className="settings-pane">
                  <AutomationsView />
                </div>
              ) : shownView === 'usage' ? (
                <div className="settings-pane">
                  <LiveUsageView promptTarget={promptUsageTarget} />
                </div>
              ) : shownView === 'agents' ? (
                <div className="settings-pane">
                  <AgentsView />
                </div>
              ) : (
                <div className="settings-pane">
                  <SettingsView worktreesRequest={worktreesRequest} capacityRequest={capacityRequest} />
                </div>
              )}
            </Suspense>
            </ViewErrorBoundary>
            </PageVisibility.Provider>
          </div>)}
          </PageCacheProvider>
        </main>
      </div>

      <footer className="statusbar" aria-label="Status bar">
        <div className="statusbar-group">
          <button
            type="button"
            className="statusbar-item dock-toggle"
            title={dockVisible ? 'Hide icon dock' : 'Show icon dock'}
            aria-label={dockVisible ? 'Hide icon dock' : 'Show icon dock'}
            aria-expanded={dockVisible}
            aria-controls="icon-dock"
            onClick={() => setDockVisible((prev) => !prev)}
          >
            <CollapseSidebarIcon size={14} />
          </button>
          <span className="statusbar-item statusbar-accent">{VIEW_LABELS[view]}</span>
          <ActiveSessionsStatus api={api} onOpen={openActiveSession} />
          <ActivityStatus />
        </div>
        <div className="statusbar-group">
          <ResourceStatus connection={connection} onManageWorktrees={() => {
            setWorktreesRequest((value) => (value ?? 0) + 1);
            setView('settings');
          }} />
          <MetaModelStatus />
          <PlanUsageIndicator state={planUsage} />
          <IdeUsageStatus />
          <NotificationsHost onOpenView={setView} connection={connection.state} shortcut="Ctrl+Shift+N" />
          <span className="statusbar-item" title={`Theme: ${themeModeLabel(mode)}`}>
            {themeModeLabel(mode)}
          </span>
        </div>
      </footer>
    </div></MonitoringProvider>
  );
}
