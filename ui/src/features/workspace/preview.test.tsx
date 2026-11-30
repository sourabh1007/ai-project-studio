import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { PreviewFile, PreviewFileDiff, PullRequestPreview, Session } from '../../lib/types.js';
import { PreviewPane } from './preview-panel.js';
import { PullRequestPreviewView } from './preview-view.js';
import { CHANGES_POLL_MS } from './use-working-changes.js';

const file = (path: string, overrides: Partial<PreviewFile> = {}): PreviewFile => ({
  path, kind: 'modified', additions: 2, deletions: 1, binary: false, uncommitted: false, touchedBySession: true, ...overrides,
});

const preview = (overrides: Partial<PullRequestPreview> = {}): PullRequestPreview => ({
  root: 'C:/repo', branch: 'users/me/fix', base: 'origin/main', mergeBase: 'abc',
  commits: [{ sha: '0123456789abcdef', subject: 'Add parser', author: 'Dev', at: '2026-11-27T10:00:00Z' }],
  commitCount: 3,
  files: [file('src/app.ts', { uncommitted: true }), file('docs/new.md', { kind: 'added', deletions: 0 }), file('logo.png', { binary: true, additions: null, deletions: null })],
  truncated: false, additions: 4, deletions: 1,
  compare: { provider: 'github', url: 'https://github.com/o/r/compare/main...users/me/fix' },
  ...overrides,
});

const fileDiff = (overrides: Partial<PreviewFileDiff> = {}): PreviewFileDiff => ({
  path: 'src/app.ts', binary: false, tooLarge: false,
  hunks: [{ id: 'h1', header: '@@ -1 +1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old line', '+new line'] }],
  ...overrides,
});

function client(overrides: Record<string, ReturnType<typeof vi.fn>> = {}) {
  return {
    getPullRequestPreview: vi.fn().mockResolvedValue(preview()),
    getPreviewFileDiff: vi.fn().mockResolvedValue(fileDiff()),
    ...overrides,
  } as Record<string, ReturnType<typeof vi.fn>>;
}

const wrap = (api: Record<string, ReturnType<typeof vi.fn>>, node: JSX.Element) => <ApiProvider value={api as unknown as ApiClient}>{node}</ApiProvider>;

describe('PR preview', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('summarises the branch, commits and files and opens the preview tab', async () => {
    const api = client();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const onOpen = vi.fn();
    render(wrap(api, <PreviewPane sessionId="s1" active onOpen={onOpen} />));
    expect(await screen.findByText('users/me/fix')).toBeInTheDocument();
    expect(screen.getByText('origin/main')).toBeInTheDocument();
    expect(screen.getByText(/3 commits · 3 files ·/)).toBeInTheDocument();
    expect(screen.getByText('Includes 1 file with edits not committed yet.')).toBeInTheDocument();
    expect(screen.getByText('Add parser')).toBeInTheDocument();
    expect(screen.getByText('0123456')).toBeInTheDocument();
    expect(screen.getByText('and 2 older commits')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Files in the pull request' });
    expect(within(list).getByText(', not committed yet')).toHaveClass('sr-only');
    expect(within(list).getByText('binary')).toBeInTheDocument();
    fireEvent.click(within(list).getByText('app.ts'));
    expect(onOpen).toHaveBeenCalledWith('src/app.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Open the PR preview tab' }));
    expect(onOpen).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: 'Open branch compare in GitHub' }));
    expect(open).toHaveBeenCalledWith('https://github.com/o/r/compare/main...users/me/fix', '_blank', 'noopener,noreferrer');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh PR preview' }));
    await waitFor(() => expect(api.getPullRequestPreview).toHaveBeenCalledTimes(2));
  });

  it('explains a missing target branch, empty and truncated previews, and load failures', async () => {
    const api = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({
        base: null, branch: null, commits: [], commitCount: 0, files: [], truncated: true, compare: { provider: 'azure-devops', url: 'u' },
      })),
    });
    const view = render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('detached HEAD')).toBeInTheDocument();
    expect(screen.getByText(/No target branch \(main or master\)/)).toBeInTheDocument();
    expect(screen.getByText(/No differences from the last commit yet/)).toBeInTheDocument();
    expect(screen.getByText('Showing the first 0 files.')).toBeInTheDocument();
    expect(screen.queryByText(/Commits/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Open branch compare in Azure DevOps' })).toBeInTheDocument();
    api.getPullRequestPreview.mockRejectedValue(new Error('git is busy'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh PR preview' }));
    expect(await screen.findByText('Showing the last result: git is busy')).toBeInTheDocument();
    view.unmount();
    render(wrap(api, <PreviewPane sessionId="s2" active onOpen={vi.fn()} />));
    expect(await screen.findByText('git is busy')).toBeInTheDocument();
    api.getPullRequestPreview.mockResolvedValue(preview({ files: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No differences from origin\/main yet/)).toBeInTheDocument();
  });

  it('shows each file\'s diff against the target and reloads it as the session keeps editing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = client();
    const onSelectPath = vi.fn();
    const session = { id: 's1', featureId: 'f1' } as Session;
    const view = render(wrap(api, <PullRequestPreviewView session={session} path={null} onSelectPath={onSelectPath} />));
    await waitFor(() => expect(view.container.textContent).toContain('new line'));
    expect(onSelectPath).toHaveBeenCalledWith('src/app.ts');
    expect(screen.getByText('Not committed yet')).toBeInTheDocument();
    expect(api.getPreviewFileDiff).toHaveBeenCalledWith('s1', 'src/app.ts');
    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [{ ...fileDiff().hunks[0], lines: ['-old line', '+newer line'] }] }));
    await act(async () => { await vi.advanceTimersByTimeAsync(CHANGES_POLL_MS + 10); });
    await waitFor(() => expect(view.container.textContent).toContain('newer line'));
    fireEvent.click(screen.getByRole('radio', { name: 'Inline' }));
    expect(screen.getByRole('radio', { name: 'Inline' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: 'Side by side' }));

    api.getPreviewFileDiff.mockRejectedValue(new Error('diff failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh PR preview' }));
    expect(await screen.findByText('Showing the last diff: diff failed')).toBeInTheDocument();

    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [], binary: true }));
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="logo.png" onSelectPath={onSelectPath} />));
    expect(await screen.findByText('Binary file changed.')).toBeInTheDocument();
    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [], tooLarge: true }));
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="docs/new.md" onSelectPath={onSelectPath} />));
    expect(await screen.findByText(/too large to show here/)).toBeInTheDocument();
  });

  it('handles an empty preview, a first-load failure and a diff that cannot load', async () => {
    const session = { id: 's1', featureId: 'f1' } as Session;
    const api = client({
      getPullRequestPreview: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(preview({ files: [], base: null })),
      getPreviewFileDiff: vi.fn().mockRejectedValue(new Error('no diff')),
    });
    const onSelectPath = vi.fn();
    const view = render(wrap(api, <PullRequestPreviewView session={session} path="gone.ts" onSelectPath={onSelectPath} />));
    expect(await screen.findByText('offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No differences from the last commit yet.')).toBeInTheDocument();
    expect(screen.getByText(/Nothing to preview yet/)).toBeInTheDocument();
    expect(onSelectPath).toHaveBeenCalledWith(null);
    api.getPullRequestPreview.mockResolvedValue(preview({ files: [file('a.ts', { kind: 'deleted' })] }));
    view.rerender(wrap(api, <PullRequestPreviewView session={{ ...session, id: 's2' }} path="a.ts" onSelectPath={onSelectPath} />));
    expect(await screen.findByText('no diff')).toBeInTheDocument();
    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [] }));
    api.getPullRequestPreview.mockRejectedValue(new Error('flaky'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh PR preview' }));
    expect(await screen.findByText('Showing the last result: flaky')).toBeInTheDocument();
  });

  it('shows a file with no line changes', async () => {
    const api = client({ getPreviewFileDiff: vi.fn().mockResolvedValue(fileDiff({ hunks: [] })) });
    render(wrap(api, <PullRequestPreviewView session={{ id: 's1' } as Session} path="src/app.ts" onSelectPath={vi.fn()} />));
    expect(await screen.findByText(/No line changes/)).toBeInTheDocument();
  });
});
