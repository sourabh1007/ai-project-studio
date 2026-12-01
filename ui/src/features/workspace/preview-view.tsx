import { useEffect, useMemo, useState } from 'react';
import type { ViewType } from 'react-diff-view';
import { useApi } from '../../app/api-context.js';
import { Button } from '../../components/ui.js';
import { RefreshIcon, SplitViewIcon, UnifiedViewIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { usePersistentState } from '../../hooks/use-persistent-state.js';
import { useIncludeTests } from './tests-toggle.js';
import { CHANGE_KIND, documentHunks, splitPath } from '../../lib/working-changes.js';
import type { PreviewFile, PreviewFileDiff, Session } from '../../lib/types.js';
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
 * One file in the PR preview. Files with uncommitted edits switch between the
 * pull request diff (target branch → working tree, read-only) and a review of
 * the edits themselves, with accept, revert and unstage per hunk or file.
 */
function PreviewFilePane({ sessionId, file, revision, onChanged }: {
  sessionId: string;
  file: PreviewFile;
  revision: number;
  onChanged: () => void;
}) {
  const [mode, setMode] = usePersistentState<'pr' | 'review'>('cw-preview-file-mode', 'pr');
  const reviewing = file.uncommitted && mode === 'review';
  return (
    <div className="preview-file-pane">
      {file.uncommitted && (
        <div className="preview-mode-bar">
          <span className="changes-view-toggle preview-mode-toggle" role="radiogroup" aria-label="Show">
            <button type="button" role="radio" aria-checked={!reviewing} onClick={() => setMode('pr')}>PR diff</button>
            <button type="button" role="radio" aria-checked={reviewing} onClick={() => setMode('review')}>Review edits</button>
          </span>
          <span className="preview-mode-hint">
            {reviewing ? 'Uncommitted edits: accept, revert or unstage each change before committing.' : 'Everything the pull request would contain for this file.'}
          </span>
        </div>
      )}
      {reviewing
        ? <FileDiffPanel key={`review:${file.path}`} sessionId={sessionId} path={file.path} revision={String(revision)} onChanged={onChanged} />
        : <PreviewDiffPanel key={file.path} sessionId={sessionId} file={file} revision={revision} />}
    </div>
  );
}

/**
 * The PR preview tab: a full-width diff of the file selected in the right
 * panel's Code preview, refreshed as the session works. Uncommitted edits can be
 * reviewed (accept, revert, unstage), undone and committed here.
 */
export function PullRequestPreviewView({ session, path, onSelectPath, liveSignal = 0 }: {
  session: Session;
  path: string | null;
  onSelectPath: (path: string | null) => void;
  /** Bumped whenever the session reports a file edit; refreshes at once. */
  liveSignal?: number;
}) {
  const preview = usePullRequestPreview(session.id, { active: true, signal: liveSignal });
  const working = useWorkingChanges(session.id, { active: true, scanUntracked: false, signal: liveSignal });
  const [includeTests] = useIncludeTests();
  const files = preview.data?.files ?? [];
  const firstShown = includeTests ? files[0] : files.find((file) => !file.test);
  const selected = files.find((file) => file.path === path) ?? firstShown ?? null;
  const staged = working.data?.files.filter((file) => file.staged).length ?? 0;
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
          ? <PreviewFilePane key={selected.path} sessionId={session.id} file={selected} revision={preview.version} onChanged={refreshAll} />
          : <div className="changes-diff-empty"><p className="changes-empty">No differences from {preview.data.base ?? 'the last commit'} yet. Changes the session makes appear here.</p></div>}
      </div>
      {working.data && (staged > 0 || working.data.files.length > 0) && (
        <div className="preview-view-commit">
          <CommitBox sessionId={session.id} staged={staged} onCommitted={refreshAll} />
        </div>
      )}
    </div>
  );
}