import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import type { Session, WorkingChanges, WorkingFileDiff } from '../../lib/types.js';
import { ChangesView } from './changes-view.js';

const session = { id: 's1', featureId: 'f1', name: 'Fix parser' } as Session;
const actions = { hunks: true, stage: true, unstage: true, revert: true };

const list = (overrides: Partial<WorkingChanges> = {}): WorkingChanges => ({
  root: 'C:/repo', branch: 'main', head: 'abc', upstream: null, ahead: null, behind: null,
  files: [
    { path: 'src/app.ts', kind: 'modified', staged: true, unstaged: true, additions: 1, deletions: 1, binary: false, touchedBySession: true, actions, note: null },
    { path: 'spec.docx', kind: 'modified', staged: false, unstaged: true, additions: null, deletions: null, binary: true, touchedBySession: false, actions: { ...actions, hunks: false }, note: null },
  ],
  truncated: false, untrackedScanned: false, compare: null, undo: [], ...overrides,
});

const diff = (overrides: Partial<WorkingFileDiff> = {}): WorkingFileDiff => ({
  path: 'src/app.ts', kind: 'modified', token: 'tok',
  unstaged: [{ id: 'h1', header: '@@ -1,2 +1,2 @@', oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: ['-const a = 1;', '+const a = 2;', ' done();'] }],
  staged: [{ id: 'h2', header: '@@ -9 +9 @@', oldStart: 9, oldLines: 1, newStart: 9, newLines: 1, lines: ['-x', '+y'] }],
  binary: false, tooLarge: false, document: null, actions, note: null, ...overrides,
});

function client(overrides: Record<string, ReturnType<typeof vi.fn>> = {}) {
  return {
    getWorkingChanges: vi.fn().mockImplementation(async () => list()),
    getWorkingFileDiff: vi.fn().mockResolvedValue(diff()),
    applyWorkingHunk: vi.fn().mockResolvedValue({ diff: diff({ unstaged: [] }), undo: null }),
    applyWorkingFile: vi.fn().mockResolvedValue({ diff: diff(), undo: null }),
    commitWorkingChanges: vi.fn(),
    ...overrides,
  } as Record<string, ReturnType<typeof vi.fn>>;
}

function renderView(api: Record<string, ReturnType<typeof vi.fn>>, path: string | null = 'src/app.ts', onSelectPath = vi.fn()) {
  return { onSelectPath, ...render(<ApiProvider value={api as unknown as ApiClient}><ChangesView session={session} path={path} onSelectPath={onSelectPath} /></ApiProvider>) };
}

describe('ChangesView', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('shows pending and accepted hunks with per-hunk actions', async () => {
    const api = client();
    renderView(api);
    expect(await screen.findByRole('region', { name: 'Changes hunks (1)' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Accepted hunks (1)' })).toBeInTheDocument();
    expect(screen.getByText('@@ -1,2 +1,2 @@')).toBeInTheDocument();
    api.getWorkingFileDiff.mockResolvedValue(diff({ unstaged: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept change at @@ -1,2 +1,2 @@' }));
    await waitFor(() => expect(api.applyWorkingHunk).toHaveBeenCalledWith('s1', { path: 'src/app.ts', hunkId: 'h1', token: 'tok', action: 'stage' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Changes hunks (1)' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Unstage change at @@ -9 +9 @@' }));
    await waitFor(() => expect(api.applyWorkingHunk).toHaveBeenLastCalledWith('s1', { path: 'src/app.ts', hunkId: 'h2', token: 'tok', action: 'unstage' }));
  });

  it('blocks other actions while one runs and ignores a diff fetched before it finished', async () => {
    let finish: (value: unknown) => void = () => undefined;
    let answerStale: (value: WorkingFileDiff) => void = () => undefined;
    const api = client({ applyWorkingHunk: vi.fn().mockImplementation(() => new Promise((resolve) => { finish = resolve; })) });
    const view = renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept change at @@ -1,2 +1,2 @@' }));
    expect(screen.getByRole('button', { name: 'Unstage change at @@ -9 +9 @@' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Revert file/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Unstage change at @@ -9 +9 @@' }));
    expect(api.applyWorkingHunk).toHaveBeenCalledTimes(1);
    api.getWorkingFileDiff.mockImplementation(() => new Promise((resolve) => { answerStale = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh changes' }));
    await waitFor(() => expect(api.getWorkingFileDiff).toHaveBeenCalledTimes(2));
    finish({ diff: diff({ unstaged: [] }), undo: null });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Changes hunks (1)' })).toBeNull());
    answerStale(diff());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('region', { name: 'Changes hunks (1)' })).toBeNull();
    view.unmount();
  });

  it('refreshes after a conflict instead of applying a stale change', async () => {
    const api = client({ applyWorkingHunk: vi.fn().mockRejectedValue(new ApiError(409, 'src/app.ts changed since you opened it.')) });
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Revert change at @@ -1,2 +1,2 @@' }));
    expect(await screen.findByText('src/app.ts changed since you opened it. The diff was refreshed.')).toBeInTheDocument();
    await waitFor(() => expect(api.getWorkingFileDiff.mock.calls.length).toBeGreaterThanOrEqual(2));
    api.applyWorkingFile.mockRejectedValueOnce(new Error('permission denied'));
    fireEvent.click(screen.getByRole('button', { name: /Revert file/ }));
    expect(await screen.findByText('permission denied')).toBeInTheDocument();
  });

  it('runs whole-file actions and switches the diff layout', async () => {
    const api = client();
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: /Accept file/ }));
    await waitFor(() => expect(api.applyWorkingFile).toHaveBeenCalledWith('s1', { path: 'src/app.ts', token: 'tok', action: 'stage' }));
    fireEvent.click(screen.getByRole('button', { name: /Unstage file/ }));
    await waitFor(() => expect(api.applyWorkingFile).toHaveBeenLastCalledWith('s1', { path: 'src/app.ts', token: 'tok', action: 'unstage' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Inline' }));
    expect(screen.getByRole('radio', { name: 'Inline' })).toHaveAttribute('aria-checked', 'true');
    expect(localStorage.getItem('cw-changes-view-type')).toContain('unified');
    fireEvent.click(screen.getByRole('radio', { name: 'Side by side' }));
  });

  it('shows extracted document text, binary, oversized and empty states', async () => {
    const api = client({ getWorkingFileDiff: vi.fn().mockResolvedValue(diff({
      path: 'spec.docx', binary: true, unstaged: [], staged: [], actions: { ...actions, hunks: false },
      document: { format: 'docx', before: 'Intro\nOld clause\n', after: 'Intro\nNew clause\n' }, note: 'Document: showing extracted text.',
    })) });
    const view = renderView(api, 'spec.docx');
    expect(await screen.findByRole('region', { name: 'Document text hunks (1)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /change at/ })).toBeNull();
    expect(screen.getByText('Document: showing extracted text.')).toBeInTheDocument();

    api.getWorkingFileDiff.mockResolvedValue(diff({ path: 'spec.docx', binary: true, unstaged: [], staged: [], document: { format: 'docx', before: 'same', after: 'same' } }));
    view.unmount();
    renderView(api, 'spec.docx');
    expect(await screen.findByText(/text is unchanged/)).toBeInTheDocument();

    api.getWorkingFileDiff.mockResolvedValue(diff({ binary: true, unstaged: [], staged: [] }));
    view.unmount();
    const binary = renderView(api, 'spec.docx');
    expect(await screen.findByText('Binary file changed. Accept or revert the whole file.')).toBeInTheDocument();
    binary.unmount();

    api.getWorkingFileDiff.mockResolvedValue(diff({ tooLarge: true, unstaged: [], staged: [], actions: { ...actions, hunks: false } }));
    const large = renderView(api);
    expect(await screen.findByText(/too large to review here/)).toBeInTheDocument();
    large.unmount();

    api.getWorkingFileDiff.mockResolvedValue(diff({ unstaged: [], staged: [], note: null }));
    renderView(api);
    expect(await screen.findByText(/No line changes/)).toBeInTheDocument();
  });

  it('selects the first file when the requested one is gone and reports load failures', async () => {
    const api = client({ getWorkingFileDiff: vi.fn().mockRejectedValue(new Error('diff failed')) });
    const { onSelectPath } = renderView(api, 'missing.ts');
    await waitFor(() => expect(onSelectPath).toHaveBeenCalledWith('src/app.ts'));
    expect(await screen.findByText('diff failed')).toBeInTheDocument();
  });

  it('keeps the last diff when a refresh fails and handles an empty checkout', async () => {
    const api = client();
    renderView(api);
    await screen.findByRole('region', { name: 'Changes hunks (1)' });
    api.getWorkingFileDiff.mockRejectedValueOnce(new Error('git busy'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh changes' }));
    expect(await screen.findByText('Showing the last diff: git busy')).toBeInTheDocument();

    const empty = client({ getWorkingChanges: vi.fn().mockResolvedValue(list({ files: [] })) });
    renderView(empty, null);
    expect(await screen.findByText('Nothing to review. Changes the session makes appear here.')).toBeInTheDocument();
  });

  it('retries when the change list cannot load and runs list actions', async () => {
    const api = client({ getWorkingChanges: vi.fn().mockRejectedValueOnce(new Error('no checkout')).mockResolvedValue(list()) });
    renderView(api);
    expect(await screen.findByText('no checkout')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept spec.docx' }));
    await waitFor(() => expect(api.applyWorkingFile).toHaveBeenCalledWith('s1', { path: 'spec.docx', action: 'stage' }));
    api.applyWorkingFile.mockRejectedValueOnce(new Error('locked'));
    fireEvent.click(screen.getByRole('button', { name: 'Revert spec.docx' }));
    expect(await screen.findByText('locked')).toBeInTheDocument();
    fireEvent.click(screen.getByText('spec.docx'));
  });
});

describe('ChangesView file kinds', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['added', 'Added', '+const created = true;'],
    ['untracked', 'New file', '+const created = true;'],
    ['deleted', 'Deleted', '-const removed = true;'],
  ] as const)('shows a whole %s file as one-sided hunks', async (kind, label, line) => {
    const hunk = { id: 'h1', header: '@@ -0,0 +1 @@', oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: [line] };
    const api = client({ getWorkingFileDiff: vi.fn().mockResolvedValue(diff({ kind, unstaged: [hunk], staged: [] })) });
    const view = renderView(api);
    expect(await screen.findByRole('region', { name: 'Changes hunks (1)' })).toBeInTheDocument();
    expect(screen.getByText(`${label}:`, { exact: false })).toBeInTheDocument();
    expect(view.container.textContent).toContain(line.slice(1));
  });
});