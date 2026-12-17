import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type {
  ReadinessCheck,
  RepoDefinitionEntry,
  RepoInsights,
  RepoInsightsStreamEvent,
  Repository,
  RepositoryContext,
} from '../../lib/types.js';
import { RepoDashboard } from './repo-dashboard.js';

vi.mock('../../components/usage-breakdown.js', () => ({
  UsageBreakdownModal: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>Close usage breakdown</button>
  ),
}));

let nextRepoId = 0;

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: `details-repo-${++nextRepoId}`,
    provider: 'github',
    remoteUrl: 'https://github.com/acme/app',
    name: 'acme/app',
    localPath: 'C:\\repo',
    defaultBranch: 'main',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function context(overrides: Partial<RepositoryContext>): RepositoryContext {
  return {
    repositoryId: 'r',
    status: 'ready',
    content: null,
    sourceRevision: null,
    timestamps: { createdAt: '', updatedAt: '', generationStartedAt: null, generatedAt: null },
    steps: [],
    failure: null,
    ...overrides,
  };
}

function setup(apiOverrides: Partial<Record<keyof ApiClient, unknown>> = {}, repo = makeRepo()) {
  const scans: Array<{
    emit: (event: RepoInsightsStreamEvent) => void;
    resolve: () => void;
    reject: (error: unknown) => void;
  }> = [];
  const api = {
    analyzeRepoInsights: vi.fn<ApiClient['analyzeRepoInsights']>(
      (_id, emit) => new Promise<void>((resolve, reject) => {
        scans.push({ emit, resolve, reject });
      }),
    ),
    getRepositoryContext: vi.fn(() => new Promise(() => {})),
    ...apiOverrides,
  } as unknown as ApiClient;
  const view = render(
    <ApiProvider value={api}>
      <RepoDashboard repo={repo} />
    </ApiProvider>,
  );
  return { api, scans, repo, view };
}

function entry(name: string, description = ''): RepoDefinitionEntry {
  return { name, path: `${name}.md`, author: 'acme', description };
}

function check(key: string, status: 'pass' | 'fail', detail: string | null = null): ReadinessCheck {
  return { key, label: `Check ${key}`, requirement: `Requirement ${key}`, status, detail };
}

function insights(repoId: string, overrides: Partial<RepoInsights> = {}): RepoInsights {
  return {
    repositoryId: repoId,
    branch: 'main',
    agents: [entry('Planner agent', 'Plans work')],
    skills: [entry('Lint skill', 'Runs lint'), entry('Test skill')],
    docs: [entry('Runbook')],
    readiness: [check('a', 'pass')],
    agentReady: true,
    generatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('repository dashboard sections', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('streams readiness, analysis states and section failures', () => {
    const { scans } = setup({}, makeRepo({ defaultBranch: null }));
    act(() => {
      scans[0].emit({ type: 'section-analyzing', section: 'agents', healing: false });
      scans[0].emit({
        type: 'section', section: 'readiness',
        entries: [entry('Ignored for readiness')],
        readiness: [check('a', 'pass'), check('b', 'fail'), check('c', 'pass', 'Found AGENTS.md')],
        analysis: null, analysisError: 'quota exceeded',
      });
      scans[0].emit({ type: 'section-failed', section: 'docs', error: 'docs exploded' });
      scans[0].emit({ type: 'section', section: 'skills', analysis: null });
    });
    expect(screen.getByText('Analyzing with a warm metasession…')).toBeInTheDocument();
    expect(screen.getByText('Not ready')).toBeInTheDocument();
    expect(screen.getByText('2/3')).toBeInTheDocument();
    expect(screen.getByText('Satisfied')).toBeInTheDocument();
    expect(screen.getByText('Missing')).toBeInTheDocument();
    expect(screen.getByText('Found AGENTS.md')).toBeInTheDocument();
    expect(screen.getByText('Analysis unavailable (quota exceeded). Showing scanned results.')).toBeInTheDocument();
    expect(screen.getByText('Section analysis failed: docs exploded')).toBeInTheDocument();
    expect(screen.queryByText('Ignored for readiness')).not.toBeInTheDocument();
    expect(screen.getByText('Branch')).toBeInTheDocument();
    expect(screen.getByText('No repo-native skills found on this branch.')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('reports a ready repository once every readiness check passes', () => {
    const { scans } = setup();
    act(() => {
      scans[0].emit({ type: 'branch', branch: 'release' });
      scans[0].emit({ type: 'section', section: 'readiness', readiness: [check('a', 'pass')], analysis: 'All good' });
    });
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('Branch release')).toBeInTheDocument();
    expect(screen.getByText('All good')).toBeInTheDocument();
  });

  it('searches definitions and explains filtered or missing sections', async () => {
    const { scans, repo } = setup();
    await act(async () => {
      scans[0].emit({ type: 'done', insights: insights(repo.id) });
      scans[0].resolve();
    });
    expect(screen.getByText('Runs lint')).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Search skills, agents and docs' });
    fireEvent.change(search, { target: { value: 'LINT' } });
    expect(screen.getByText('Lint skill')).toBeInTheDocument();
    expect(screen.queryByText('Test skill')).not.toBeInTheDocument();
    expect(screen.getByText('1 / 2 shown')).toBeInTheDocument();
    expect(screen.getByText('No custom agents match your search.')).toBeInTheDocument();
    expect(screen.getByText('No docs match your search.')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'nothing-matches' } });
    expect(screen.getByText('No skills match your search.')).toBeInTheDocument();
  });

  it('shows default empty messages for sections without definitions while searching', async () => {
    const { scans, repo } = setup();
    await act(async () => {
      scans[0].emit({ type: 'done', insights: insights(repo.id, { agents: [], docs: [] }) });
      scans[0].resolve();
    });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lint' } });
    expect(screen.getByText('No custom agent definitions found on this branch.')).toBeInTheDocument();
    expect(screen.getByText('No documentation or troubleshooting guides found on this branch.')).toBeInTheDocument();
  });

  it('previews a definition file read-only and reports preview failures', async () => {
    const getRepoDefinition = vi.fn()
      .mockResolvedValueOnce({ path: 'Lint skill.md', branch: 'main', content: '# Lint skill body' })
      .mockRejectedValueOnce(new Error('file gone'));
    const { scans, repo } = setup({ getRepoDefinition });
    await act(async () => {
      scans[0].emit({ type: 'done', insights: insights(repo.id) });
      scans[0].resolve();
    });
    fireEvent.click(screen.getByText('Lint skill'));
    const dialog = await screen.findByRole('dialog', { name: 'Lint skill' });
    expect(getRepoDefinition).toHaveBeenCalledWith(repo.id, 'Lint skill.md');
    expect(await within(dialog).findByText('# Lint skill body')).toBeInTheDocument();
    expect(within(dialog).getByText('Branch main')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByText('Runbook'));
    expect(await screen.findByText('file gone')).toBeInTheDocument();
  });

  it('opens and closes the repository usage breakdown', async () => {
    const { scans, repo } = setup();
    await act(async () => {
      scans[0].emit({ type: 'done', insights: insights(repo.id) });
      scans[0].resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: /View usage breakdown/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Close usage breakdown' }));
    expect(screen.queryByRole('button', { name: 'Close usage breakdown' })).not.toBeInTheDocument();
  });

  it('shows an empty state and string failures when a scan yields nothing', async () => {
    const first = setup({}, makeRepo({ provider: 'azure-devops' }));
    expect(screen.getByText(/Azure DevOps/)).toBeInTheDocument();
    await act(async () => first.scans[0].resolve());
    expect(screen.getByText('No insights are available for this repository yet.')).toBeInTheDocument();
    first.view.unmount();

    const second = setup();
    await act(async () => second.scans[0].reject('scan offline'));
    expect(screen.getByText('scan offline')).toBeInTheDocument();
  });

  it('does not reuse another repository snapshot when rescanning', async () => {
    const { scans, repo } = setup();
    await act(async () => {
      scans[0].emit({ type: 'restored', insights: insights('someone-else', { branch: 'foreign' }) });
      scans[0].resolve();
    });
    expect(screen.getByText('Lint skill')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rescan' }));
    expect(screen.getByRole('button', { name: 'Rescanning…' })).toBeDisabled();
    act(() => scans[1].emit({ type: 'section', section: 'docs', entries: [entry('Own doc')], analysis: null }));
    expect(screen.getByText('Own doc')).toBeInTheDocument();
    expect(screen.queryByText('Lint skill')).not.toBeInTheDocument();
    expect(screen.getByText(`Branch main`)).toBeInTheDocument();
    expect(repo.defaultBranch).toBe('main');
  });
});

describe('repository context banner', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders nothing for a ready context', async () => {
    setup({ getRepositoryContext: vi.fn().mockResolvedValue(context({ status: 'ready' })) });
    await act(async () => {});
    expect(screen.queryByText(/Repository analysis failed|Analyzing repository context/)).not.toBeInTheDocument();
  });

  it('polls while the repository context is being analyzed', async () => {
    vi.useFakeTimers();
    const getRepositoryContext = vi.fn()
      .mockResolvedValueOnce(context({ status: 'generating' }))
      .mockResolvedValueOnce(context({ status: 'ready' }));
    setup({ getRepositoryContext });
    await act(async () => {});
    expect(screen.getByText('Analyzing repository context…')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(3000); });
    await act(async () => {});
    expect(getRepositoryContext).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Analyzing repository context…')).not.toBeInTheDocument();
  });

  it('offers a rescan for non-auth failures and reports rescan errors', async () => {
    const getRepositoryContext = vi.fn().mockResolvedValue(context({ status: 'failed' }));
    const refreshRepositoryContext = vi.fn()
      .mockRejectedValueOnce('refresh offline')
      .mockRejectedValueOnce(new Error('still offline'))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
    let finishRefresh!: (value: unknown) => void;
    setup({ getRepositoryContext, refreshRepositoryContext });
    await act(async () => {});
    const alert = screen.getByText('Repository analysis failed').closest<HTMLElement>('.repo-context-alert')!;
    expect(within(alert).getByText('The repository context could not be generated.')).toBeInTheDocument();
    expect(within(alert).queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    const rescan = within(alert).getByRole('button', { name: /^Rescan$/ });
    await act(async () => { fireEvent.click(rescan); });
    expect(within(alert).getByText('refresh offline')).toBeInTheDocument();
    await act(async () => { fireEvent.click(rescan); });
    expect(within(alert).getByText('still offline')).toBeInTheDocument();
    fireEvent.click(rescan);
    expect(within(alert).getByRole('button', { name: /Rescanning/ })).toBeDisabled();
    await act(async () => { finishRefresh(context({ status: 'pending' })); });
    expect(refreshRepositoryContext).toHaveBeenCalledTimes(3);
    expect(getRepositoryContext).toHaveBeenCalledTimes(2);
  });

  it('explains auth failures on non-Azure providers without a sign-in action', async () => {
    setup({
      getRepositoryContext: vi.fn().mockResolvedValue(context({
        status: 'failed', failure: { message: 'HTTP 401 Unauthorized' } as RepositoryContext['failure'],
      })),
    });
    await act(async () => {});
    expect(screen.getByText(/Sign in to\s+your provider, then rescan/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('signs in to Azure DevOps and handles incomplete or failing sign-ins', async () => {
    let finishSignIn!: (value: unknown) => void;
    const azureSignIn = vi.fn()
      .mockResolvedValueOnce({ authenticated: false, account: null, message: 'Browser closed' })
      .mockResolvedValueOnce({ authenticated: false, account: null })
      .mockRejectedValueOnce(new Error('sign-in crashed'))
      .mockRejectedValueOnce('sign-in string failure')
      .mockImplementationOnce(() => new Promise((resolve) => { finishSignIn = resolve; }));
    const refreshRepositoryContext = vi.fn().mockResolvedValue(context({ status: 'pending' }));
    const getRepositoryContext = vi.fn().mockResolvedValue(context({
      status: 'failed', failure: { message: 'Token has expired' } as RepositoryContext['failure'],
    }));
    const repo = makeRepo({ provider: 'azure-devops', remoteUrl: 'https://dev.azure.com/o/p/_git/r' });
    setup({ getRepositoryContext, azureSignIn, refreshRepositoryContext }, repo);
    await act(async () => {});
    expect(screen.getByText(/Sign in to\s+Azure DevOps, then rescan/)).toBeInTheDocument();
    const signIn = () => screen.getByRole('button', { name: /Sign in|Signing in/ });

    await act(async () => { fireEvent.click(signIn()); });
    expect(screen.getByText('Browser closed')).toBeInTheDocument();
    await act(async () => { fireEvent.click(signIn()); });
    expect(screen.getByText('Sign-in did not complete.')).toBeInTheDocument();
    await act(async () => { fireEvent.click(signIn()); });
    expect(screen.getByText('sign-in crashed')).toBeInTheDocument();
    await act(async () => { fireEvent.click(signIn()); });
    expect(screen.getByText('sign-in string failure')).toBeInTheDocument();
    expect(refreshRepositoryContext).not.toHaveBeenCalled();

    fireEvent.click(signIn());
    expect(screen.getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    await act(async () => { finishSignIn({ authenticated: true, account: 'me' }); });
    expect(azureSignIn).toHaveBeenLastCalledWith(repo.remoteUrl);
    expect(refreshRepositoryContext).toHaveBeenCalledWith(repo.id);
    expect(getRepositoryContext).toHaveBeenCalledTimes(2);
  });
});
