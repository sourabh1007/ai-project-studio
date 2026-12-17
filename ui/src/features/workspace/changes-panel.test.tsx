import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { WorkingChangeFile, WorkingChanges } from '../../lib/types.js';
import { ChangesPane } from './changes-panel.js';

const file = (path: string, overrides: Partial<WorkingChangeFile> = {}): WorkingChangeFile => ({
  path, kind: 'modified', staged: false, unstaged: true, additions: 3, deletions: 1, binary: false, touchedBySession: true,
  actions: { hunks: true, stage: true, unstage: false, revert: true }, note: null, ...overrides,
});

function changes(overrides: Partial<WorkingChanges> = {}): WorkingChanges {
  return {
    root: 'C:/repo', branch: 'users/me/fix', head: 'abc', upstream: 'origin/users/me/fix', ahead: 0, behind: 2,
    files: [
      file('src/app.ts'),
      file('docs/readme.md', { staged: true, unstaged: false, touchedBySession: true, actions: { hunks: true, stage: false, unstage: true, revert: false } }),
      file('other.txt', { touchedBySession: false, kind: 'untracked', additions: null, deletions: null }),
    ],
    truncated: false, untrackedScanned: false,
    compare: { provider: 'azure-devops', url: 'https://dev.azure.com/o/p/_git/r/branchCompare' },
    undo: [], ...overrides,
  };
}

function client(overrides: Record<string, ReturnType<typeof vi.fn>> = {}) {
  return {
    getWorkingChanges: vi.fn().mockResolvedValue(changes()),
    applyWorkingFile: vi.fn().mockResolvedValue({ diff: {}, undo: null }),
    applyWorkingFiles: vi.fn().mockResolvedValue({ undo: null }),
    undoWorkingChange: vi.fn().mockResolvedValue({ restored: ['src/app.ts'] }),
    commitWorkingChanges: vi.fn().mockResolvedValue({ commit: 'abcdef0123', files: 1 }),
    ...overrides,
  } as Record<string, ReturnType<typeof vi.fn>>;
}

function renderPane(api: Record<string, ReturnType<typeof vi.fn>>, onOpen = vi.fn()) {
  return { onOpen, ...render(<ApiProvider value={api as unknown as ApiClient}><ChangesPane sessionId="s1" active onOpen={onOpen} /></ApiProvider>) };
}

describe('ChangesPane', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('lists the session\'s files first, then all changes, with branch and compare link', async () => {
    const api = client();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { onOpen } = renderPane(api);
    expect(await screen.findByText('app.ts')).toBeInTheDocument();
    expect(screen.queryByText('other.txt')).toBeNull();
    expect(screen.getByText('users/me/fix')).toBeInTheDocument();
    expect(screen.getByText('↑0 ↓2')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Changes (1)' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Accepted (1)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /All in checkout/ }));
    expect(screen.getByText('other.txt')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter changed files' }), { target: { value: 'zzz' } });
    expect(screen.getByText('No files match the filter.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter changed files' }), { target: { value: '' } });
    fireEvent.click(screen.getByText('app.ts'));
    expect(onOpen).toHaveBeenCalledWith('src/app.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Open the review tab' }));
    expect(onOpen).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: 'Open branch compare in Azure DevOps' }));
    expect(open).toHaveBeenCalledWith('https://dev.azure.com/o/p/_git/r/branchCompare', '_blank', 'noopener,noreferrer');
  });

  it('explains empty states and rescans untracked files on request', async () => {
    const api = client({ getWorkingChanges: vi.fn().mockResolvedValue(changes({ files: [file('x.ts', { touchedBySession: false })], compare: null, upstream: null, branch: null })) });
    renderPane(api);
    expect(await screen.findByText(/has not changed any files yet/)).toBeInTheDocument();
    expect(screen.getByText('detached HEAD')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /every new file/ }));
    await waitFor(() => expect(api.getWorkingChanges).toHaveBeenLastCalledWith('s1', { scanUntracked: true }));
    api.getWorkingChanges.mockResolvedValue(changes({ files: [], truncated: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh changes' }));
    expect(await screen.findByText('No uncommitted changes in this checkout.')).toBeInTheDocument();
    expect(screen.getByText('Showing the first 0 files.')).toBeInTheDocument();
  });

  it('accepts, unstages and reverts files from the list and reports failures', async () => {
    const api = client();
    renderPane(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept src/app.ts' }));
    await waitFor(() => expect(api.applyWorkingFile).toHaveBeenCalledWith('s1', { path: 'src/app.ts', action: 'stage' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unstage docs/readme.md' }));
    await waitFor(() => expect(api.applyWorkingFile).toHaveBeenCalledWith('s1', { path: 'docs/readme.md', action: 'unstage' }));
    api.applyWorkingFile.mockRejectedValueOnce(new Error('index.lock busy'));
    fireEvent.click(screen.getByRole('button', { name: 'Revert src/app.ts' }));
    expect(await screen.findByText('index.lock busy')).toBeInTheDocument();
  });

  it('offers only Unstage for the accepted part of a partly accepted file', async () => {
    const partly = file('src/app.ts', { staged: true, unstaged: true, actions: { hunks: true, stage: true, unstage: true, revert: true } });
    renderPane(client({ getWorkingChanges: vi.fn().mockResolvedValue(changes({ files: [partly] })) }));
    const accepted = await screen.findByRole('region', { name: 'Accepted (1)' });
    const pending = screen.getByRole('region', { name: 'Changes (1)' });
    expect(within(accepted).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([null, 'Unstage src/app.ts']);
    expect(within(pending).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([null, 'Accept src/app.ts', 'Revert src/app.ts']);
    expect(within(pending).getByText(/Modified:/)).toHaveClass('sr-only');
  });

  it('accepts all pending files and reverts them only after confirmation', async () => {
    const api = client();
    renderPane(api);
    fireEvent.click(await screen.findByRole('button', { name: /Accept file/ }));
    await waitFor(() => expect(api.applyWorkingFiles).toHaveBeenCalledWith('s1', { paths: ['src/app.ts'], action: 'stage' }));
    fireEvent.click(screen.getByRole('button', { name: /Revert…/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/files this session changed/)).toBeInTheDocument();
    expect(api.applyWorkingFiles).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(api.applyWorkingFiles).toHaveBeenCalledWith('s1', { paths: ['src/app.ts'], action: 'revert' }));
    fireEvent.click(screen.getByRole('radio', { name: /All in checkout/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter changed files' }), { target: { value: 'txt' } });
    api.applyWorkingFiles.mockRejectedValueOnce(new Error('nope'));
    fireEvent.click(screen.getByRole('button', { name: /Revert…/ }));
    expect(screen.getByText(/every listed file that match the filter/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: /Accept file/ }));
    await waitFor(() => expect(api.applyWorkingFiles).toHaveBeenLastCalledWith('s1', { paths: ['other.txt'], action: 'stage' }));
  });

  it('offers undo for the latest revert', async () => {
    const api = client({ getWorkingChanges: vi.fn().mockResolvedValue(changes({ undo: [{ id: 'u1', label: 'Revert src/app.ts', at: 't', paths: ['src/app.ts'] }] })) });
    renderPane(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo: Revert src/app.ts' }));
    await waitFor(() => expect(api.undoWorkingChange).toHaveBeenCalledWith('s1', 'u1'));
    api.undoWorkingChange.mockRejectedValueOnce(new Error('changed after it was reverted'));
    fireEvent.click(screen.getByRole('button', { name: 'Undo: Revert src/app.ts' }));
    expect(await screen.findByText('changed after it was reverted')).toBeInTheDocument();
  });

  it('commits accepted changes with a message and shows the result', async () => {
    const api = client();
    renderPane(api);
    const commit = await screen.findByRole('button', { name: /Commit 1 accepted file/ });
    expect(commit).toBeDisabled();
    const message = screen.getByRole('textbox', { name: 'Commit message' });
    fireEvent.change(message, { target: { value: 'Fix the parser' } });
    fireEvent.keyDown(message, { key: 'Enter', ctrlKey: true });
    expect(await screen.findByText('Committed 1 file as abcdef0.')).toBeInTheDocument();
    expect(api.commitWorkingChanges).toHaveBeenCalledWith('s1', 'Fix the parser');
    expect(message).toHaveValue('');
    api.commitWorkingChanges.mockRejectedValueOnce(new Error('hook failed'));
    fireEvent.change(message, { target: { value: 'again' } });
    fireEvent.keyDown(message, { key: 'Enter' });
    fireEvent.click(commit);
    expect(await screen.findByText('hook failed')).toBeInTheDocument();
    api.commitWorkingChanges.mockResolvedValueOnce({ commit: 'ff00ff00', files: 2 });
    fireEvent.click(commit);
    expect(await screen.findByText('Committed 2 files as ff00ff0.')).toBeInTheDocument();
  });

  it('shows load failures with retry and keeps the last list on later failures', async () => {
    const api = client({ getWorkingChanges: vi.fn().mockRejectedValueOnce(new Error('not a git repository')).mockResolvedValue(changes()) });
    renderPane(api);
    expect(await screen.findByText('not a git repository')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText('app.ts')).toBeInTheDocument();
    api.getWorkingChanges.mockRejectedValueOnce(new Error('git timed out'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh changes' }));
    expect(await screen.findByText('Showing the last result: git timed out')).toBeInTheDocument();
    expect(screen.getByText('app.ts')).toBeInTheDocument();
  });

  it('polls while active, pauses while hidden and stops when inactive', async () => {
    vi.useFakeTimers();
    const api = client();
    const view = renderPane(api);
    await act(async () => { await Promise.resolve(); });
    expect(api.getWorkingChanges).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(5000); await Promise.resolve(); });
    expect(api.getWorkingChanges).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { vi.advanceTimersByTime(5000); await Promise.resolve(); });
    expect(api.getWorkingChanges).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    expect(api.getWorkingChanges).toHaveBeenCalledTimes(3);
    view.rerender(<ApiProvider value={api as unknown as ApiClient}><ChangesPane sessionId="s1" active={false} onOpen={vi.fn()} /></ApiProvider>);
    await act(async () => { vi.advanceTimersByTime(60_000); await Promise.resolve(); });
    expect(api.getWorkingChanges).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});

describe('ChangesPane details', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { desktop?: unknown }).desktop;
  });

  it('opens the GitHub compare in the desktop browser and shows unknown sync counts', async () => {
    const openExternal = vi.fn();
    (window as unknown as { desktop: unknown }).desktop = { openExternal };
    const api = client({ getWorkingChanges: vi.fn().mockResolvedValue(changes({
      ahead: null, behind: null, compare: { provider: 'github', url: 'https://github.com/o/r/compare/b' },
      files: [file('src/app.ts', { note: 'Line endings changed' })],
    })) });
    renderPane(api);
    expect(await screen.findByText('↑0 ↓0')).toBeInTheDocument();
    expect(screen.getByText('app.ts').closest('button')).toHaveAttribute('title', 'Modified: src/app.ts\nLine endings changed');
    fireEvent.click(screen.getByRole('button', { name: 'Open branch compare in GitHub' }));
    expect(openExternal).toHaveBeenCalledWith('https://github.com/o/r/compare/b');
  });

  it('shows the live indicator while the session edits and switches back to its own files', async () => {
    const api = client();
    const view = render(<ApiProvider value={api as unknown as ApiClient}><ChangesPane sessionId="s1" active onOpen={vi.fn()} /></ApiProvider>);
    await screen.findByText('app.ts');
    view.rerender(<ApiProvider value={api as unknown as ApiClient}><ChangesPane sessionId="s1" active onOpen={vi.fn()} liveSignal={1} /></ApiProvider>);
    expect(await screen.findByRole('status')).toHaveTextContent('Live');
    fireEvent.click(screen.getByRole('radio', { name: /All in checkout/ }));
    fireEvent.click(screen.getByRole('radio', { name: /This session/ }));
    expect(screen.queryByText('other.txt')).toBeNull();
  });

  it('confirms reverting several pending files', async () => {
    const api = client({ getWorkingChanges: vi.fn().mockResolvedValue(changes({ files: [file('a.ts'), file('b.ts')] })) });
    renderPane(api);
    fireEvent.click(await screen.findByRole('button', { name: /Revert…/ }));
    expect(screen.getByRole('dialog', { name: 'Revert 2 files?' })).toBeInTheDocument();
  });
});