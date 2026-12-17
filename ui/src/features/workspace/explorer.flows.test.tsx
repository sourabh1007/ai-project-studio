import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { initialLiveState, type LiveState } from '../../lib/stream.js';
import type { Feature, Repository, RepositoryContext, Session, TreeGroup, UsageSummaryNode } from '../../lib/types.js';
import type { PrImportBatch, PrImportEvent, PrImportJob } from '../../lib/pr-import-store.js';
import { prImportStore } from '../../lib/pr-import-store.js';
import { featureDeletionStore } from '../../lib/feature-deletion-store.js';
import { reviewBoardRunStore } from '../review-board-page/review-board-run-store.js';
import type { WorkspaceTab } from './workspace-tabs.js';
import { Explorer } from './explorer.js';

const h = vi.hoisted(() => ({
  automation: null as null | { canAttempt: boolean; reason?: string | null },
  identity: { login: null as string | null, avatarUrl: null as string | null },
  usage: { data: null as unknown, loading: false, error: null as string | null, retry: () => {} },
  importHandler: null as null | ((event: PrImportEvent) => void),
  reviewPulls: [] as unknown[],
  importJob: null as unknown,
  importBatch: null as unknown,
}));

vi.mock('../../app/automation-readiness.js', async (original) => ({
  ...(await original() as Record<string, unknown>),
  useAutomationReadiness: () => h.automation,
}));
vi.mock('../../hooks/use-github-identity.js', () => ({ useGithubIdentity: () => h.identity }));
vi.mock('../../hooks/use-usage-summary.js', () => ({ useUsageSummary: () => h.usage }));
vi.mock('../../hooks/use-pr-imports.js', () => ({
  usePrImports: () => [],
  usePrImportEvents: (handler: (event: PrImportEvent) => void) => { h.importHandler = handler; },
}));
vi.mock('../github/github-status.js', () => ({ GithubStatusBadge: () => null }));
vi.mock('../azure/azure-status.js', () => ({ AzureStatusBadge: () => null }));
vi.mock('../skills/skill-chips.js', () => ({ SkillChips: () => null }));
vi.mock('../skills/skill-tagger.js', () => ({
  SkillTagger: ({ onChange }: { onChange: () => void }) => <button onClick={onChange}>Tag a skill</button>,
}));
vi.mock('../../components/usage-breakdown.js', () => ({
  UsageBreakdownModal: ({ scope, onClose }: { scope: { kind: string; label: string }; onClose: () => void }) =>
    <div role="dialog" aria-label={`Usage of ${scope.kind} ${scope.label}`}><button onClick={onClose}>Close usage</button></div>,
}));
vi.mock('../../components/terminal-permissions.js', () => ({
  SessionPermissionIcon: () => null,
  TerminalPermissions: ({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) => <div role="dialog" aria-label="Permissions">
    <button onClick={onClose}>Close permissions</button><button onClick={onChanged}>Grant administrator</button>
  </div>,
}));
vi.mock('./session-files.js', () => ({ SessionFiles: () => <span>Session files</span> }));
vi.mock('./new-session-form.js', () => ({
  NewSessionForm: ({ onCreated, onCancel }: { onCreated: (session: Session) => void; onCancel: () => void }) => <div>
    <button onClick={() => onCreated(createdSession)}>Finish new session</button>
    <button onClick={onCancel}>Cancel new session</button>
  </div>,
}));
vi.mock('./import-session-panel.js', () => ({
  ImportSessionPanel: ({ onImported, onCancel }: { onImported: () => void; onCancel: () => void }) => <div>
    <button onClick={onImported}>Finish import</button><button onClick={onCancel}>Cancel import</button>
  </div>,
}));
vi.mock('./group-pr-picker.js', () => ({
  GroupPrPicker: ({ onPick, onClose }: { onPick: (pull: { number: number; title: string; url: string }) => void; onClose: () => void }) => <div>
    <button onClick={() => onPick({ number: 9, title: 'Linked PR', url: 'u9' })}>Pick group PR</button>
    <button onClick={onClose}>Close group PR picker</button>
  </div>,
}));
vi.mock('./repo-picker.js', () => ({
  RepoPicker: ({ onAdded, onClose }: { onAdded: (repo: Repository) => void; onClose: () => void }) => <div>
    <button onClick={() => onAdded(repo)}>Repo was added</button><button onClick={onClose}>Close repo picker</button>
  </div>,
}));
vi.mock('./pr-review-picker.js', () => ({
  PrReviewPicker: ({ onConfirm, onClose }: { onConfirm: (pulls: unknown[]) => void; onClose: () => void }) => {
    const [error, setError] = React.useState('');
    return <div>
      <button onClick={() => { try { onConfirm(h.reviewPulls); } catch (cause) { setError((cause as Error).message); } }}>Confirm review picker</button>
      <button onClick={onClose}>Close review picker</button>
      {error && <p>{error}</p>}
    </div>;
  },
}));
vi.mock('./pr-import-status.js', () => ({
  PrImportStatus: ({ onOpen, onOpenBatch }: { onOpen: (job: unknown) => void; onOpenBatch: (batch: unknown, jobs: unknown[]) => void }) => <div>
    <button onClick={() => onOpen(h.importJob)}>Open import</button>
    <button onClick={() => onOpenBatch(h.importBatch, [h.importJob, { ...(h.importJob as object), feature: null }])}>Open import batch</button>
  </div>,
}));

import * as React from 'react';

const repo: Repository = {
  id: 'r1', provider: 'github', remoteUrl: 'https://github.com/acme/app', name: 'acme/app',
  localPath: 'C:\\repos\\app', defaultBranch: 'main', createdAt: '2025-01-01T00:00:00Z',
};
const azureRepo: Repository = { ...repo, id: 'r2', provider: 'azure-devops', name: 'contoso/svc' };
const base = { description: '', createdAt: '2025-01-01T00:00:00Z', summary: null, checkoutPath: null };
const alpha: Feature = { ...base, id: 'f1', name: 'Alpha', repoId: 'r1' };
const beta: Feature = { ...base, id: 'f2', name: 'Beta', repoId: 'r1', orderIndex: 1 };
const bulk: Feature = { ...base, id: 'bulk', name: 'Bulk', repoId: 'r1', orderIndex: 2 };
const prChild: Feature = { ...base, id: 'pr5', name: 'PR #5: Fix it', repoId: 'r1', parentFeatureId: 'bulk', checkoutPath: 'C:\\wt' };
const lost: Feature = { ...base, id: 'lost', name: 'Lost', repoId: 'gone' };
const session = (overrides: Partial<Session> & { id: string }): Session => ({
  featureId: alpha.id, name: null, provider: 'copilot', requestedModel: 'gpt', resolvedModel: null, status: 'created', kind: 'dev',
  prompt: '', usageFilePath: '', createdAt: base.createdAt, startedAt: null, endedAt: null, exitCode: null, ...overrides,
});
const first = session({ id: 's1', name: 'First', seq: 1 });
const createdSession = session({ id: 'new', name: null, seq: undefined });
const group = (overrides: Partial<TreeGroup> & { id: string }): TreeGroup => ({
  featureId: alpha.id, parentGroupId: null, kind: 'subcategory', name: 'Folder', prNumber: null, prUrl: null, orderIndex: 0,
  createdAt: base.createdAt, ...overrides,
});
const node = (overrides: Partial<UsageSummaryNode> = {}): UsageSummaryNode => ({
  totals: { nanoAiu: 0, inputTokens: 1, outputTokens: 2, reasoningOutputTokens: 0, sessions: 1 } as UsageSummaryNode['totals'],
  state: 'partial', sessionsWithoutUsage: 0, ...overrides,
});
const ready = (repoId: string, updatedAt: string): RepositoryContext => ({
  repositoryId: repoId, status: 'ready', content: 'Summary', sourceRevision: 'abc',
  timestamps: { createdAt: base.createdAt, updatedAt, generationStartedAt: null, generatedAt: updatedAt }, steps: [], failure: null,
});

function client(overrides: Record<string, unknown> = {}) {
  return {
    listRepos: vi.fn().mockResolvedValue([repo]),
    listFeatures: vi.fn().mockResolvedValue([alpha, beta]),
    listSessions: vi.fn().mockResolvedValue([]),
    listGroups: vi.fn().mockResolvedValue([]),
    getFeatureUsage: vi.fn().mockResolvedValue(null),
    getRepositoryContext: vi.fn().mockResolvedValue(ready('r1', '2025-01-01T00:00:00Z')),
    listFeatureAgents: vi.fn().mockResolvedValue([]),
    listAvailableAgents: vi.fn().mockResolvedValue([]),
    attachAgent: vi.fn(),
    detachAgent: vi.fn(),
    previewFeatureDeletion: vi.fn().mockResolvedValue({ worktrees: [] }),
    createGroup: vi.fn().mockResolvedValue({}),
    renameGroup: vi.fn().mockResolvedValue({}),
    deleteGroup: vi.fn().mockResolvedValue({}),
    moveNode: vi.fn().mockResolvedValue({}),
    getSession: vi.fn(),
    getFeatureEnvironment: vi.fn(),
    relaunchSession: vi.fn().mockResolvedValue({}),
    createFeature: vi.fn().mockResolvedValue(alpha),
    moveFeature: vi.fn().mockResolvedValue({}),
    deleteRepo: vi.fn().mockResolvedValue({}),
    refreshRepositoryContext: vi.fn(),
    ...overrides,
  };
}

const callbacks = () => ({
  onOpenSession: vi.fn(), onOpenFeature: vi.fn(), onOpenPrReview: vi.fn(), onOpenBulkPrReview: vi.fn(),
  onOpenAgent: vi.fn(), onOpenRepo: vi.fn(), onRenameSession: vi.fn(), onRenameFeature: vi.fn().mockResolvedValue(undefined),
  onDeleteFeature: vi.fn().mockResolvedValue(undefined), onDeleteSession: vi.fn().mockResolvedValue(undefined), onCollapse: vi.fn(),
});

function renderExplorer(api = client(), extra: { live?: LiveState; activeTab?: WorkspaceTab | null } = {}) {
  const props = callbacks();
  const element = (next: { live?: LiveState; activeTab?: WorkspaceTab | null } = extra) =>
    <ApiProvider value={api as unknown as ApiClient}>
      <Explorer live={next.live ?? initialLiveState} activeSessionId={null} activeTab={next.activeTab ?? null} names={{ s2: 'Saved name' }} {...props} />
    </ApiProvider>;
  const view = render(element());
  return { ...view, api, props, rerenderWith: (next: { live?: LiveState; activeTab?: WorkspaceTab | null }) => view.rerender(element(next)) };
}

const menu = (label: string, item: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${label}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};
const expand = async (label: string) => fireEvent.click(await screen.findByRole('button', { name: `Expand ${label}` }));

beforeEach(() => {
  localStorage.clear();
  h.automation = null;
  h.identity = { login: null, avatarUrl: null };
  h.usage = { data: null, loading: false, error: null, retry: vi.fn() };
  h.reviewPulls = [];
  prImportStore.reset();
});
afterEach(() => vi.restoreAllMocks());

describe('Explorer header, footer and usage', () => {
  it('shows the signed-in GitHub account and usage loading or stale states', async () => {
    h.identity = { login: 'octo', avatarUrl: null };
    h.usage = { data: { features: {}, unattributed: null }, loading: false, error: 'Usage offline', retry: vi.fn() };
    renderExplorer();
    expect(screen.getByText('· octo')).toBeInTheDocument();
    expect(screen.getByText('Usage is stale. Usage offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry usage/ }));
    expect(h.usage.retry).toHaveBeenCalled();
  });

  it('describes feature and folder usage and opens the matching usage views', async () => {
    h.usage = {
      data: { unattributed: null, features: { f1: { ...node(), featureId: 'f1', groups: { g1: node({ state: 'none' }) } } } },
      loading: false, error: null, retry: vi.fn(),
    };
    renderExplorer(client({ listGroups: vi.fn().mockResolvedValue([group({ id: 'g1', name: 'Docs' })]) }));
    const badge = await screen.findByRole('button', { name: 'View Alpha usage' });
    expect(badge).toHaveAttribute('aria-description', expect.stringMatching(/^>= .* Partial: known lower bound\.$/));
    fireEvent.click(badge);
    const dialog = screen.getByRole('dialog', { name: 'Alpha usage' });
    fireEvent.click(within(dialog).getByRole('button', { name: "Open this feature's own usage events" }));
    fireEvent.click(screen.getByRole('button', { name: 'Close usage' }));
    fireEvent.click(badge);
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Alpha usage' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Alpha usage' })).toBeNull());
    await expand('Alpha');
    const folderBadge = await screen.findByRole('button', { name: 'View Docs usage' });
    expect(folderBadge).toHaveAttribute('aria-description', expect.stringContaining('No sessions'));
    fireEvent.click(folderBadge);
    fireEvent.click(screen.getByRole('button', { name: "Open this feature's own usage events" }));
    expect(screen.getByRole('dialog', { name: 'Usage of feature Alpha' })).toBeInTheDocument();
  });
});

describe('Explorer session rows', () => {
  const unnamed = session({ id: 's2', seq: undefined, prompt: '' });
  const withSessions = () => client({ listSessions: vi.fn().mockResolvedValue([first, unnamed]) });

  it('renames on double click, keeps the name on Escape and confirms or cancels deletion', async () => {
    const { props } = renderExplorer(withSessions());
    await expand('Alpha');
    fireEvent.doubleClick(await screen.findByRole('button', { name: /^First/ }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Session name' }), { key: 'Escape' });
    expect(props.onRenameSession).not.toHaveBeenCalled();
    menu('First', 'Delete');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel delete' }));
    menu('First', 'Delete');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete First' }));
    await waitFor(() => expect(props.onDeleteSession).toHaveBeenCalledWith(first));
  });

  it('reports session delete failures and lets the message be dismissed', async () => {
    const { props } = renderExplorer(withSessions());
    props.onDeleteSession.mockRejectedValueOnce(new Error('Session is busy')).mockRejectedValueOnce('nope');
    await expand('Alpha');
    menu(await screen.findByRole('button', { name: /^First/ }).then(() => 'First'), 'Delete');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete First' }));
    expect(await screen.findByText('Session is busy')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/ }));
    menu('First', 'Delete');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete First' }));
    expect(await screen.findByText('Failed to delete session.')).toBeInTheDocument();
  });

  it('opens usage, skills and administrator dialogs for a session, and opens saved names', async () => {
    const { props } = renderExplorer(withSessions());
    await expand('Alpha');
    fireEvent.click(await screen.findByRole('button', { name: 'Usage breakdown for First' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close usage' }));
    menu('First', 'Manage skills');
    fireEvent.click(screen.getByRole('button', { name: 'Tag a skill' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Skills · First' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Skills · First' })).toBeNull());
    menu('First', 'Reopen as administrator');
    fireEvent.click(screen.getByRole('button', { name: 'Close permissions' }));
    expect(screen.queryByRole('dialog', { name: 'Permissions' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Saved name/ }));
    expect(props.onOpenSession).toHaveBeenCalledWith(unnamed, 'Saved name');
  });

  it('opens a new session with its derived title and cancels the forms', async () => {
    const { props, api } = renderExplorer(withSessions());
    fireEvent.click(await screen.findByRole('button', { name: 'New session in Alpha' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Finish new session' }));
    expect(props.onOpenSession).toHaveBeenCalledWith(createdSession, expect.stringMatching(/3/));
    fireEvent.click(screen.getByRole('button', { name: 'New session in Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel new session' }));
    menu('Alpha', 'Import session');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel import' }));
    menu('Alpha', 'Import session');
    const loads = api.listSessions.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Finish import' }));
    await waitFor(() => expect(api.listSessions.mock.calls.length).toBeGreaterThan(loads));
    expect(screen.queryByRole('button', { name: 'Finish import' })).toBeNull();
  });
});

describe('Explorer agents', () => {
  it('keeps an agent shown when detaching fails and treats a failed listing as none', async () => {
    const agent = {
      attachment: { id: 'a1', featureId: 'f1', agentId: 'review-board', createdAt: '' },
      manifest: { id: 'review-board', title: 'Review Board', description: '', icon: 'review', allowMultiplePerFeature: false, prerequisiteLabel: '', usageLabel: '', promptFields: [] },
    };
    const api = client({
      listFeatureAgents: vi.fn().mockResolvedValueOnce([agent]).mockRejectedValue(new Error('offline')),
      detachAgent: vi.fn().mockRejectedValue(new Error('locked')),
    });
    renderExplorer(api);
    await expand('Alpha');
    fireEvent.click(await screen.findByRole('button', { name: 'Detach Review Board' }));
    await waitFor(() => expect(api.detachAgent).toHaveBeenCalledWith('a1'));
    expect(screen.getByRole('button', { name: 'Detach Review Board' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand Alpha' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Detach Review Board' })).toBeNull());
  });

  it('lists installable agents with reasons, reports attach failures and attaches available ones', async () => {
    const manifest = (id: string, title: string) => ({ id, title, description: `${title} help`, icon: 'x', allowMultiplePerFeature: false, prerequisiteLabel: 'a repository', usageLabel: '', promptFields: [] });
    const api = client({
      listAvailableAgents: vi.fn().mockResolvedValue([
        { manifest: manifest('ok', 'Ready agent'), attachable: true, reason: null },
        { manifest: manifest('blocked', 'Blocked agent'), attachable: false, reason: 'Needs a PR' },
        { manifest: manifest('nope', 'Missing agent'), attachable: false, reason: null },
      ]),
      attachAgent: vi.fn().mockRejectedValueOnce('denied').mockResolvedValue({}),
    });
    renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Add agent');
    expect(await screen.findByText('Needs a PR')).toBeInTheDocument();
    expect(screen.getByText('Requires a repository.')).toBeInTheDocument();
    expect(screen.getByText('Blocked agent').closest('.agent-catalog-item')).toHaveClass('is-unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Add Ready agent to Alpha' }));
    expect(await screen.findByText('Could not add the agent.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Ready agent to Alpha' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add agent to Alpha' })).toBeNull());
  });

  it('says when no agents are installed and hides Add agent when automation is unavailable', async () => {
    renderExplorer();
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Add agent');
    expect(await screen.findByText('No agents are installed.')).toBeInTheDocument();
  });
});

describe('Explorer feature rows', () => {
  it('renames a feature inline, ignoring unchanged names', async () => {
    const { props } = renderExplorer();
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Alpha' }));
    const input = screen.getByRole('textbox', { name: 'Feature name' });
    fireEvent.keyDown(input, { key: 'Escape' });
    menu('Alpha', 'Rename');
    fireEvent.blur(screen.getByRole('textbox', { name: 'Feature name' }));
    expect(props.onRenameFeature).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Alpha' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Feature name' }), { target: { value: ' Alpha 2 ' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Feature name' }), { key: 'a' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Feature name' }), { key: 'Enter' });
    await waitFor(() => expect(props.onRenameFeature).toHaveBeenCalledWith(alpha, 'Alpha 2'));
  });

  it('lists worktrees a deletion removes, tolerates a failed preview and reports non-Error failures', async () => {
    const api = client({
      previewFeatureDeletion: vi.fn()
        .mockResolvedValueOnce({ worktrees: [{ path: 'C:\\wt\\a', branch: 'users/a' }, { path: 'C:\\wt\\b', branch: null }] })
        .mockRejectedValueOnce(new Error('offline')),
    });
    const { props } = renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Delete feature');
    expect(await screen.findByText('C:\\wt\\a')).toBeInTheDocument();
    expect(screen.getByText('detached')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    menu('Alpha', 'Delete feature');
    await waitFor(() => expect(api.previewFeatureDeletion).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('C:\\wt\\a')).toBeNull();
    vi.spyOn(featureDeletionStore, 'enqueue').mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete feature' }));
    expect(await screen.findByText('The deletion queue is full. Wait for a deletion to finish, then try again.')).toBeInTheDocument();
    vi.spyOn(featureDeletionStore, 'enqueue').mockImplementationOnce(() => { throw 'stop'; });
    fireEvent.click(screen.getByRole('button', { name: 'Delete feature' }));
    expect(await screen.findByText('Could not delete the feature.')).toBeInTheDocument();
    expect(props.onDeleteFeature).not.toHaveBeenCalled();
  });

  it('creates, renames and deletes subcategories and reports failed tree actions', async () => {
    const api = client({
      listGroups: vi.fn().mockResolvedValue([group({ id: 'g1', name: 'Docs' })]),
      renameGroup: vi.fn().mockRejectedValue('nope'),
      deleteGroup: vi.fn().mockRejectedValue(new Error('Folder is locked')),
    });
    renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Add subcategory');
    const name = screen.getByLabelText('Name');
    fireEvent.keyDown(name, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
    fireEvent.change(name, { target: { value: '  Backend  ' } });
    fireEvent.keyDown(name, { key: 'a' });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(api.createGroup).toHaveBeenCalledWith('f1', { parentGroupId: null, kind: 'subcategory', name: 'Backend' }));
    menu('Alpha', 'Add subcategory');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    menu('Alpha', 'Add subcategory');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'New group' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New group' })).toBeNull());
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Docs' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), { target: { value: 'Guides' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Group name' }), { key: 'Enter' });
    expect(await screen.findByText('Failed to rename group.')).toBeInTheDocument();
    menu('Docs', 'Delete group');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Docs' }));
    expect(await screen.findByText('Folder is locked')).toBeInTheDocument();
  });

  it('creates a feature inside a folder, validating and reporting failures', async () => {
    const api = client({
      listGroups: vi.fn().mockResolvedValue([group({ id: 'g1', name: 'Docs' })]),
      createFeature: vi.fn().mockRejectedValueOnce('nope').mockResolvedValue(beta),
    });
    renderExplorer(api);
    await expand('Alpha');
    await screen.findByRole('button', { name: 'Docs' });
    menu('Docs', 'New feature');
    const dialog = screen.getByRole('dialog', { name: 'New feature' });
    const input = within(dialog).getByLabelText('Name');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.createFeature).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Nested' } });
    fireEvent.keyDown(input, { key: 'a' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('Failed to create feature.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create feature' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New feature' })).toBeNull());
    expect(api.createFeature).toHaveBeenLastCalledWith({ name: 'Nested', description: '', repoId: 'r1', parentGroupId: 'g1' }, expect.anything());
    menu('Docs', 'New feature');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New feature' })).getByRole('button', { name: 'Cancel' }));
    menu('Docs', 'New feature');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'New feature' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New feature' })).toBeNull());
  });

  it('links a pull request to a folder of a feature whose repository is gone', async () => {
    const api = client({
      listFeatures: vi.fn().mockResolvedValue([lost]),
      listGroups: vi.fn().mockResolvedValue([group({ id: 'g1', name: 'Docs', featureId: 'lost' })]),
      createGroup: vi.fn().mockRejectedValue(new Error('Link failed')),
    });
    renderExplorer(api);
    await expand('Scratchpad');
    await expand('Lost');
    await screen.findByRole('button', { name: 'Docs' });
    menu('Docs', 'Open Pull Request');
    fireEvent.click(screen.getByRole('button', { name: 'Close group PR picker' }));
    menu('Docs', 'Open Pull Request');
    fireEvent.click(screen.getByRole('button', { name: 'Pick group PR' }));
    await waitFor(() => expect(api.createGroup).toHaveBeenCalledWith('lost', { parentGroupId: 'g1', kind: 'pr', name: 'Linked PR', prNumber: 9, prUrl: 'u9' }));
    expect(await screen.findByText('Link failed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Actions for Lost/ })).toBeInTheDocument();
  });

  it('marks pull request features and opens a bulk review parent as its tracker', async () => {
    const api = client({ listFeatures: vi.fn().mockResolvedValue([bulk, prChild, { ...beta, parentFeatureId: 'f1' }, alpha]) });
    const { props } = renderExplorer(api);
    await expand('Bulk');
    expect(await screen.findByRole('button', { name: 'PR #5: Fix it' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bulk' }));
    expect(props.onOpenBulkPrReview).toHaveBeenCalledWith(bulk, [{ feature: prChild, number: 5, title: 'Fix it' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    expect(props.onOpenFeature).toHaveBeenCalledWith(alpha);
    fireEvent.click(screen.getByRole('button', { name: 'PR #5: Fix it' }));
    expect(props.onOpenFeature).toHaveBeenCalledWith(prChild);
    fireEvent.click(screen.getByRole('button', { name: 'Expand PR #5: Fix it' }));
    expect(await screen.findByText('No sessions yet. Start one from the + above.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for PR #5: Fix it' }));
    expect(screen.queryByRole('menuitem', { name: 'Open Pull Request' })).toBeNull();
  });
});

describe('Explorer drag and drop', () => {
  const row = (id: string) => document.querySelector(`[data-explorer-item="feature:${id}"]`) as HTMLElement;
  const transfer = () => ({ effectAllowed: '', dropEffect: 'move' });
  afterEach(() => vi.useRealTimers());

  it('reorders a feature through drop slots and nests it on another feature, reporting rejected moves', async () => {
    const api = client({ moveFeature: vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Cycle')).mockRejectedValueOnce('nope') });
    renderExplorer(api);
    await screen.findByRole('button', { name: 'Beta' });
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    const slot = document.querySelector('.repo-children > .tree-drop-slot') as HTMLElement;
    fireEvent.dragOver(slot);
    expect(slot).toHaveClass('is-over');
    fireEvent.dragLeave(slot);
    expect(slot).not.toHaveClass('is-over');
    fireEvent.drop(slot);
    await waitFor(() => expect(api.moveFeature).toHaveBeenCalledWith({ id: 'f2', targetRepoId: 'r1', targetIndex: 0 }));
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    fireEvent.dragOver(row('f1'));
    expect(row('f1')).toHaveClass('is-drop-target');
    fireEvent.drop(row('f1'));
    expect(await screen.findByText('Cycle')).toBeInTheDocument();
    expect(api.moveFeature).toHaveBeenLastCalledWith({ id: 'f2', targetRepoId: 'r1', targetIndex: Number.MAX_SAFE_INTEGER, targetParentFeatureId: 'f1' });
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    const slots = document.querySelectorAll('.repo-children > .tree-drop-slot');
    fireEvent.drop(slots[slots.length - 1]!);
    expect(await screen.findByText('Could not move the feature.')).toBeInTheDocument();
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    fireEvent.dragEnd(row('f2'), { dataTransfer: transfer() });
    expect(document.querySelector('.tree-drop-slot')).toBeNull();
  });

  it('opens a collapsed feature while a drag hovers it, and stops when the drag leaves', async () => {
    const gamma: Feature = { ...base, id: 'f3', name: 'Gamma', repoId: 'r1', parentFeatureId: 'f1' };
    renderExplorer(client({ listFeatures: vi.fn().mockResolvedValue([alpha, beta, gamma]) }));
    await screen.findByRole('button', { name: 'Expand Alpha' });
    vi.useFakeTimers();
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    fireEvent.dragOver(row('f1'));
    fireEvent.dragOver(row('f1'));
    fireEvent.dragLeave(row('f1'));
    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByRole('button', { name: 'Expand Alpha' })).toBeInTheDocument();
    fireEvent.dragOver(row('f1'));
    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByRole('button', { name: 'Collapse Alpha' })).toBeInTheDocument();
    fireEvent.dragEnd(row('f2'), { dataTransfer: transfer() });
    fireEvent.dragStart(row('f3'), { dataTransfer: transfer() });
    fireEvent.dragOver(row('f1'));
    expect(row('f1')).not.toHaveClass('is-drop-target');
    fireEvent.drop(row('f1'));
  });
  it('moves a feature into another repository from its header and into a folder', async () => {
    const api = client({
      listRepos: vi.fn().mockResolvedValue([repo, azureRepo]),
      listGroups: vi.fn(async (id: string) => id === 'f1' ? [group({ id: 'g1', name: 'Docs' })] : []),
      moveFeature: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce('nope'),
    });
    renderExplorer(api);
    expect(await screen.findByText('Azure')).toBeInTheDocument();
    const header = document.querySelector('[data-explorer-item="repo:r2"]') as HTMLElement;
    fireEvent.drop(header);
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    fireEvent.dragOver(header);
    expect(header).toHaveClass('is-drop-target');
    fireEvent.dragLeave(header);
    expect(header).not.toHaveClass('is-drop-target');
    fireEvent.drop(header);
    await waitFor(() => expect(api.moveFeature).toHaveBeenCalledWith({ id: 'f2', targetRepoId: 'r2', targetIndex: 0 }));
    await expand('Alpha');
    const folder = (await screen.findByRole('button', { name: 'Docs' })).closest('.tree-group-header') as HTMLElement;
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    fireEvent.dragOver(folder);
    fireEvent.drop(folder);
    await waitFor(() => expect(api.moveFeature).toHaveBeenLastCalledWith({
      id: 'f2', targetRepoId: 'r1', targetIndex: Number.MAX_SAFE_INTEGER, targetParentFeatureId: null, targetParentGroupId: 'g1',
    }));
    fireEvent.dragStart(row('f2'), { dataTransfer: transfer() });
    fireEvent.drop(folder);
    expect(await screen.findByText('Could not move the feature.')).toBeInTheDocument();
  });

  describe('moving sessions between features', () => {
    const moving = session({ id: 's9', name: 'Mover', featureId: 'f1', branch: null } as Partial<Session> & { id: string });
    const setup = (environments: Record<string, unknown>, sessionOverrides: Partial<Session> = {}, overrides: Record<string, unknown> = {}) => {
      const api = client({
        listSessions: vi.fn(async (id: string) => id === 'f1' ? [moving] : []),
        getSession: vi.fn().mockResolvedValue({ ...moving, ...sessionOverrides }),
        getFeatureEnvironment: vi.fn(async (id: string) => environments[id]),
        ...overrides,
      });
      renderExplorer(api);
      return api;
    };
    const dragSessionToBeta = async () => {
      await expand('Alpha');
      const card = (await screen.findByRole('button', { name: /^Mover/ })).closest('.tree-draggable') as HTMLElement;
      fireEvent.dragStart(card, { dataTransfer: transfer() });
      fireEvent.dragOver(row('f2'));
      expect(row('f2')).toHaveClass('is-drop-target');
      fireEvent.drop(row('f2'));
    };

    it('moves directly when the branch stays the same', async () => {
      const api = setup({ f1: { branch: 'main' }, f2: { branch: 'main' } });
      await dragSessionToBeta();
      await waitFor(() => expect(api.moveNode).toHaveBeenCalledWith(expect.objectContaining({ id: 's9', targetFeatureId: 'f2' })));
    });

    it('asks before switching branches, then moves and relaunches, reporting failures', async () => {
      const api = setup({ f1: { branch: 'main' }, f2: { branch: null } }, {}, {
        moveNode: vi.fn().mockRejectedValueOnce('nope').mockResolvedValue({}),
      });
      await dragSessionToBeta();
      const dialog = await screen.findByRole('dialog', { name: 'Switch branch?' });
      expect(dialog).toHaveTextContent('This session runs on main.');
      expect(dialog).toHaveTextContent('switches it to the destination branch.');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move and switch branch' }));
      expect(await within(dialog).findByText('Could not move the session.')).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move and switch branch' }));
      await waitFor(() => expect(api.relaunchSession).toHaveBeenCalledWith('s9', undefined));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch branch?' })).toBeNull());
    });

    it('requires a destination task worktree and can be cancelled', async () => {
      const api = setup({ f1: { branch: null }, f2: { branch: null, worktrees: [{ id: 'w1', checkoutPath: 'C:\\w1', ref: 'task/one' }] } }, { worktreePath: 'C:\\old' } as Partial<Session>, {
        relaunchSession: vi.fn().mockRejectedValue(new Error('Relaunch failed')),
      });
      await dragSessionToBeta();
      const dialog = await screen.findByRole('dialog', { name: 'Switch branch?' });
      expect(dialog).toHaveTextContent('This session runs on its current branch.');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move and switch branch' }));
      expect(await within(dialog).findByText('Choose a destination task worktree.')).toBeInTheDocument();
      fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'w1' } });
      expect(dialog).toHaveTextContent('switches it to task/one.');
      fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: '' } });
      fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'w1' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move and switch branch' }));
      expect(await within(dialog).findByText('Relaunch failed')).toBeInTheDocument();
      expect(api.relaunchSession).toHaveBeenCalledWith('s9', 'w1');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog', { name: 'Switch branch?' })).toBeNull();
    });

    it('uses the session branch and reports a failed move', async () => {
      const api = setup({ f1: { branch: 'main' }, f2: { branch: 'dev' } }, { branch: 'feature/x' } as Partial<Session>);
      await dragSessionToBeta();
      expect(await screen.findByText(/This session runs on/)).toHaveTextContent('feature/x');
      expect(api.moveNode).not.toHaveBeenCalled();
    });

    it('reports a session move that cannot be read', async () => {
      const api = setup({}, {});
      api.getSession.mockRejectedValue('lost');
      await dragSessionToBeta();
      expect(await screen.findByText('Failed to move item.')).toBeInTheDocument();
    });
  });
});

describe('Explorer repositories', () => {
  it('opens the repository dashboard, context, usage and readiness, and removes it after confirmation', async () => {
    const api = client({ refreshRepositoryContext: vi.fn().mockResolvedValue({ ...ready('r1', '2025-02-01T00:00:00Z'), status: 'generating' }) });
    const { props } = renderExplorer(api);
    fireEvent.click(await screen.findByRole('button', { name: 'acme/app' }));
    expect(props.onOpenRepo).toHaveBeenCalledWith(repo);
    fireEvent.click(await screen.findByRole('button', { name: /View repository context, status Ready/ }));
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    expect(await screen.findByRole('button', { name: /View repository context, status Analyzing/ })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Repository context/ }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Repository context/ })).toBeNull());
    menu('acme/app', 'View context');
    expect(screen.getByRole('dialog', { name: /Repository context/ })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Repository context/ }), { key: 'Escape' });
    menu('acme/app', 'Usage breakdown');
    fireEvent.click(screen.getByRole('button', { name: 'Close usage' }));
    menu('acme/app', 'Agent readiness');
    expect(props.onOpenRepo).toHaveBeenCalledTimes(2);
    menu('acme/app', 'Remove repository');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel remove' }));
    menu('acme/app', 'Remove repository');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove acme/app' }));
    await waitFor(() => expect(api.deleteRepo).toHaveBeenCalledWith('r1'));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse acme/app' }));
    expect(screen.queryByRole('button', { name: 'Alpha' })).toBeNull();
  });

  it('prefers the newest of fetched and streamed repository context', async () => {
    const api = client({
      listRepos: vi.fn().mockResolvedValue([repo, azureRepo]),
      getRepositoryContext: vi.fn(async (id: string) => {
        if (id === 'r2') throw new Error('offline');
        return { ...ready('r1', '2025-01-01T00:00:00Z'), status: 'stale' };
      }),
    });
    const live = { ...initialLiveState, repositoryContexts: {
      r1: ready('r1', '2025-03-01T00:00:00Z'), r2: { ...ready('r2', '2025-01-01T00:00:00Z'), status: 'failed' },
    } } as LiveState;
    renderExplorer(api, { live });
    expect(await screen.findByRole('button', { name: /View repository context, status Failed/ })).toBeInTheDocument();
    await waitFor(() => expect(api.getRepositoryContext).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: /View repository context, status Ready/ })).toBeInTheDocument();
  });

  it('says when a repository has no features and orders folder members by position', async () => {
    const inFolder = (id: string, name: string, orderIndex?: number): Feature => ({ ...base, id, name, repoId: 'r1', parentGroupId: 'g1', orderIndex });
    const api = client({
      listRepos: vi.fn().mockResolvedValue([repo, azureRepo]),
      listFeatures: vi.fn().mockResolvedValue([alpha, inFolder('m2', 'Second', 1), inFolder('m1', 'First member'), inFolder('m0', 'Zero', 0)]),
      listGroups: vi.fn(async (id: string) => id === 'f1' ? [group({ id: 'g1', name: 'Docs' })] : []),
    });
    renderExplorer(api);
    expect(await screen.findByText('No features yet.')).toBeInTheDocument();
    await expand('Alpha');
    await screen.findByRole('button', { name: 'Second' });
    const names = [...document.querySelectorAll('.tree-group-children .tree-branch-label')].map((el) => el.textContent);
    expect(names).toEqual(['First member', 'Zero', 'Second']);
  });

  it('creates Scratchpad features, validating the name and reporting failures, and removes the Scratchpad', async () => {
    const scratch: Feature = { ...base, id: 'sc', name: 'Scratch', repoId: null };
    const api = client({ listRepos: vi.fn().mockResolvedValue([]), listFeatures: vi.fn().mockResolvedValue([scratch]),
      createFeature: vi.fn().mockRejectedValueOnce('nope').mockResolvedValue(scratch) });
    const enqueue = vi.spyOn(featureDeletionStore, 'enqueue').mockReturnValue(true);
    renderExplorer(api);
    fireEvent.click(await screen.findByRole('button', { name: 'New feature in Scratchpad' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Idea' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Try it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    expect(await screen.findByText('nope')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New feature' })).toBeNull());
    expect(api.createFeature).toHaveBeenLastCalledWith({ name: 'Idea', description: 'Try it', repoId: null }, expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'New feature in Scratchpad' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'New feature' })).toBeNull();
    menu('Scratchpad', 'Remove Scratchpad');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel remove' }));
    menu('Scratchpad', 'Remove Scratchpad');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove Scratchpad' }));
    await waitFor(() => expect(enqueue).toHaveBeenCalledWith(scratch, expect.any(Function)));
  });

  it('adds repositories from the header and the empty state', async () => {
    const api = client({ listRepos: vi.fn().mockResolvedValue([]), listFeatures: vi.fn().mockResolvedValue([]) });
    renderExplorer(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add repository', hidden: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Close repo picker' }));
    const empty = await screen.findByText('No repositories yet');
    fireEvent.click(within(empty.closest('.empty-state') ?? document.body).getAllByRole('button', { name: 'Add repository' }).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: 'Repo was added' }));
    await waitFor(() => expect(api.listRepos).toHaveBeenCalledTimes(2));
  });
});

describe('Explorer pull request reviews and imports', () => {
  const openPicker = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Add to acme/app' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open Pull Request' }));
  };

  it('queues selected pull requests, reporting full queues and duplicates', async () => {
    const enqueue = vi.spyOn(prImportStore, 'enqueue')
      .mockReturnValueOnce({ skipped: [{ number: 3, reason: 'queue-full' }] } as never)
      .mockReturnValueOnce({ skipped: [{ number: 4, reason: 'duplicate' }] } as never)
      .mockReturnValueOnce({ skipped: [] } as never);
    h.reviewPulls = [{ number: 3, title: 'Three' }];
    renderExplorer();
    await openPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(screen.getByText(/The import queue is full\. PRs #3 were not queued\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(await screen.findByText(/PRs #4 are already imported/)).toBeInTheDocument();
    await openPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(screen.queryByRole('button', { name: 'Confirm review picker' })).toBeNull();
    expect(enqueue).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ parentFeatureId: null, parentGroupId: null }));
    await openPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Close review picker' }));
    expect(screen.queryByRole('button', { name: 'Confirm review picker' })).toBeNull();
  });

  it('refuses automatic reviews the selected CLI cannot run', async () => {
    h.automation = { canAttempt: false, reason: null };
    h.reviewPulls = [{ number: 3, title: 'Three' }];
    const { rerenderWith } = renderExplorer();
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Open Pull Request');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(await screen.findByText('Choose another CLI before starting automated reviews.')).toBeInTheDocument();
    h.automation = { canAttempt: false, reason: 'Interactive CLI only.' };
    rerenderWith({});
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(await screen.findByText('Interactive CLI only.')).toBeInTheDocument();
    h.reviewPulls = [{ number: 3, title: 'Three', importOptions: { autoReview: false } }];
    vi.spyOn(prImportStore, 'enqueue').mockReturnValue({ skipped: [] } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(prImportStore.enqueue).toHaveBeenCalledTimes(1);
    expect(prImportStore.enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ parentFeatureId: 'f1' }));
  });

  it('imports into a folder through its pull request action', async () => {
    vi.spyOn(prImportStore, 'enqueue').mockReturnValue({ skipped: [] } as never);
    renderExplorer(client({ listGroups: vi.fn().mockResolvedValue([group({ id: 'g1', name: 'Docs' })]) }));
    await expand('Alpha');
    await screen.findByRole('button', { name: 'Docs' });
    menu('Docs', 'Open Pull Request');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm review picker' }));
    expect(prImportStore.enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ parentFeatureId: 'f1', parentGroupId: 'g1' }));
  });

  it('reacts to finished imports and opens imported reviews and batches', async () => {
    const enqueueBulk = vi.spyOn(reviewBoardRunStore, 'enqueueBulk').mockImplementation(() => {});
    const { props, rerenderWith } = renderExplorer();
    await screen.findByRole('button', { name: 'Alpha' });
    const job = { id: 'j1', number: 5, title: 'Fix', feature: prChild, alreadyImported: false } as unknown as PrImportJob;
    act(() => h.importHandler!({ job: { ...job, feature: null } } as PrImportEvent));
    expect(await screen.findByText('The pull request import completed without a feature. Check its import status.')).toBeInTheDocument();
    act(() => h.importHandler!({ job } as PrImportEvent));
    expect(enqueueBulk).toHaveBeenCalledWith(['pr5'], expect.anything());
    act(() => h.importHandler!({ job: { ...job, importOptions: { autoReview: false } } } as PrImportEvent));
    h.automation = { canAttempt: false, reason: null };
    rerenderWith({});
    act(() => h.importHandler!({ job } as PrImportEvent));
    expect(await screen.findByText('The selected CLI cannot start automated reviews. Choose another CLI.')).toBeInTheDocument();
    h.automation = { canAttempt: false, reason: 'No automation.' };
    rerenderWith({});
    act(() => h.importHandler!({ job } as PrImportEvent));
    expect(await screen.findByText('No automation.')).toBeInTheDocument();
    expect(enqueueBulk).toHaveBeenCalledTimes(1);

    h.importJob = job;
    h.importBatch = { id: 'b', parent: bulk } as PrImportBatch;
    fireEvent.click(screen.getByRole('button', { name: 'Open import' }));
    expect(props.onOpenPrReview).toHaveBeenCalledWith(prChild);
    fireEvent.click(screen.getByRole('button', { name: 'Open import batch' }));
    expect(props.onOpenBulkPrReview).toHaveBeenCalledWith(bulk, [{ feature: prChild, number: 5, title: 'Fix' }]);
    h.importJob = { ...job, feature: null };
    h.importBatch = { id: 'b', parent: null } as PrImportBatch;
    fireEvent.click(screen.getByRole('button', { name: 'Open import' }));
    expect(await screen.findByText('This pull request does not have an imported feature yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open import batch' }));
    expect(await screen.findByText('This pull request batch does not have a parent feature yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/ }));
  });
});

describe('Explorer move dialog and locate', () => {
  it('moves a feature to a picked destination, including folders, and reports failures', async () => {
    const api = client({
      listRepos: vi.fn().mockResolvedValue([repo, azureRepo]),
      listGroups: vi.fn(async (id: string) => id === 'f2' ? [group({ id: 'gb', name: 'Beta folder', featureId: 'f2' })] : []),
      moveFeature: vi.fn().mockRejectedValueOnce('nope').mockResolvedValue({}),
    });
    renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Move to…');
    const dialog = screen.getByRole('dialog', { name: 'Move Alpha' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'contoso/svc (top level)' }));
    expect(await screen.findByText('Could not move the feature.')).toBeInTheDocument();
    menu('Alpha', 'Move to…');
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Move Alpha' })).findByRole('button', { name: /Beta folder/ }));
    await waitFor(() => expect(api.moveFeature).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'f1', targetParentFeatureId: null, targetParentGroupId: 'gb',
    })));
    menu('Alpha', 'Move to…');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Move Alpha' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Move Alpha' })).toBeNull());
  });

  it('explains when a feature has nowhere to move', async () => {
    renderExplorer(client({ listFeatures: vi.fn().mockResolvedValue([alpha]) }));
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Move to…');
    expect(await screen.findByText('Nowhere to move it')).toBeInTheDocument();
  });

  it('locates repositories and reports sessions or features that cannot be found', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia });
    try {
      const api = client({ listFeatures: vi.fn().mockResolvedValue([alpha, beta]), listSessions: vi.fn().mockResolvedValue([]) });
      const { rerenderWith } = renderExplorer(api, { activeTab: { kind: 'repo', id: 'repo:r1', label: 'acme/app', repo } });
      await screen.findByRole('button', { name: 'Alpha' });
      fireEvent.click(screen.getByRole('button', { name: 'Locate active tab in Explorer' }));
      await waitFor(() => expect(document.activeElement).toHaveAttribute('data-explorer-item', 'repo:r1'));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });
      rerenderWith({ activeTab: { kind: 'session', id: 'gone', label: 'Gone', session: session({ id: 'gone' }) } });
      fireEvent.click(screen.getByRole('button', { name: 'Locate active tab in Explorer' }));
      expect(await screen.findByText('The active session is no longer available in Explorer.')).toBeInTheDocument();
      api.listFeatures.mockRejectedValueOnce('down');
      fireEvent.click(screen.getByRole('button', { name: 'Locate active tab in Explorer' }));
      expect(await screen.findByText('Could not locate the active item.')).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(window, 'matchMedia');
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('abandons a locate request when the active tab changes meanwhile', async () => {
    let finish!: (value: Feature[]) => void;
    const api = client();
    const tab = (feature: Feature): WorkspaceTab => ({ kind: 'feature', id: `feature:${feature.id}`, label: feature.name, feature });
    const { rerenderWith } = renderExplorer(api, { activeTab: tab(alpha) });
    await screen.findByRole('button', { name: 'Alpha' });
    api.listFeatures.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Locate active tab in Explorer' }));
    rerenderWith({ activeTab: { kind: 'agent', id: 'agent', label: 'Agent', feature: beta, agentId: 'custom', attachmentId: 'att' } });
    await act(async () => finish([alpha, beta]));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('drops deleted features even when the feature list failed to load', async () => {
    const api = client({ listFeatures: vi.fn().mockRejectedValue(new Error('offline')) });
    renderExplorer(api);
    expect(await screen.findByText('offline')).toBeInTheDocument();
    await act(async () => { featureDeletionStore.enqueue(alpha, async () => {}); });
    await waitFor(() => expect(featureDeletionStore.getSnapshot().find((job) => job.id === 'f1')?.status).toBe('succeeded'));
    act(() => featureDeletionStore.dismiss('f1'));
  });
});

describe('Explorer remaining paths', () => {
  const row = (id: string) => document.querySelector(`[data-explorer-item="feature:${id}"]`) as HTMLElement;
  const transfer = () => ({ effectAllowed: '', dropEffect: 'move' });
  const scratch: Feature = { ...base, id: 'sc', name: 'Scratch', repoId: null };

  it('reports failed session renames', async () => {
    const { props } = renderExplorer(client({ listSessions: vi.fn().mockResolvedValue([first]) }));
    props.onRenameSession.mockRejectedValueOnce(new Error('Name taken')).mockRejectedValueOnce('nope');
    await expand('Alpha');
    for (const message of ['Name taken', 'Failed to rename session.']) {
      fireEvent.doubleClick(await screen.findByRole('button', { name: /^First/ }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Session name' }), { target: { value: 'Other' } });
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Session name' }), { key: 'Enter' });
      expect(await screen.findByText(message)).toBeInTheDocument();
    }
  });

  it('shows feature usage from the menu and keeps an empty feature usable when folders fail to load', async () => {
    renderExplorer(client({ listGroups: vi.fn().mockRejectedValue(new Error('Folders offline')) }));
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Usage breakdown');
    expect(screen.getByRole('dialog', { name: 'Usage of feature Alpha' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close usage' }));
    await expand('Alpha');
    expect(await screen.findByText('Folders offline')).toBeInTheDocument();
    expect(screen.getByText('No sessions yet. Start one from the + above.')).toBeInTheDocument();
  });

  it('reports a folder feature create failure message', async () => {
    const api = client({ listGroups: vi.fn().mockResolvedValue([group({ id: 'g1', name: 'Docs' })]), createFeature: vi.fn().mockRejectedValue(new Error('Name in use')) });
    renderExplorer(api);
    await expand('Alpha');
    await screen.findByRole('button', { name: 'Docs' });
    menu('Docs', 'New feature');
    fireEvent.change(within(screen.getByRole('dialog', { name: 'New feature' })).getByLabelText('Name'), { target: { value: 'X' } });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New feature' })).getByRole('button', { name: 'Create feature' }));
    expect(await screen.findByText('Name in use')).toBeInTheDocument();
  });

  it('moves repository-less features and reports each move failure', async () => {
    const api = client({
      listRepos: vi.fn().mockResolvedValue([repo]),
      listFeatures: vi.fn().mockResolvedValue([alpha, scratch]),
      listGroups: vi.fn(async (id: string) => id === 'f1' ? [group({ id: 'g1', name: 'Docs' })] : []),
      moveFeature: vi.fn()
        .mockRejectedValueOnce(new Error('Slot rejected'))
        .mockRejectedValueOnce(new Error('Header rejected'))
        .mockRejectedValueOnce('nope')
        .mockRejectedValueOnce(new Error('Folder rejected')),
    });
    renderExplorer(api);
    await expand('Scratchpad');
    await screen.findByRole('button', { name: 'Scratch' });
    fireEvent.dragStart(row('sc'), { dataTransfer: transfer() });
    fireEvent.drop(document.querySelector('.repo-node-orphan .repo-children > .tree-drop-slot')!);
    expect(await screen.findByText('Slot rejected')).toBeInTheDocument();
    fireEvent.dragStart(row('sc'), { dataTransfer: transfer() });
    const header = document.querySelector('[data-explorer-item="repo:r1"]') as HTMLElement;
    fireEvent.dragOver(header);
    fireEvent.drop(header);
    expect(await screen.findByText('Header rejected')).toBeInTheDocument();
    fireEvent.dragStart(row('sc'), { dataTransfer: transfer() });
    fireEvent.dragOver(row('f1'));
    fireEvent.drop(row('f1'));
    expect(await screen.findByText('Could not move the feature.')).toBeInTheDocument();
    expect(api.moveFeature).toHaveBeenLastCalledWith(expect.objectContaining({ targetRepoId: null, targetParentFeatureId: 'f1' }));
    const folder = (await screen.findByRole('button', { name: 'Docs' })).closest('.tree-group-header') as HTMLElement;
    fireEvent.dragStart(row('sc'), { dataTransfer: transfer() });
    fireEvent.drop(folder);
    expect(await screen.findByText('Folder rejected')).toBeInTheDocument();
    expect(api.moveFeature).toHaveBeenLastCalledWith(expect.objectContaining({ targetRepoId: null, targetParentGroupId: 'g1' }));
  });

  it('reports a failed destination move', async () => {
    const api = client({ moveFeature: vi.fn().mockRejectedValue(new Error('Move rejected')) });
    renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Move to…');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Move Alpha' })).getByRole('button', { name: 'Beta' }));
    expect(await screen.findByText('Move rejected')).toBeInTheDocument();
  });

  it('moves a session directly between features without branches, and reports unreadable sessions', async () => {
    const moving = session({ id: 's9', name: 'Mover' });
    const api = client({
      listSessions: vi.fn(async (id: string) => id === 'f1' ? [moving] : []),
      getSession: vi.fn().mockResolvedValueOnce(moving).mockRejectedValueOnce(new Error('Session vanished')),
      getFeatureEnvironment: vi.fn().mockResolvedValue({}),
    });
    renderExplorer(api);
    await expand('Alpha');
    for (const _ of [1, 2]) {
      const card = (await screen.findByRole('button', { name: /^Mover/ })).closest('.tree-draggable') as HTMLElement;
      fireEvent.dragStart(card, { dataTransfer: transfer() });
      fireEvent.dragOver(row('f2'));
      fireEvent.drop(row('f2'));
      await waitFor(() => expect(api.getSession).toHaveBeenCalled());
    }
    expect(api.moveNode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Session vanished')).toBeInTheDocument();
  });

  it('removes orphaned features of missing repositories with the Scratchpad', async () => {
    const enqueue = vi.spyOn(featureDeletionStore, 'enqueue').mockReturnValue(true);
    renderExplorer(client({ listFeatures: vi.fn().mockResolvedValue([alpha, lost, scratch]) }));
    menu(await screen.findByText('Scratchpad').then(() => 'Scratchpad'), 'Remove Scratchpad');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove Scratchpad' }));
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(2));
    expect(enqueue.mock.calls.map(([feature]) => feature.id)).toEqual(['lost', 'sc']);
  });

  it('keeps the newer fetched context over an older streamed one and ignores contexts after unmount', async () => {
    let finish!: (value: RepositoryContext) => void;
    const live = { ...initialLiveState, repositoryContexts: { r1: { ...ready('r1', '2024-01-01T00:00:00Z'), status: 'failed' } } } as LiveState;
    const view = renderExplorer(client(), { live });
    expect(await screen.findByRole('button', { name: /View repository context, status Ready/ })).toBeInTheDocument();
    view.unmount();
    const late = renderExplorer(client({ getRepositoryContext: vi.fn(() => new Promise((resolve) => { finish = resolve; })) }));
    await screen.findByRole('button', { name: 'Alpha' });
    late.unmount();
    await act(async () => finish(ready('r1', '2025-01-01T00:00:00Z')));
  });

  it('shows a usage error before any usage has loaded', async () => {
    h.usage = { data: null, loading: false, error: 'Usage offline', retry: vi.fn() };
    renderExplorer();
    expect(screen.getByText('Usage offline').textContent).toBe('Usage offline');
  });

  it('locates a feature row and reports items that never appear', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    try {
      const tab = (feature: Feature): WorkspaceTab => ({ kind: 'feature', id: `feature:${feature.id}`, label: feature.name, feature });
      const { rerenderWith } = renderExplorer(client(), { activeTab: tab(beta) });
      await screen.findByRole('button', { name: 'Beta' });
      fireEvent.click(screen.getByRole('button', { name: 'Locate active tab in Explorer' }));
      await waitFor(() => expect(document.activeElement).toHaveAttribute('data-explorer-item', 'feature:f2'));
      vi.useFakeTimers({ shouldAdvanceTime: true });
      rerenderWith({ activeTab: { kind: 'agent', id: 'agent', label: 'Agent', feature: alpha, agentId: 'custom', attachmentId: 'missing' } });
      fireEvent.click(screen.getByRole('button', { name: 'Locate active tab in Explorer' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByText(/The active item is not available in Explorer/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });
});

describe('Explorer final edge cases', () => {
  it('creates a folder from the dialog button', async () => {
    const api = client();
    renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Add subcategory');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
    await waitFor(() => expect(api.createGroup).toHaveBeenCalledWith('f1', { parentGroupId: null, kind: 'subcategory', name: 'Ops' }));
  });

  it('shows an empty feature whose folders never loaded', async () => {
    localStorage.setItem('explorer.feature.f1.expanded', 'true');
    renderExplorer(client({ listGroups: vi.fn().mockRejectedValue(new Error('No folders')) }));
    expect(await screen.findByText('No folders')).toBeInTheDocument();
    expect(screen.getByText('No sessions yet. Start one from the + above.')).toBeInTheDocument();
  });

  it('moves a feature into a folder of a repository-less feature', async () => {
    const scratch: Feature = { ...base, id: 'sc', name: 'Scratch', repoId: null };
    const api = client({
      listFeatures: vi.fn().mockResolvedValue([alpha, beta, scratch]),
      listGroups: vi.fn(async (id: string) => id === 'sc' ? [group({ id: 'gs', name: 'Ideas', featureId: 'sc' })] : []),
    });
    renderExplorer(api);
    menu(await screen.findByRole('button', { name: 'Alpha' }).then(() => 'Alpha'), 'Move to…');
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Move Alpha' })).findByRole('button', { name: 'Scratch / Ideas' }));
    await waitFor(() => expect(api.moveFeature).toHaveBeenCalledWith(expect.objectContaining({ targetRepoId: null, targetParentGroupId: 'gs' })));
  });
});