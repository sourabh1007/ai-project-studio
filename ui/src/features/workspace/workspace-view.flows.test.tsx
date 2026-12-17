import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider, useApi } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { initialLiveState } from '../../lib/stream.js';
import { queueWorkspaceAction } from '../../lib/ide-commands.js';
import type { AttachedAgent, Feature, Repository, Session } from '../../lib/types.js';
import { WorkspaceView } from './workspace-view.js';
import type { WorkspaceTab, WorkspaceTabsState } from './workspace-tabs.js';

type AgentCtx = { openSessionBeside?: (session: Session, label: string) => void };
const captured = vi.hoisted(() => ({ agentCtx: null as AgentCtx | null }));

vi.mock('./explorer.js', () => ({
  Explorer: (props: {
    onOpenFeature: (feature: Feature) => void;
    onOpenRepo: (repo: Repository) => void;
    onOpenAgent: (feature: Feature, attached: AttachedAgent) => void;
    onOpenSession: (session: Session, label: string) => void;
    onRenameSession: (id: string, name: string) => Promise<void>;
    onRenameFeature: (feature: Feature, name: string) => Promise<void>;
    onDeleteFeature: (feature: Feature) => Promise<void>;
    onDeleteSession: (session: Session) => Promise<void>;
    onCollapse: () => void;
  }) => {
    const api = useApi();
    return <div>
      <button onClick={() => props.onOpenFeature(leaf)}>Explorer feature</button>
      <button onClick={() => props.onOpenRepo(repository)}>Explorer repo</button>
      <button onClick={() => props.onOpenAgent(leaf, { ...attached, manifest: { ...attached.manifest, allowMultiplePerFeature: true } })}>Explorer multi agent</button>
      <button onClick={() => props.onOpenAgent(leaf, attached)}>Explorer agent</button>
      <button onClick={() => props.onOpenSession(namelessSession, 'Opened')}>Explorer nameless session</button>
      <button onClick={() => void props.onRenameSession(childSession.id, '  Renamed  ')}>Rename session</button>
      <button onClick={() => void props.onRenameSession(childSession.id, '   ')}>Clear session name</button>
      <button onClick={() => void props.onRenameFeature(leaf, 'Leaf v2')}>Rename feature</button>
      <button onClick={() => void props.onDeleteFeature(leaf).catch(() => {})}>Delete leaf</button>
      <button onClick={() => void props.onDeleteSession(childSession).catch(() => {})}>Delete session</button>
      <button onClick={() => void props.onDeleteSession(namelessSession).catch(() => {})}>Delete nameless session</button>
      <button onClick={() => void api.detachAgent('unknown-attachment').catch(() => {})}>Detach unknown agent</button>
      <button onClick={() => void api.deleteGroup('group').catch(() => {})}>Delete group</button>
      <button onClick={props.onCollapse}>Collapse explorer</button>
    </div>;
  },
}));
vi.mock('../../components/terminal-view.js', () => ({
  TerminalView: ({ sessionId, onCloseDiagnostics }: { sessionId: string; onCloseDiagnostics?: () => void }) =>
    <div>Terminal {sessionId}<button onClick={onCloseDiagnostics}>Close diagnostics {sessionId}</button></div>,
}));
vi.mock('../feature-dashboard/feature-dashboard.js', () => ({
  FeatureDashboard: ({ featureId }: { featureId: string }) => <div>Dashboard {featureId}</div>,
}));
vi.mock('../repo-dashboard/repo-dashboard.js', () => ({
  RepoDashboard: () => <div>Repository dashboard</div>,
}));
vi.mock('./bulk-review-tracker.js', () => ({
  BulkReviewTracker: ({ prs, onOpen }: { prs: { featureId: string }[]; onOpen: (id: string) => void }) => <div>
    <button onClick={() => onOpen(prs[0]!.featureId)}>Open tracked board</button>
    <button onClick={() => onOpen('not-open')}>Open missing board</button>
  </div>,
}));
vi.mock('../review-board-page/review-board-run-store.js', () => ({ reviewBoardRunStore: { remove: vi.fn() } }));
vi.mock('../../agent-host/agent-registry.js', () => ({
  getAgentModule: (id: string) => id === 'ghost' ? null : {
    title: 'Review Board',
    component: ({ ctx }: { ctx: AgentCtx }) => {
      captured.agentCtx = ctx;
      return <div>Agent view</div>;
    },
  },
}));
vi.mock('./session-history-pane.js', () => ({
  SessionHistoryPane: ({ previewPanel, changeGraphPanel, codeGraphPanel }: Record<string, ((visible: boolean) => JSX.Element) | undefined>) => <aside>
    <div>{previewPanel?.(true)}</div><div>{changeGraphPanel?.(true)}</div><div>{codeGraphPanel ? codeGraphPanel(true) : <span>No code graph</span>}</div>
  </aside>,
}));
vi.mock('./preview-panel.js', () => ({
  PreviewPane: ({ onOpen, onOpenFile }: { onOpen: (path: string | null) => void; onOpenFile: (path: string) => void }) => <div>
    <button onClick={() => onOpen('src/a.ts')}>Panel preview file</button>
    <button onClick={() => onOpen(null)}>Panel preview</button>
    <button onClick={() => onOpenFile('out/deck.html')}>Panel session file</button>
  </div>,
}));
vi.mock('./session-graphs-panel.js', () => ({
  ChangeGraphPane: ({ onOpen }: { onOpen: (path: string | null) => void }) => <button onClick={() => onOpen('src/a.ts')}>Panel change graph</button>,
  CodeGraphPane: ({ onOpen }: { onOpen: (id: string | null) => void }) => <button onClick={() => onOpen('proj')}>Panel code graph</button>,
}));
vi.mock('./preview-view.js', () => ({
  PullRequestPreviewView: ({ path, onSelectPath, fullscreen }: { path: string | null; onSelectPath: (path: string | null) => void; fullscreen: { toggle: () => void } }) => <div>
    Preview view {String(path)}
    <button onClick={() => onSelectPath('src/b.ts')}>Select preview path</button>
    <button onClick={() => onSelectPath(path)}>Keep preview path</button>
    <button onClick={fullscreen.toggle}>Toggle preview fullscreen</button>
  </div>,
}));
vi.mock('./session-graphs-view.js', () => ({
  SessionChangeGraphView: ({ focusPath, onFocus }: { focusPath: string | null; onFocus: (path: string | null) => void }) =>
    <button onClick={() => onFocus('src/c.ts')}>Change graph view {String(focusPath)}</button>,
  SessionCodeGraphView: ({ focusId, onSelect }: { focusId: string | null; onSelect: (id: string | null) => void }) =>
    <button onClick={() => onSelect('other-proj')}>Code graph view {String(focusId)}</button>,
}));
vi.mock('./changes-view.js', () => ({
  ChangesView: ({ path, onSelectPath }: { path: string | null; onSelectPath: (path: string | null) => void }) =>
    <button onClick={() => onSelectPath('src/d.ts')}>Changes view {String(path)}</button>,
}));
vi.mock('./session-file-view.js', () => ({
  SessionFileView: ({ path, mode, onModeChange, onPopOut }: { path: string; mode?: string; onModeChange: (mode: 'source') => void; onPopOut?: () => void }) => <div>
    File view {path} {mode ?? 'default'}
    <button onClick={() => onModeChange('source')}>Show file source</button>
    {onPopOut && <button onClick={onPopOut}>Pop out file</button>}
  </div>,
}));

const root: Feature = {
  id: 'root', name: 'Root', description: '', createdAt: '', summary: null,
  repoId: 'repo', checkoutPath: null, parentFeatureId: null,
};
const leaf: Feature = { ...root, id: 'leaf', name: 'Leaf', parentFeatureId: root.id, parentGroupId: 'group' };
const repository: Repository = {
  id: 'repo', provider: 'github', remoteUrl: '', name: 'Repository', localPath: 'C:\\repo', defaultBranch: null, createdAt: '',
};
const childSession: Session = {
  id: 'session', featureId: leaf.id, name: 'Child session', provider: 'copilot',
  requestedModel: '', resolvedModel: null, status: 'created', kind: 'dev',
  prompt: '', usageFilePath: '', createdAt: '', startedAt: null, endedAt: null, exitCode: null, groupId: 'group',
};
const namelessSession: Session = { ...childSession, id: 'nameless', name: null };
const attached: AttachedAgent = {
  attachment: { id: 'attachment', featureId: leaf.id, agentId: 'review-board', createdAt: '' },
  manifest: {
    id: 'review-board', title: 'Review Board', description: '', icon: '',
    allowMultiplePerFeature: false, prerequisiteLabel: '', usageLabel: '', promptFields: [],
  },
};
const sessionTab: WorkspaceTab = { kind: 'session', id: childSession.id, label: 'Child session', session: childSession };
const featureTab = (feature: Feature): WorkspaceTab => ({ kind: 'feature', id: `feature:${feature.id}`, label: feature.name, feature });
const agentTab: WorkspaceTab = {
  kind: 'agent', id: `agent:review-board:${leaf.id}`, label: 'Review Board · Leaf', feature: leaf,
  agentId: 'review-board', attachmentId: attached.attachment.id,
};

function createClient() {
  return {
    getProviderBootstrap: vi.fn(async () => ({ defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }] })),
    listFeatures: vi.fn(async () => [root, leaf]),
    listRepos: vi.fn(async () => [repository]),
    listSessions: vi.fn(async () => [childSession, namelessSession]),
    listFeatureAgents: vi.fn(async () => [attached]),
    getPrReview: vi.fn(async (featureId: string) => ({ featureId, pull: { number: 1, title: 'PR', url: '' } })),
    renameSession: vi.fn(async (id: string, name: string | null) => ({ ...childSession, id, name })),
    renameFeature: vi.fn(async (_id: string, name: string) => ({ ...leaf, name })),
    deleteFeature: vi.fn(async () => ({ id: leaf.id })),
    deleteSession: vi.fn(async () => ({ id: childSession.id })),
    detachAgent: vi.fn(async (id: string) => ({ id })),
    deleteGroup: vi.fn(async () => ({ id: 'group' })),
    createTerminalSession: vi.fn(),
    getTerminalPermission: vi.fn(async () => ({ mode: 'standard', supported: true, reason: null, switching: false, needsConsent: false })),
    setTerminalPermission: vi.fn(async () => ({ mode: 'administrator', supported: true, reason: null, switching: false, needsConsent: false })),
  };
}

type Props = Partial<Parameters<typeof WorkspaceView>[0]>;
function mount(state: WorkspaceTabsState, client = createClient(), props: Props = {}) {
  window.localStorage.setItem('cw-workspace-tabs', JSON.stringify(state));
  const element = (extra: Props = {}) => <ApiProvider value={client as unknown as ApiClient}>
    <WorkspaceView live={initialLiveState} sidebarOpen onToggleSidebar={() => {}} {...props} {...extra} />
  </ApiProvider>;
  const view = render(element());
  return { ...view, client, rerenderWith: (extra: Props) => view.rerender(element(extra)) };
}

const stored = (): WorkspaceTabsState => JSON.parse(window.localStorage.getItem('cw-workspace-tabs')!);
const strip = () => within(screen.getByRole('tablist', { name: 'Workspace tabs' }));

function fakeFullscreen(workspace: Element) {
  Object.defineProperty(workspace, 'requestFullscreen', {
    configurable: true,
    value: vi.fn(async () => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: workspace });
      document.dispatchEvent(new Event('fullscreenchange'));
    }),
  });
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    value: vi.fn(async () => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
      document.dispatchEvent(new Event('fullscreenchange'));
    }),
  });
}

beforeEach(() => {
  window.localStorage.clear();
  captured.agentCtx = null;
});
afterEach(() => {
  delete (window as unknown as { desktop?: unknown }).desktop;
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(document, 'exitFullscreen');
});

describe('WorkspaceView explorer actions', () => {
  it('opens features, repositories and agents from the explorer, once per entity', async () => {
    mount({ tabs: [], activeId: null, splitId: null });
    fireEvent.click(screen.getByRole('button', { name: 'Explorer feature' }));
    fireEvent.click(screen.getByRole('button', { name: 'Explorer repo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Explorer agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Explorer multi agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Explorer feature' }));
    expect(stored().tabs.map((tab) => tab.id)).toEqual([
      'feature:leaf', 'repo:repo', 'agent:review-board:leaf', 'agent:attachment',
    ]);
    expect(stored().activeId).toBe('feature:leaf');
    expect(await screen.findByText('Dashboard leaf')).toBeInTheDocument();
  });

  it('renames sessions optimistically, keeps the old label for a blank name, and renames feature tabs', async () => {
    const { client } = mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }));
    expect(await strip().findByRole('tab', { name: /Renamed/ })).toBeInTheDocument();
    await waitFor(() => expect(stored().tabs[0]).toMatchObject({ label: 'Renamed', session: { name: 'Renamed' } }));
    client.renameSession.mockResolvedValueOnce({ ...childSession, name: null });
    fireEvent.click(screen.getByRole('button', { name: 'Clear session name' }));
    await waitFor(() => expect(client.renameSession).toHaveBeenLastCalledWith(childSession.id, null));
    await waitFor(() => expect(stored().tabs[0]).toMatchObject({ label: 'Renamed', session: { name: null } }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename feature' }));
    await waitFor(() => expect(stored().tabs[1]).toMatchObject({ label: 'Leaf v2', feature: { name: 'Leaf v2' } }));
  });

  it('labels an unnamed session from the saved name store or its tab label', async () => {
    window.localStorage.setItem('session-names', JSON.stringify({}));
    mount({ tabs: [{ kind: 'session', id: 'nameless', label: 'Saved label', session: namelessSession }], activeId: 'nameless', splitId: null });
    expect(await screen.findByText('Terminal nameless')).toBeInTheDocument();
    expect(strip().getByRole('tab', { name: /Saved label/ })).toBeInTheDocument();
  });

  it('collapses through the host sidebar and moves focus out of a hidden explorer', async () => {
    const onToggleSidebar = vi.fn();
    const { rerenderWith } = mount({ tabs: [], activeId: null, splitId: null }, createClient(), { onToggleSidebar });
    const collapse = screen.getByRole('button', { name: 'Collapse explorer' });
    fireEvent.click(collapse);
    expect(onToggleSidebar).toHaveBeenCalled();
    collapse.focus();
    rerenderWith({ sidebarOpen: false });
    await waitFor(() => expect(collapse).not.toHaveFocus());
  });

  it('ungroups grouped feature tabs and refreshes agents after detaching an unknown attachment', async () => {
    const { client } = mount({ tabs: [featureTab(leaf), agentTab], activeId: agentTab.id, splitId: null });
    await screen.findByText('Agent view');
    await waitFor(() => expect(client.listFeatureAgents).toHaveBeenCalled());
    const loads = client.listFeatureAgents.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Detach unknown agent' }));
    await waitFor(() => expect(client.listFeatureAgents.mock.calls.length).toBeGreaterThan(loads));
    fireEvent.click(screen.getByRole('button', { name: 'Delete group' }));
    await waitFor(() => expect(stored().tabs[0]).toMatchObject({ feature: { parentGroupId: null } }));
    expect(stored().tabs.map((tab) => tab.id)).toEqual(['feature:leaf', agentTab.id]);
  });

  it('detaching with no agent views open refreshes nothing', async () => {
    const { client } = mount({ tabs: [featureTab(leaf)], activeId: 'feature:leaf', splitId: null });
    await screen.findByText('Dashboard leaf');
    fireEvent.click(screen.getByRole('button', { name: 'Detach unknown agent' }));
    await waitFor(() => expect(client.detachAgent).toHaveBeenCalledWith('unknown-attachment'));
    expect(client.listFeatureAgents).not.toHaveBeenCalled();
  });
});

describe('WorkspaceView session views', () => {
  it('opens session views beside the console from the side panel and tracks their focus', async () => {
    localStorage.setItem('cw-code-graph-sessions', JSON.stringify([childSession.id]));
    mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Panel preview file' }));
    expect(await screen.findByText('Preview view src/a.ts')).toBeInTheDocument();
    expect(stored()).toMatchObject({ activeId: sessionTab.id, splitId: 'preview:session' });
    fireEvent.click(screen.getByRole('button', { name: 'Keep preview path' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select preview path' }));
    expect(await screen.findByText('Preview view src/b.ts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Panel preview' }));
    expect(screen.getByText('Preview view src/b.ts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Panel change graph' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Change graph view src/a.ts' }));
    expect(await screen.findByRole('button', { name: 'Change graph view src/c.ts' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Panel code graph' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Code graph view proj' }));
    expect(await screen.findByRole('button', { name: 'Code graph view other-proj' })).toBeInTheDocument();
    expect(stored().tabs.find((tab) => tab.id === 'code-graph:session')).toMatchObject({ label: 'Code graph · Child session' });
  });

  it('offers a code graph for pull request consoles and reopens a closed console for a session view', async () => {
    const client = createClient();
    client.listFeatures.mockResolvedValue([root, { ...leaf, checkoutPath: 'C:\\wt' }]);
    mount({ tabs: [sessionTab, featureTab(root)], activeId: sessionTab.id, splitId: null }, client);
    expect(await screen.findByRole('button', { name: 'Panel code graph' })).toBeInTheDocument();
    fireEvent.click(strip().getByRole('button', { name: 'Close Child session' }));
    expect(screen.getByText('No code graph')).toBeInTheDocument();
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: childSession, view: 'change-graph' }));
    expect(stored()).toMatchObject({ activeId: 'session', splitId: 'change-graph:session' });
  });

  it('runs queued console commands: files beside the console, popped-out files and every session view', async () => {
    const popOut = vi.fn(async () => true);
    mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    act(() => queueWorkspaceAction({ type: 'open-file', session: childSession, path: 'out/notes.md', mode: 'source' }));
    expect(await screen.findByText('File view out/notes.md source')).toBeInTheDocument();
    expect(stored()).toMatchObject({ activeId: 'session', splitId: 'file:session:out/notes.md' });
    act(() => queueWorkspaceAction({ type: 'open-file', session: childSession, path: 'out/other.md', popOut: true }));
    expect(stored().splitId).toBe('file:session:out/other.md');
    (window as unknown as { desktop: unknown }).desktop = { windows: { popOut } };
    act(() => queueWorkspaceAction({ type: 'open-file', session: childSession, path: 'out/pop.md', popOut: true }));
    expect(popOut).toHaveBeenCalledWith(expect.objectContaining({ label: 'pop.md' }));
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: childSession, view: 'code-graph', path: 'proj' }));
    expect(await screen.findByRole('button', { name: 'Code graph view proj' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('cw-code-graph-sessions')!)).toEqual([childSession.id]);
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: childSession, view: 'changes' }));
    expect(await screen.findByRole('button', { name: 'Changes view null' })).toBeInTheDocument();
    expect(stored().splitId).toBe('changes:session');
    fireEvent.click(screen.getByRole('button', { name: 'Changes view null' }));
    expect(await screen.findByRole('button', { name: 'Changes view src/d.ts' })).toBeInTheDocument();
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: childSession, view: 'changes' }));
    expect(screen.getByRole('button', { name: 'Changes view src/d.ts' })).toBeInTheDocument();
  });

  it('opens the working-changes review as a regular tab when its console is not in front', async () => {
    mount({ tabs: [featureTab(leaf)], activeId: 'feature:leaf', splitId: null });
    await screen.findByText('Dashboard leaf');
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: namelessSession, view: 'changes' }));
    expect(stored()).toMatchObject({ activeId: 'changes:nameless', splitId: null });
    expect(stored().tabs[1]).toMatchObject({ label: 'Changes' });
    act(() => queueWorkspaceAction({ type: 'open-file', session: namelessSession, path: 'a.txt' }));
    expect(stored().tabs.find((tab) => tab.id === 'nameless')).toMatchObject({ label: 'Session' });
  });

  it('switches a file tab to its source and pops it out of the IDE', async () => {
    const popOut = vi.fn(async () => true);
    (window as unknown as { desktop: unknown }).desktop = { windows: { popOut } };
    const file: WorkspaceTab = { kind: 'file', id: 'file:session:deck.html', label: 'deck.html', session: childSession, path: 'deck.html' };
    mount({ tabs: [sessionTab, file], activeId: file.id, splitId: null });
    expect(await screen.findByText('File view deck.html default')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show file source' }));
    expect(await screen.findByText('File view deck.html source')).toBeInTheDocument();
    fireEvent.click(strip().getByRole('button', { name: 'Open Child session in a separate window' }));
    expect(popOut).toHaveBeenCalledWith(expect.objectContaining({ label: 'Child session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pop out file' }));
    expect(popOut).toHaveBeenCalledWith(expect.objectContaining({ label: 'deck.html' }));
    await waitFor(() => expect(stored().tabs).toHaveLength(0));
  });

  it('hides pop-out controls when the desktop shell cannot pop out windows', async () => {
    (window as unknown as { desktop: unknown }).desktop = { windows: {} };
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    expect(screen.queryByRole('button', { name: /in a separate window/ })).toBeNull();
  });

  it('toggles a side-by-side full screen from the PR preview and keeps session views beside the console', async () => {
    const preview: WorkspaceTab = { kind: 'changes', id: 'preview:session', label: 'Preview · Child session', session: childSession, path: null, mode: 'preview' };
    const view = mount({ tabs: [sessionTab, preview], activeId: sessionTab.id, splitId: preview.id });
    await screen.findByText('Preview view null');
    const workspace = view.container.querySelector('.workspace')!;
    fakeFullscreen(workspace);
    fireEvent.click(screen.getByRole('button', { name: 'Toggle preview fullscreen' }));
    await waitFor(() => expect(workspace).toHaveClass('is-fullscreen'));
    expect(screen.getByRole('button', { name: 'Show one tab' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show one tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Panel change graph' }));
    expect(stored().activeId).toBe('change-graph:session');
    fireEvent.click(screen.getByRole('button', { name: 'Panel session file' }));
    expect(stored().activeId).toBe('file:session:out/deck.html');
    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    await waitFor(() => expect(workspace).not.toHaveClass('is-fullscreen'));
  });

  it('restores the active tab after full screen even when the previous layout was closed', async () => {
    const view = mount({ tabs: [sessionTab, featureTab(leaf), featureTab(root)], activeId: sessionTab.id, splitId: 'feature:leaf' });
    await screen.findByText('Terminal session');
    const workspace = view.container.querySelector('.workspace')!;
    fakeFullscreen(workspace);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fullscreen tab' }));
    await waitFor(() => expect(workspace).toHaveClass('is-fullscreen'));
    fireEvent.click(strip().getByRole('button', { name: 'Close Leaf' }));
    fireEvent.click(strip().getByRole('button', { name: 'Close Child session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    await waitFor(() => expect(workspace).not.toHaveClass('is-fullscreen'));
    expect(stored()).toMatchObject({ activeId: 'feature:root', splitId: null });
  });

  it('reports a window without full screen support and non-Error failures', async () => {
    const view = mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fullscreen tab' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Fullscreen is unavailable in this window.');
    const workspace = view.container.querySelector('.workspace')!;
    Object.defineProperty(workspace, 'requestFullscreen', { configurable: true, value: vi.fn(async () => { throw 'blocked'; }) });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fullscreen tab' }));
    expect(await screen.findByText('Fullscreen could not be changed. Retry from Tab actions.')).toBeInTheDocument();
  });
});

describe('WorkspaceView agents, launches and restores', () => {
  it('explains an agent without a registered UI', async () => {
    mount({ tabs: [{ ...agentTab, agentId: 'ghost' }], activeId: agentTab.id, splitId: null });
    expect(await screen.findByText('Unknown agent')).toBeInTheDocument();
    expect(screen.getByText('No UI is registered for "ghost".')).toBeInTheDocument();
  });

  it('opens an agent console beside it in full screen and ignores a console request from a closed board', async () => {
    const view = mount({ tabs: [agentTab, featureTab(root)], activeId: agentTab.id, splitId: null });
    await screen.findByText('Agent view');
    const workspace = view.container.querySelector('.workspace')!;
    fakeFullscreen(workspace);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Review Board · Leaf' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fullscreen tab' }));
    await waitFor(() => expect(workspace).toHaveClass('is-fullscreen'));
    const ctx = captured.agentCtx!;
    act(() => ctx.openSessionBeside?.(childSession, 'Review console'));
    expect(stored()).toMatchObject({ activeId: agentTab.id, splitId: childSession.id });
    expect(screen.getByRole('button', { name: 'Show one tab' })).toBeInTheDocument();
    fireEvent.click(strip().getByRole('button', { name: 'Close Review Board · Leaf' }));
    const before = stored();
    act(() => ctx.openSessionBeside?.(namelessSession, 'Late console'));
    expect(stored()).toEqual(before);
  });

  it('focuses an open Review Board from the bulk tracker and ignores boards that are not open', async () => {
    const tracker: WorkspaceTab = { kind: 'pr-review-tracker', id: 'pr-review-tracker:root', label: 'Root', feature: root, prs: [{ featureId: leaf.id, number: 1, title: 'PR' }] };
    mount({ tabs: [agentTab, tracker], activeId: tracker.id, splitId: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Open missing board' }));
    expect(stored().activeId).toBe(tracker.id);
    fireEvent.click(screen.getByRole('button', { name: 'Open tracked board' }));
    expect(stored().activeId).toBe(agentTab.id);
  });

  it('opens launched agents and Review Boards and reopens returned windows', async () => {
    const onLaunchConsumed = vi.fn();
    const { rerenderWith } = mount({ tabs: [], activeId: null, splitId: null }, createClient(), {
      launch: { nonce: 1, intent: { kind: 'agent', feature: leaf, attached } }, onLaunchConsumed,
    });
    expect(stored().activeId).toBe('agent:review-board:leaf');
    rerenderWith({ launch: { nonce: 2, intent: { kind: 'review-board', feature: root } }, onLaunchConsumed: undefined });
    expect(stored().activeId).toBe('agent:review-board:root');
    expect(onLaunchConsumed).toHaveBeenCalledTimes(1);
    rerenderWith({ launch: { nonce: 2, intent: { kind: 'review-board', feature: root } }, reopen: { tab: sessionTab as Extract<WorkspaceTab, { kind: 'session' }>, label: 'Child session', nonce: 1 } });
    expect(stored().activeId).toBe(sessionTab.id);
  });

  it('forgets a launched session once its feature is deleted', async () => {
    const launched = { ...childSession, id: 'launched' };
    mount({ tabs: [], activeId: null, splitId: null }, createClient(), {
      launch: { nonce: 1, intent: { kind: 'session', session: launched, label: 'Launched' } },
    });
    expect(await screen.findByText('Terminal launched')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete leaf' }));
    await waitFor(() => expect(stored().tabs).toHaveLength(0));
  });

  it('reports the monitoring origin and restores its layout', async () => {
    let restore!: () => void;
    const onMonitoringOrigin = vi.fn((callback: () => void) => { restore = callback; });
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: 'feature:leaf' }, createClient(), { onMonitoringOrigin });
    await screen.findByText('Terminal session');
    fireEvent.click(strip().getByRole('tab', { name: /Leaf/ }));
    act(() => restore());
    expect(stored()).toMatchObject({ activeId: 'feature:leaf', splitId: null });
    expect(onMonitoringOrigin).toHaveBeenCalled();
  });

  it('reports a provider switch that cannot open a session and reuses the pending switch', async () => {
    const client = createClient();
    client.listSessions.mockRejectedValue('offline');
    client.getProviderBootstrap.mockResolvedValue({ defaultProvider: 'copilot', selectionRequired: true, providers: [] });
    const { rerenderWith } = mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null }, client, { providerSwitch: { providerId: 'claude', nonce: 1 } });
    expect(await screen.findByText('CLI changed, but the workspace session could not be opened: offline')).toBeInTheDocument();
    const calls = client.listSessions.mock.calls.length;
    rerenderWith({ providerSwitch: { providerId: 'claude', nonce: 1 } });
    await act(async () => {});
    expect(client.listSessions.mock.calls.length).toBe(calls);
  });

  it('opens an unnamed compatible session after a provider switch', async () => {
    const client = createClient();
    const claude = { ...namelessSession, provider: 'claude', id: 'claude-session' };
    client.listSessions.mockResolvedValue([claude]);
    mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null }, client, { providerSwitch: { providerId: 'claude', nonce: 1 } });
    expect(await screen.findByText('Terminal claude-session')).toBeInTheDocument();
    expect(stored().tabs.find((tab) => tab.id === 'claude-session')).toMatchObject({ label: 'Session' });
  });

  it('keeps restored tabs when sessions or agents cannot be loaded and confirms imported features', async () => {
    const client = createClient();
    client.listSessions.mockRejectedValue(new Error('offline'));
    client.listFeatureAgents.mockRejectedValue(new Error('offline'));
    const tracker: WorkspaceTab = { kind: 'pr-review-tracker', id: 'pr-review-tracker:root', label: 'Root', feature: root, prs: [] };
    mount({ tabs: [sessionTab, agentTab, tracker], activeId: sessionTab.id, splitId: null }, client, {
      launch: { nonce: 1, intent: { kind: 'review-board', feature: leaf } },
    });
    await waitFor(() => expect(client.listFeatureAgents).toHaveBeenCalled());
    await waitFor(() => expect(stored().tabs.map((tab) => tab.id)).toEqual(expect.arrayContaining([sessionTab.id, agentTab.id, tracker.id])));
  });

  it('stops restoring when unmounted while pull request metadata loads', async () => {
    const client = createClient();
    let finish!: (value: unknown) => void;
    client.getPrReview.mockReturnValue(new Promise((resolve) => { finish = resolve as (value: unknown) => void; }));
    const tracker: WorkspaceTab = { kind: 'pr-review-tracker', id: 'pr-review-tracker:root', label: 'Root', feature: root, prs: [] };
    const view = mount({ tabs: [tracker], activeId: tracker.id, splitId: null }, client);
    await waitFor(() => expect(client.getPrReview).toHaveBeenCalled());
    view.unmount();
    await act(async () => { finish({ featureId: leaf.id, pull: { number: 9, title: 'Late', url: '' } }); });
    expect(stored().tabs[0]).toMatchObject({ prs: [] });
  });

  it('ignores a persisted split that names a missing tab', async () => {
    mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: 'missing' });
    expect(await screen.findByText('Terminal session')).toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'Resize split view' })).toBeNull();
  });
});

describe('WorkspaceView tab strip', () => {
  it('opens and closes the side pane from tab buttons and the pane header', async () => {
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(strip().getByRole('button', { name: 'Open Leaf to the side' }));
    expect(stored().splitId).toBe('feature:leaf');
    fireEvent.click(strip().getByRole('button', { name: 'Close side-by-side view of Leaf' }));
    expect(stored().splitId).toBeNull();
    fireEvent.click(strip().getByRole('button', { name: 'Open Leaf to the side' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close split view' }));
    expect(stored().splitId).toBeNull();
  });

  it('moves focus to the editor when the focused last tab closes', async () => {
    mount({ tabs: [featureTab(leaf)], activeId: 'feature:leaf', splitId: null });
    await screen.findByText('Dashboard leaf');
    const close = strip().getByRole('button', { name: 'Close Leaf' });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(document.querySelector('.editor-body')).toHaveFocus());
  });

  it('navigates tabs with ArrowLeft and Home', async () => {
    mount({ tabs: [sessionTab, featureTab(leaf), featureTab(root)], activeId: 'feature:root', splitId: null });
    await screen.findByText('Dashboard root');
    fireEvent.keyDown(strip().getByRole('tab', { name: /Root/ }), { key: 'ArrowLeft' });
    expect(stored().activeId).toBe('feature:leaf');
    fireEvent.keyDown(strip().getByRole('tab', { name: /Leaf/ }), { key: 'Home' });
    expect(stored().activeId).toBe(sessionTab.id);
    fireEvent.keyDown(strip().getByRole('tab', { name: /Child session/ }), { key: 'x' });
    expect(stored().activeId).toBe(sessionTab.id);
  });

  it('moves through tab actions with the keyboard and closes the menu with Tab', async () => {
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    const menu = screen.getByRole('menu', { name: 'Tab actions' });
    const items = within(menu).getAllByRole('menuitem').filter((item) => !(item as HTMLButtonElement).disabled);
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(items.at(-1)).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'a' });
    fireEvent.keyDown(menu, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('moves tab actions to another tab and hides them once that tab closes', async () => {
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem')[0]).toHaveFocus();
    fireEvent.contextMenu(strip().getByRole('tab', { name: /Leaf/ }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(strip().getByRole('tab', { name: /Leaf/ }), { key: 'Delete' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens a session tab after administrator consent when its tab was closed meanwhile', async () => {
    mount({ tabs: [{ kind: 'session', id: 'nameless', label: 'Nameless', session: namelessSession }], activeId: 'nameless', splitId: null });
    await screen.findByText('Terminal nameless');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Nameless' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reopen as administrator' }));
    const confirm = screen.getByRole('button', { name: 'Reopen as administrator' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Delete nameless session' }));
    await waitFor(() => expect(stored().tabs).toHaveLength(0));
    fireEvent.click(confirm);
    await waitFor(() => expect(stored().tabs).toHaveLength(1));
    expect(stored().tabs[0]).toMatchObject({ id: 'nameless', label: 'Session' });
  });

  it('keeps an already visible tab in place and scrolls instantly when motion is reduced', async () => {
    const scrollBy = vi.fn();
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('tabs')) return { left: 0, right: 500 } as DOMRect;
      return (this.textContent?.includes('Root') ? { left: 450, right: 650 } : { left: 100, right: 300 }) as DOMRect;
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, value: scrollBy });
    const matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia });
    try {
      mount({ tabs: [featureTab(leaf), featureTab(root)], activeId: 'feature:leaf', splitId: null });
      await screen.findByText('Dashboard leaf');
      expect(scrollBy).not.toHaveBeenCalled();
      fireEvent.click(strip().getByRole('tab', { name: /Root/ }));
      await waitFor(() => expect(scrollBy).toHaveBeenCalledWith({ left: 174, behavior: 'auto' }));
      expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    } finally {
      Reflect.deleteProperty(window, 'matchMedia');
      width.mockRestore();
      rect.mockRestore();
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollBy');
    }
  });
});

describe('WorkspaceView remaining interactions', () => {
  it('dismisses tab actions on outside clicks and resizes, ignores right clicks on the menu and closes a tab', async () => {
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent.click(window);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    const menu = screen.getByRole('menu');
    expect(fireEvent.contextMenu(menu)).toBe(false);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Close this' }));
    expect(stored().tabs.map((tab) => tab.id)).toEqual(['feature:leaf']);
  });

  it('closes terminal diagnostics from the terminal', async () => {
    mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Terminal diagnostics' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close diagnostics session' }));
    expect(screen.getByText('Terminal session')).toBeInTheDocument();
  });

  it('scales split dragging to the editor width', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1007);
    Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, value: vi.fn() });
    try {
      mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: 'feature:leaf' });
      await screen.findByText('Terminal session');
      const split = screen.getByRole('separator', { name: 'Resize split view' });
      fireEvent.pointerDown(split, { pointerId: 1, clientX: 100 });
      fireEvent.pointerMove(document, { pointerId: 1, clientX: 200 });
      fireEvent.pointerUp(document, { pointerId: 1 });
      await waitFor(() => expect(localStorage.getItem('cw-workspace-split-ratio')).not.toBeNull());
    } finally {
      width.mockRestore();
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollBy');
    }
  });

  it('restores the monitoring origin when its tab is gone', async () => {
    let restore!: () => void;
    mount({ tabs: [sessionTab, featureTab(leaf)], activeId: sessionTab.id, splitId: null }, createClient(), {
      onMonitoringOrigin: (callback) => { restore = callback; },
    });
    await screen.findByText('Terminal session');
    const original = restore;
    fireEvent.click(strip().getByRole('button', { name: 'Close Child session' }));
    act(() => original());
    expect(stored().activeId).toBe('feature:leaf');
  });

  it('reports a provider switch failure message', async () => {
    const client = createClient();
    client.listSessions.mockRejectedValue(new Error('backend down'));
    mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null }, client, { providerSwitch: { providerId: 'claude', nonce: 1 } });
    expect(await screen.findByText('CLI changed, but the workspace session could not be opened: backend down')).toBeInTheDocument();
  });

  it('moves focus to the full screen explorer toggle when the explorer hides', async () => {
    const view = mount({ tabs: [sessionTab], activeId: sessionTab.id, splitId: null });
    await screen.findByText('Terminal session');
    const workspace = view.container.querySelector('.workspace')!;
    fakeFullscreen(workspace);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Child session' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fullscreen tab' }));
    await waitFor(() => expect(workspace).toHaveClass('is-fullscreen'));
    fireEvent.click(screen.getByRole('button', { name: 'Show explorer' }));
    const collapse = screen.getByRole('button', { name: 'Collapse explorer' });
    collapse.focus();
    fireEvent.click(collapse);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show explorer' })).toHaveFocus());
  });

  it('names consoles and views from saved session names or their own names', async () => {
    window.localStorage.setItem('cw.session-names', JSON.stringify({ nameless: 'Stored name' }));
    mount({ tabs: [{ kind: 'session', id: 'nameless', label: 'Old label', session: namelessSession }], activeId: 'nameless', splitId: null });
    expect(await strip().findByRole('tab', { name: /Stored name/ })).toBeInTheDocument();
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: namelessSession, view: 'changes' }));
    expect(stored().tabs.find((tab) => tab.id === 'changes:nameless')).toMatchObject({ label: 'Changes · Stored name' });
    fireEvent.click(strip().getByRole('button', { name: 'Close Old label' }));
    act(() => queueWorkspaceAction({ type: 'open-file', session: namelessSession, path: 'a.txt' }));
    expect(stored().tabs.find((tab) => tab.id === 'nameless')).toMatchObject({ label: 'Stored name' });
    act(() => queueWorkspaceAction({ type: 'open-file', session: childSession, path: 'b.txt' }));
    expect(stored().tabs.find((tab) => tab.id === childSession.id)).toMatchObject({ label: 'Child session' });
  });

  it('reopens an unnamed console beside a session view', async () => {
    mount({ tabs: [featureTab(leaf)], activeId: 'feature:leaf', splitId: null });
    await screen.findByText('Dashboard leaf');
    act(() => queueWorkspaceAction({ type: 'open-session-view', session: namelessSession, view: 'preview' }));
    expect(stored()).toMatchObject({ activeId: 'nameless', splitId: 'preview:nameless' });
    expect(stored().tabs.find((tab) => tab.id === 'nameless')).toMatchObject({ label: 'Session' });
  });
});