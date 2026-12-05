import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ViewType } from 'react-diff-view';
import { useApi } from '../../app/api-context.js';
import { Button } from '../../components/ui.js';
import { CommitIcon, ExpandIcon, RefreshIcon, RestoreIcon, SplitViewIcon, UnifiedViewIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { usePersistentState } from '../../hooks/use-persistent-state.js';
import { useIncludeTests } from './tests-toggle.js';
import { CHANGE_KIND, documentHunks, splitPath } from '../../lib/working-changes.js';
import type { PreviewFile, PreviewFileContent, PreviewFileDiff, Session } from '../../lib/types.js';
import { PREVIEW_SCALE, previewDataUrl, previewKind, sameContent, scaledHtml, stepPreviewScale, type PreviewKind } from '../../lib/file-preview.js';
import { renderMarkdownComment } from '../../lib/markdown.js';
import { FileDiffPanel, HunkGroup } from './changes-view.js';
import { CommitBox, UndoBar } from './changes-panel.js';
import { errorText, usePullRequestPreview, useWorkingChanges } from './use-working-changes.js';
import './changes.css';

/** One file as the pull request would show it: target branch → working tree, read-only. */
function PreviewDiffPanel({ sessionId, file, revision }: { sessionId: string; file: PreviewFile; revision: number }) {
  const api = useApi();
  // Its own key so the PR preview opens side by side even if the edit review is set to inline.
  const [viewType, setViewType] = usePersistentState<ViewType>('cw-preview-view-type', 'split');
  const [state, setState] = useState<{ diff: PreviewFileDiff | null; error: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getPreviewFileDiff(sessionId, file.path).then(
      (diff) => { if (!cancelled) setState({ diff, error: null }); },
      (cause) => { if (!cancelled) setState((previous) => ({ diff: previous?.diff ?? null, error: errorText(cause) })); },
    );
    return () => { cancelled = true; };
  }, [api, sessionId, file.path, revision]);

  const doc = state?.diff?.document ?? null;
  const documentView = useMemo(() => (doc ? documentHunks(doc.before, doc.after) : null), [doc]);
  if (!state) return <div className="changes-diff-empty"><Spinner size={16} label="Loading diff" /></div>;
  if (!state.diff) return <div className="changes-diff-empty"><p role="alert" className="changes-error">{state.error}</p></div>;
  const { diff } = state;
  const { name, dir } = splitPath(file.path);
  const diffType = file.kind === 'added' ? 'add' : file.kind === 'deleted' ? 'delete' : 'modify';
  return (
    <div className="changes-diff-panel">
      <div className="changes-diff-toolbar">
        <span className="changes-kind" aria-hidden="true" data-kind={file.kind}>{CHANGE_KIND[file.kind].letter}</span>
        <span className="sr-only">{CHANGE_KIND[file.kind].label}: </span>
        <span className="changes-diff-title"><strong>{name}</strong>{dir && <span className="changes-dir">{dir}</span>}</span>
        <span className="changes-diff-file-actions">
          {file.uncommitted && <span className="preview-badge">Not committed yet</span>}
          <span className="changes-view-toggle" role="radiogroup" aria-label="Diff layout">
            <button type="button" role="radio" aria-checked={viewType === 'split'} title="Side by side" aria-label="Side by side" onClick={() => setViewType('split')}><SplitViewIcon size={14} /></button>
            <button type="button" role="radio" aria-checked={viewType === 'unified'} title="Inline" aria-label="Inline" onClick={() => setViewType('unified')}><UnifiedViewIcon size={14} /></button>
          </span>
        </span>
      </div>
      {state.error && <p role="alert" className="changes-error">Showing the last diff: {state.error}</p>}
      <div className="changes-diff-scroll">
        {diff.tooLarge && <p className="changes-empty">This diff is too large to show here. Review it in your editor.</p>}
        {diff.binary && !documentView && <p className="changes-empty">Binary file changed.</p>}
        {documentView && (documentView.length > 0
          ? <HunkGroup title="Document text" path={file.path} hunks={documentView} viewType={viewType} diffType={diffType}
            busyHunk={null} actions={[]} onAction={() => undefined} />
          : <p className="changes-empty">The document's text is unchanged (only formatting or embedded content changed).</p>)}
        <HunkGroup title="Changes" path={file.path} hunks={diff.hunks} viewType={viewType} diffType={diffType}
          busyHunk={null} actions={[]} onAction={() => undefined} />
        {!diff.tooLarge && !diff.binary && diff.hunks.length === 0 && (
          <p className="changes-empty">No line changes (for example, only the file mode changed).</p>
        )}
      </div>
    </div>
  );
}

/**
 * The file rendered as it will look: Markdown as formatted text, HTML in a
 * sandboxed frame (no scripts), SVG and images inline. The text size can be
 * made smaller or larger and is remembered.
 */
export function RenderedPreview({ sessionId, path, kind, revision, load, actions, allowScripts = false }: {
  sessionId: string; path: string; kind: PreviewKind; revision: number;
  /** Reads the file; defaults to the pull request preview's copy. */
  load?: (sessionId: string, path: string) => Promise<PreviewFileContent>;
  actions?: ReactNode;
  /** Lets HTML run its scripts (slides, charts) in an isolated, origin-less frame. */
  allowScripts?: boolean;
}) {
  const api = useApi();
  const [scale, setScale] = usePersistentState<number>('cw-preview-text-scale', PREVIEW_SCALE.default);
  const [state, setState] = useState<{ content: PreviewFileContent | null; error: string | null } | null>(null);
  const read = load ?? api.getPreviewFileContent;

  useEffect(() => {
    let cancelled = false;
    read(sessionId, path).then(
      // An unchanged file keeps its state object, so a live refresh never reloads the frame.
      (content) => { if (!cancelled) setState((previous) => (previous?.content && !previous.error && sameContent(previous.content, content)
        ? previous : { content, error: null })); },
      (cause) => { if (!cancelled) setState((previous) => ({ content: previous?.content ?? null, error: errorText(cause) })); },
    );
    return () => { cancelled = true; };
  }, [read, sessionId, path, revision]);

  const markdown = useMemo(() => (kind === 'markdown' && state?.content?.exists ? renderMarkdownComment(state.content.content) : ''),
    [kind, state?.content]);
  if (!state) return <div className="changes-diff-empty"><Spinner size={16} label="Loading preview" /></div>;
  const { content } = state;
  return (
    <div className="changes-diff-panel rendered-preview">
      <div className="changes-diff-toolbar">
        <span className="changes-diff-title"><strong>{splitPath(path).name}</strong><span className="changes-dir">Preview</span></span>
        <span className="rendered-preview-zoom" role="group" aria-label="Text size">
          <button type="button" aria-label="Smaller text" title="Smaller text" disabled={scale <= PREVIEW_SCALE.min}
            onClick={() => setScale(stepPreviewScale(scale, -1))}>A−</button>
          <button type="button" aria-label="Reset text size" title="Reset text size" onClick={() => setScale(PREVIEW_SCALE.default)}>{scale}%</button>
          <button type="button" aria-label="Larger text" title="Larger text" disabled={scale >= PREVIEW_SCALE.max}
            onClick={() => setScale(stepPreviewScale(scale, 1))}>A+</button>
        </span>
        {actions}
      </div>
      {state.error && <p role="alert" className="changes-error">{content ? `Showing the last preview: ${state.error}` : state.error}</p>}
      <div className="changes-diff-scroll rendered-preview-scroll">
        {content && !content.exists && <p className="changes-empty">This file was deleted, so there is nothing to preview.</p>}
        {content?.tooLarge && <p className="changes-empty">This file is too large to preview here.</p>}
        {content?.exists && !content.tooLarge && (
          kind === 'markdown'
            ? <div className="rendered-doc" style={{ fontSize: `${scale}%` }} dangerouslySetInnerHTML={{ __html: markdown }} />
            : kind === 'html'
              ? <iframe className="rendered-frame" title={`Preview of ${splitPath(path).name}`} sandbox={allowScripts ? 'allow-scripts' : ''} srcDoc={scaledHtml(content.content, scale)} />
              : <img className="rendered-image" alt={`Preview of ${splitPath(path).name}`} src={previewDataUrl(path, content.content)}
                style={{ width: `${scale}%` }} />
        )}
      </div>
    </div>
  );
}

type FileMode = 'pr' | 'review' | 'rendered';

/**
 * One file in the PR preview. Files with uncommitted edits switch between the
 * pull request diff (target branch → working tree, read-only) and a review of
 * the edits themselves, with accept, revert and unstage per hunk or file.
 * Markdown, HTML, SVG and image files can also be shown rendered.
 */
function PreviewFilePane({ sessionId, file, revision, onChanged, fullscreen, commit }: {
  sessionId: string;
  file: PreviewFile;
  revision: number;
  onChanged: () => void;
  fullscreen?: { active: boolean; toggle: () => void };
  /** Shows or hides the commit box below the diff (hidden by default to save room). */
  commit?: { open: boolean; toggle: () => void; staged: number };
}) {
  const [stored, setMode] = usePersistentState<FileMode>('cw-preview-file-mode', 'pr');
  const kind = previewKind(file.path);
  const mode: FileMode = stored === 'review' && !file.uncommitted ? 'pr' : stored === 'rendered' && !kind ? 'pr' : stored;
  const showBar = file.uncommitted || kind !== null || fullscreen !== undefined || commit !== undefined;
  const hint = mode === 'review' ? 'Uncommitted edits: accept, revert or unstage each change before committing.'
    : mode === 'rendered' ? 'How the file looks now, rendered.'
      : 'Everything the pull request would contain for this file.';
  return (
    <div className="preview-file-pane">
      {showBar && (
        <div className="preview-mode-bar" title={hint}>
          {(file.uncommitted || kind) && (
            <span className="changes-view-toggle preview-mode-toggle" role="radiogroup" aria-label="Show">
              <button type="button" role="radio" aria-checked={mode === 'pr'} onClick={() => setMode('pr')}>PR diff</button>
              {file.uncommitted && <button type="button" role="radio" aria-checked={mode === 'review'} onClick={() => setMode('review')}>Review edits</button>}
              {kind && <button type="button" role="radio" aria-checked={mode === 'rendered'} onClick={() => setMode('rendered')}>Preview</button>}
            </span>
          )}
          <span className="sr-only">{hint}</span>
          <span className="preview-mode-actions">
            {commit && (
              <button type="button" className="changes-icon-btn preview-commit-toggle" aria-pressed={commit.open}
                aria-label={commit.open ? 'Hide commit box' : 'Show commit box'} title={commit.open ? 'Hide commit box' : 'Commit accepted changes'}
                onClick={commit.toggle}>
                <CommitIcon size={14} />{commit.staged > 0 && <span className="preview-commit-count">{commit.staged}</span>}
              </button>
            )}
            {fullscreen && (
              <button type="button" className="changes-icon-btn preview-fullscreen-btn" aria-pressed={fullscreen.active}
                aria-label={fullscreen.active ? 'Exit full screen' : 'Open console and preview full screen'}
                title={fullscreen.active ? 'Exit full screen' : 'Open the console and this preview side by side, full screen'}
                onClick={fullscreen.toggle}>
                {fullscreen.active ? <RestoreIcon size={14} /> : <ExpandIcon size={14} />}
              </button>
            )}
          </span>
        </div>
      )}
      {mode === 'review'
        ? <FileDiffPanel key={`review:${file.path}`} sessionId={sessionId} path={file.path} revision={String(revision)} onChanged={onChanged} />
        : mode === 'rendered' && kind
          ? <RenderedPreview key={`rendered:${file.path}`} sessionId={sessionId} path={file.path} kind={kind} revision={revision} />
          : <PreviewDiffPanel key={file.path} sessionId={sessionId} file={file} revision={revision} />}
    </div>
  );
}

/**
 * The PR preview tab: a full-width diff of the file selected in the right
 * panel's Code preview, refreshed as the session works. Uncommitted edits can be
 * reviewed (accept, revert, unstage), undone and committed here.
 */
export function PullRequestPreviewView({ session, path, onSelectPath, liveSignal = 0, fullscreen }: {
  session: Session;
  path: string | null;
  onSelectPath: (path: string | null) => void;
  /** Bumped whenever the session reports a file edit; refreshes at once. */
  liveSignal?: number;
  /** Shows the console and this preview side by side in full screen (or leaves it). */
  fullscreen?: { active: boolean; toggle: () => void };
}) {
  const [commitOpen, setCommitOpen] = usePersistentState('cw-preview-commit-open', false);
  const preview = usePullRequestPreview(session.id, { active: true, signal: liveSignal });
  const working = useWorkingChanges(session.id, { active: true, scanUntracked: false, signal: liveSignal });
  const [includeTests] = useIncludeTests();
  const files = preview.data?.files ?? [];
  const firstShown = includeTests ? files[0] : files.find((file) => !file.test);
  const selected = files.find((file) => file.path === path) ?? firstShown ?? null;
  const staged = working.data?.files.filter((file) => file.staged).length ?? 0;
  const canCommit = Boolean(working.data && (staged > 0 || working.data.files.length > 0));
  const commit = canCommit ? { open: commitOpen, toggle: () => setCommitOpen(!commitOpen), staged } : undefined;
  const refreshAll = () => {
    preview.refresh();
    working.refresh();
  };

  useEffect(() => {
    if (preview.data && (selected?.path ?? null) !== path) onSelectPath(selected?.path ?? null);
  }, [selected, path, preview.data, onSelectPath]);

  if (preview.loading) return <div className="preview-view changes-diff-empty"><Spinner size={18} label="Building the PR preview" /></div>;
  if (!preview.data) {
    return (
      <div className="preview-view changes-diff-empty">
        <p role="alert" className="changes-error">{preview.error}</p>
        <Button variant="ghost" onClick={preview.refresh}><RefreshIcon size={13} /> Retry</Button>
      </div>
    );
  }
  return (
    <div className="preview-view">
      {preview.error && <p role="alert" className="changes-error">Showing the last result: {preview.error}</p>}
      {working.data && <UndoBar sessionId={session.id} undo={working.data.undo} onDone={refreshAll} />}
      <div className="preview-view-diff">
        {selected
          ? <PreviewFilePane key={selected.path} sessionId={session.id} file={selected} revision={preview.version} onChanged={refreshAll}
            fullscreen={fullscreen} commit={commit} />
          : <div className="changes-diff-empty"><p className="changes-empty">No differences from {preview.data.base ?? 'the last commit'} yet. Changes the session makes appear here.</p></div>}
      </div>
      {canCommit && commitOpen && (
        <div className="preview-view-commit">
          <CommitBox sessionId={session.id} staged={staged} onCommitted={refreshAll} />
        </div>
      )}
    </div>
  );
}
