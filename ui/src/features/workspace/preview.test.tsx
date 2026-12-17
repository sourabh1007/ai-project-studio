import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { PreviewFile, PreviewFileDiff, PullRequestPreview, Session } from '../../lib/types.js';
import { PreviewFileList, PreviewPane, SESSION_FILES_POLL_MS } from './preview-panel.js';
import { PullRequestPreviewView } from './preview-view.js';
import { CHANGES_POLL_MS } from './use-working-changes.js';

const file = (path: string, overrides: Partial<PreviewFile> = {}): PreviewFile => ({
  path, kind: 'modified', additions: 2, deletions: 1, binary: false, uncommitted: false, touchedBySession: true, test: false, ...overrides,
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
  path: 'src/app.ts', binary: false, tooLarge: false, document: null,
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

  it('refreshes as soon as the session edits a file and highlights what changed', async () => {
    const api = client({ getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('src/app.ts')] })) });
    const view = render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} liveSignal={0} />));
    await screen.findByText('app.ts');
    expect(screen.queryByText('Live')).toBeNull();
    expect(screen.getByText('app.ts').closest('li')).not.toHaveClass('is-fresh');
    api.getPullRequestPreview.mockResolvedValue(preview({ files: [file('src/app.ts'), file('src/new.ts', { kind: 'added' })] }));
    view.rerender(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} liveSignal={1} />));
    expect(await screen.findByRole('status')).toHaveTextContent('Live');
    expect(await screen.findByText('new.ts')).toBeInTheDocument();
    expect(api.getPullRequestPreview).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByText('new.ts').closest('li')).toHaveClass('is-fresh'));
    expect(screen.getByText('app.ts').closest('li')).not.toHaveClass('is-fresh');
    view.rerender(wrap(api, <PreviewPane sessionId="s1" active={false} onOpen={vi.fn()} liveSignal={1} />));
    await waitFor(() => expect(screen.queryByText('Live')).toBeNull());
  });

  it('lists the files the session made first and folds branch changes it did not make', async () => {
    const api = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('src/old.ts', { touchedBySession: false })] })),
      getSessionFileList: vi.fn().mockResolvedValue({ cwd: 'Q:/src', files: [
        { path: 'C:/s/files/deck.html', name: 'deck.html', insideFolder: false },
        { path: 'Q:/src/notes.txt', name: 'notes.txt', insideFolder: true },
      ] }),
    });
    const onOpenFile = vi.fn();
    render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} onOpenFile={onOpenFile} />));
    const section = await screen.findByRole('region', { name: 'Files from this session' });
    expect(within(section).getByText('preview')).toBeInTheDocument();
    expect(within(section).getByText('outside folder')).toBeInTheDocument();
    fireEvent.click(within(section).getByText('deck.html'));
    expect(onOpenFile).toHaveBeenCalledWith('C:/s/files/deck.html');
    const unrelated = screen.getByText('Branch changes not made by this session').closest('details')!;
    expect(unrelated).not.toHaveAttribute('open');
    expect(within(unrelated).getByText('1')).toBeInTheDocument();
  });

  it('shows a file the session just wrote within a few seconds, without an edit notice', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const getSessionFileList = vi.fn().mockResolvedValue({ cwd: 'C:/r', files: [{ path: 'C:/r/a.md', name: 'a.md', insideFolder: true }] });
    const api = client({ getSessionFileList });
    render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} onOpenFile={vi.fn()} />));
    expect(await screen.findByText('a.md')).toBeInTheDocument();
    getSessionFileList.mockResolvedValue({ cwd: 'C:/r', files: [
      { path: 'C:/r/a.md', name: 'a.md', insideFolder: true }, { path: 'C:/r/deck.html', name: 'deck.html', insideFolder: true }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_FILES_POLL_MS); });
    expect(await screen.findByText('deck.html')).toBeInTheDocument();
  });

  it('keeps session files visible while the PR preview loads or fails, and hides an empty or unreadable list', async () => {
    let fail!: (error: Error) => void;
    const api = client({
      getPullRequestPreview: vi.fn().mockReturnValue(new Promise((_resolve, reject) => { fail = reject; })),
      getSessionFileList: vi.fn().mockResolvedValue({ cwd: 'C:/notes', files: [{ path: 'C:/notes/deck.html', name: 'deck.html', insideFolder: true }] }),
    });
    const view = render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} onOpenFile={vi.fn()} />));
    expect(await screen.findByText('deck.html')).toBeInTheDocument();
    expect(screen.getByLabelText('Building the PR preview')).toBeInTheDocument();
    act(() => fail(new Error('not a git repository')));
    expect(await screen.findByText('not a git repository')).toBeInTheDocument();
    expect(screen.getByText('deck.html')).toBeInTheDocument();
    view.unmount();
    const empty = client({ getSessionFileList: vi.fn().mockRejectedValue(new Error('gone')) });
    render(wrap(empty, <PreviewPane sessionId="s1" active onOpen={vi.fn()} onOpenFile={vi.fn()} />));
    await screen.findByText('users/me/fix');
    await waitFor(() => expect(empty.getSessionFileList).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Files from this session' })).toBeNull();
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
    const list = screen.getByRole('tree', { name: 'Files in the pull request' });
    expect(within(list).getByText(', not committed yet')).toHaveClass('sr-only');
    expect(within(list).getByText('binary')).toBeInTheDocument();
    // Folders group files like a pull request's Files view, and collapse.
    const src = within(list).getByRole('treeitem', { name: 'src' });
    expect(src).toHaveAttribute('aria-expanded', 'true');
    expect(within(src).getByText('TS')).toBeInTheDocument();
    fireEvent.click(within(src).getByRole('button', { name: /src/ }));
    expect(src).toHaveAttribute('aria-expanded', 'false');
    expect(within(list).queryByText('app.ts')).toBeNull();
    fireEvent.click(within(src).getByRole('button', { name: /src/ }));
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
    await act(async () => { await vi.advanceTimersByTimeAsync(CHANGES_POLL_MS + 10); });
    expect(await screen.findByText('Showing the last diff: diff failed')).toBeInTheDocument();

    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [], binary: true }));
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="logo.png" onSelectPath={onSelectPath} />));
    expect(await screen.findByText('Binary file changed.')).toBeInTheDocument();
    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [], tooLarge: true }));
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="docs/new.md" onSelectPath={onSelectPath} />));
    expect(await screen.findByText(/too large to show here/)).toBeInTheDocument();
  });

  it('hides test files when Tests is off and opens side by side regardless of the edit review layout', async () => {
    localStorage.setItem('cw-changes-view-type', JSON.stringify('unified'));
    const files = [file('test/AppTests.cs', { test: true, additions: 9, deletions: 0 }), file('src/app.ts')];
    const api = client({ getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files, additions: 11, deletions: 1 })) });
    const pane = render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('AppTests.cs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Tests' }));
    expect(screen.getByRole('switch', { name: 'Tests, 1 hidden' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('AppTests.cs')).toBeNull();
    expect(screen.getByText(/1 file ·/)).toBeInTheDocument();
    expect(pane.container.querySelector('.preview-totals')).toHaveTextContent('+2 −1');
    pane.unmount();

    const onSelectPath = vi.fn();
    render(wrap(api, <PullRequestPreviewView session={{ id: 's1', featureId: 'f1' } as Session} path={null} onSelectPath={onSelectPath} />));
    await waitFor(() => expect(onSelectPath).toHaveBeenCalledWith('src/app.ts'));
    expect(await screen.findByRole('radio', { name: 'Side by side' })).toHaveAttribute('aria-checked', 'true');
  });

  it('shows a Word document as a text diff and labels it a document', async () => {
    const doc = file('docs/spec.docx', { binary: true, additions: null, deletions: null });
    const api = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [doc] })),
      getPreviewFileDiff: vi.fn().mockResolvedValue(fileDiff({ path: 'docs/spec.docx', hunks: [], binary: true, document: { format: 'docx', before: 'Old goal', after: 'New goal' } })),
    });
    const pane = render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('document')).toBeInTheDocument();
    pane.unmount();
    const view = render(wrap(api, <PullRequestPreviewView session={{ id: 's1', featureId: 'f1' } as Session} path="docs/spec.docx" onSelectPath={vi.fn()} />));
    await waitFor(() => expect(view.container.textContent).toContain('New goal'));
    expect(screen.queryByText('Binary file changed.')).toBeNull();
    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ path: 'docs/spec.docx', hunks: [], binary: true, document: { format: 'docx', before: 'Same', after: 'Same' } }));
    view.unmount();
    render(wrap(api, <PullRequestPreviewView session={{ id: 's1', featureId: 'f1' } as Session} path="docs/spec.docx" onSelectPath={vi.fn()} />));
    expect(await screen.findByText(/The document's text is unchanged/)).toBeInTheDocument();
  });
  it('renders Markdown, HTML and images as a preview, with adjustable text size', async () => {
    const md = file('docs/design.md', { kind: 'added' });
    const api = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [md, file('site/index.html'), file('img/logo.png', { binary: true }), file('docs/old.md', { kind: 'deleted' }), file('src/app.ts')] })),
      getPreviewFileContent: vi.fn(async (_s: string, path: string) => (path.endsWith('.md')
        ? (path.includes('old') ? { path, exists: false, tooLarge: false, content: '', encoding: 'utf8' } : { path, exists: true, tooLarge: false, content: '# Design\n\n**Bold** idea', encoding: 'utf8' })
        : path.endsWith('.html') ? { path, exists: true, tooLarge: false, content: '<h1>Site</h1><script>alert(1)</script>', encoding: 'utf8' }
          : { path, exists: true, tooLarge: true, content: '', encoding: 'base64' })),
    });
    const toggle = vi.fn();
    const session = { id: 's1', featureId: 'f1' } as Session;
    const view = render(wrap(api, <PullRequestPreviewView session={session} path="docs/design.md" onSelectPath={vi.fn()} fullscreen={{ active: false, toggle }} />));
    fireEvent.click(await screen.findByRole('radio', { name: 'Preview' }));
    expect(await screen.findByRole('heading', { name: 'Design' })).toBeInTheDocument();
    const doc = view.container.querySelector('.rendered-doc') as HTMLElement;
    expect(doc.style.fontSize).toBe('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Larger text' }));
    expect(doc.style.fontSize).toBe('110%');
    fireEvent.click(screen.getByRole('button', { name: 'Smaller text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Smaller text' }));
    expect(screen.getByRole('button', { name: 'Reset text size' })).toHaveTextContent('90%');
    fireEvent.click(screen.getByRole('button', { name: 'Reset text size' }));
    expect(doc.style.fontSize).toBe('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Open console and preview full screen' }));
    expect(toggle).toHaveBeenCalled();

    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="site/index.html" onSelectPath={vi.fn()} />));
    const frame = await screen.findByTitle('Preview of index.html') as HTMLIFrameElement;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Site</h1>');
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="img/logo.png" onSelectPath={vi.fn()} />));
    expect(await screen.findByText('This file is too large to preview here.')).toBeInTheDocument();
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="docs/old.md" onSelectPath={vi.fn()} />));
    expect(await screen.findByText(/This file was deleted/)).toBeInTheDocument();
    // A file that cannot be rendered falls back to the diff.
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="src/app.ts" onSelectPath={vi.fn()} />));
    expect(screen.queryByRole('radio', { name: 'Preview' })).toBeNull();
  });

  it('shows an image preview and reports a failed preview load', async () => {
    const api = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('img/logo.png', { binary: true })] })),
      getPreviewFileContent: vi.fn().mockResolvedValue({ path: 'img/logo.png', exists: true, tooLarge: false, content: 'AAA=', encoding: 'base64' }),
    });
    localStorage.setItem('cw-preview-file-mode', JSON.stringify('rendered'));
    render(wrap(api, <PullRequestPreviewView session={{ id: 's1' } as Session} path="img/logo.png" onSelectPath={vi.fn()} fullscreen={{ active: true, toggle: vi.fn() }} />));
    expect(await screen.findByRole('img', { name: 'Preview of logo.png' })).toHaveAttribute('src', 'data:image/png;base64,AAA=');
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toHaveAttribute('aria-pressed', 'true');
    const failing = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('README.md')] })),
      getPreviewFileContent: vi.fn().mockRejectedValue(new Error('read failed')),
    });
    render(wrap(failing, <PullRequestPreviewView session={{ id: 's2' } as Session} path="README.md" onSelectPath={vi.fn()} />));
    expect(await screen.findByText('read failed')).toBeInTheDocument();
  });
  it('says when only test files changed', async () => {
    localStorage.setItem('cw-include-tests', JSON.stringify(false));
    const api = client({ getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('test/AppTests.cs', { test: true })] })) });
    render(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('Only test files changed. Turn on Tests to see them.')).toBeInTheDocument();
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
    expect(await screen.findByText(/No differences from the last commit yet/)).toBeInTheDocument();
    expect(onSelectPath).toHaveBeenCalledWith(null);
    api.getPullRequestPreview.mockResolvedValue(preview({ files: [file('a.ts', { kind: 'deleted' })] }));
    view.rerender(wrap(api, <PullRequestPreviewView session={{ ...session, id: 's2' }} path="a.ts" onSelectPath={onSelectPath} />));
    expect(await screen.findByText('no diff')).toBeInTheDocument();
    api.getPreviewFileDiff.mockResolvedValue(fileDiff({ hunks: [] }));
    api.getPullRequestPreview.mockRejectedValue(new Error('flaky'));
    view.rerender(wrap(api, <PullRequestPreviewView session={{ ...session, id: 's2' }} path="a.ts" onSelectPath={onSelectPath} liveSignal={1} />));
    expect(await screen.findByText('Showing the last result: flaky')).toBeInTheDocument();
  });

  it('reviews uncommitted edits in place: accept per hunk, undo and commit', async () => {
    const actions = { hunks: true, stage: true, unstage: false, revert: true };
    const workingFile = { path: 'src/app.ts', kind: 'modified', staged: true, unstaged: true, additions: 1, deletions: 1, binary: false, touchedBySession: true, actions, note: null };
    const api = client({
      getWorkingChanges: vi.fn().mockResolvedValue({
        root: 'C:/repo', branch: 'users/me/fix', head: 'abc', upstream: null, ahead: null, behind: null, files: [workingFile],
        truncated: false, untrackedScanned: false, compare: null, undo: [{ id: 'u1', label: 'Revert README.md', at: '2026-11-30T10:00:00Z', paths: ['README.md'] }],
      }),
      getWorkingFileDiff: vi.fn().mockResolvedValue({
        path: 'src/app.ts', kind: 'modified', token: 'tok', staged: [], binary: false, tooLarge: false, document: null, actions, note: null,
        unstaged: [{ id: 'h1', header: '@@ -1 +1 @@', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
      }),
      applyWorkingHunk: vi.fn().mockResolvedValue({ diff: { path: 'src/app.ts', kind: 'modified', token: 't2', unstaged: [], staged: [], binary: false, tooLarge: false, document: null, actions, note: null }, undo: null }),
      commitWorkingChanges: vi.fn().mockResolvedValue({ commit: 'abcdef0123', files: 1 }),
    });
    render(wrap(api, <PullRequestPreviewView session={{ id: 's1' } as Session} path="src/app.ts" onSelectPath={vi.fn()} />));
    expect(await screen.findByRole('radio', { name: 'PR diff' })).toHaveAttribute('aria-checked', 'true');
    expect(await screen.findByText(/Revert README.md/)).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Pull request files' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Review edits' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept change at @@ -1 +1 @@' }));
    await waitFor(() => expect(api.applyWorkingHunk).toHaveBeenCalledWith('s1', { path: 'src/app.ts', hunkId: 'h1', token: 'tok', action: 'stage' }));
    // The commit box is hidden by default to leave room for the diff.
    expect(screen.queryByRole('textbox', { name: 'Commit message' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show commit box' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), { target: { value: 'Reviewed fix' } });
    fireEvent.click(screen.getByRole('button', { name: /Commit 1 accepted file/ }));
    await waitFor(() => expect(api.commitWorkingChanges).toHaveBeenCalledWith('s1', 'Reviewed fix'));
    fireEvent.click(screen.getByRole('radio', { name: 'PR diff' }));
    expect(await screen.findByText('Not committed yet')).toBeInTheDocument();
  });

  it('shows a file with no line changes', async () => {
    const api = client({ getPreviewFileDiff: vi.fn().mockResolvedValue(fileDiff({ hunks: [] })) });
    render(wrap(api, <PullRequestPreviewView session={{ id: 's1' } as Session} path="src/app.ts" onSelectPath={vi.fn()} />));
    expect(await screen.findByText(/No line changes/)).toBeInTheDocument();
  });
});

describe('PR preview edge cases', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('marks the selected file in the file tree', () => {
    render(wrap(client(), <PreviewFileList files={[file('src/a.ts'), file('src/b.ts')]} selectedPath="src/b.ts" onSelect={vi.fn()} />));
    const selected = screen.getByText('b.ts').closest('li')!;
    expect(selected).toHaveClass('is-selected');
    expect(selected).toHaveAttribute('aria-selected', 'true');
    expect(within(selected).getByRole('button')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('a.ts').closest('li')).not.toHaveClass('is-selected');
  });

  it('reads session files only while visible and keeps an unchanged list', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const getSessionFileList = vi.fn().mockResolvedValue({ cwd: 'C:/r', files: [{ path: 'C:/r/Makefile', name: 'Makefile', insideFolder: true }] });
    const api = client({ getSessionFileList });
    const view = render(wrap(api, <PreviewPane sessionId="s1" active={false} onOpen={vi.fn()} onOpenFile={vi.fn()} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_FILES_POLL_MS); });
    expect(getSessionFileList).not.toHaveBeenCalled();
    view.rerender(wrap(api, <PreviewPane sessionId="s1" active onOpen={vi.fn()} onOpenFile={vi.fn()} />));
    const row = await screen.findByText('Makefile');
    await act(async () => { await vi.advanceTimersByTimeAsync(SESSION_FILES_POLL_MS); });
    expect(getSessionFileList.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Makefile')).toBe(row);
    expect(row.closest('button')!.querySelector('svg')).not.toBeNull();
  });

  it('shows a deleted file as a removal and falls back to the PR diff for committed files', async () => {
    localStorage.setItem('cw-preview-file-mode', JSON.stringify('review'));
    const api = client({
      getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('src/gone.ts', { kind: 'deleted' })] })),
      getPreviewFileDiff: vi.fn().mockResolvedValue(fileDiff({ path: 'src/gone.ts', hunks: [{ id: 'h1', header: '@@ -1 +0,0 @@', oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ['-removed line'] }] })),
      getWorkingChanges: vi.fn().mockResolvedValue({
        root: 'C:/repo', branch: 'b', head: 'abc', upstream: null, ahead: null, behind: null, truncated: false, untrackedScanned: false, compare: null, undo: [],
        files: [{ path: 'other.ts', kind: 'modified', staged: false, unstaged: true, additions: 1, deletions: 0, binary: false, touchedBySession: true, actions: { hunks: true, stage: true, unstage: false, revert: true }, note: null }],
      }),
    });
    const view = render(wrap(api, <PullRequestPreviewView session={{ id: 's1' } as Session} path="src/gone.ts" onSelectPath={vi.fn()} />));
    await waitFor(() => expect(view.container.textContent).toContain('removed line'));
    expect(screen.queryByRole('radio', { name: 'Review edits' })).toBeNull();
    expect(screen.getByText('Deleted:')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Show commit box' })).toBeInTheDocument();
  });

  it('keeps the last rendered preview when a refresh fails', async () => {
    localStorage.setItem('cw-preview-file-mode', JSON.stringify('rendered'));
    const getPreviewFileContent = vi.fn().mockResolvedValue({ path: 'README.md', exists: true, tooLarge: false, content: '# Readme', encoding: 'utf8' });
    const api = client({ getPullRequestPreview: vi.fn().mockResolvedValue(preview({ files: [file('README.md')] })), getPreviewFileContent });
    const session = { id: 's1' } as Session;
    const view = render(wrap(api, <PullRequestPreviewView session={session} path="README.md" onSelectPath={vi.fn()} />));
    expect(await screen.findByRole('heading', { name: 'Readme' })).toBeInTheDocument();
    getPreviewFileContent.mockRejectedValue(new Error('locked'));
    view.rerender(wrap(api, <PullRequestPreviewView session={session} path="README.md" onSelectPath={vi.fn()} liveSignal={1} />));
    expect(await screen.findByText('Showing the last preview: locked')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Readme' })).toBeInTheDocument();
  });
});