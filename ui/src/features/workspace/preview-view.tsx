import { useEffect, useState } from 'react';
import type { ViewType } from 'react-diff-view';
import { useApi } from '../../app/api-context.js';
import { Button } from '../../components/ui.js';
import { RefreshIcon, SplitViewIcon, UnifiedViewIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { usePersistentState } from '../../hooks/use-persistent-state.js';
import { CHANGE_KIND, splitPath } from '../../lib/working-changes.js';
import type { PreviewFile, PreviewFileDiff, Session } from '../../lib/types.js';
import { HunkGroup } from './changes-view.js';
import { PreviewCommits, PreviewFileList, PreviewSummary } from './preview-panel.js';
import { errorText, usePullRequestPreview } from './use-working-changes.js';
import './changes.css';

/** One file as the pull request would show it: target branch → working tree, read-only. */
function PreviewDiffPanel({ sessionId, file, revision }: { sessionId: string; file: PreviewFile; revision: number }) {
  const api = useApi();
  const [viewType, setViewType] = usePersistentState<ViewType>('cw-changes-view-type', 'split');
  const [state, setState] = useState<{ diff: PreviewFileDiff | null; error: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getPreviewFileDiff(sessionId, file.path).then(
      (diff) => { if (!cancelled) setState({ diff, error: null }); },
      (cause) => { if (!cancelled) setState((previous) => ({ diff: previous?.diff ?? null, error: errorText(cause) })); },
    );
    return () => { cancelled = true; };
  }, [api, sessionId, file.path, revision]);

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
        {diff.binary && <p className="changes-empty">Binary file changed.</p>}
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
 * The PR preview tab: what a pull request from this session's branch would
 * contain right now, including uncommitted edits, refreshed as the session works.
 */
export function PullRequestPreviewView({ session, path, onSelectPath }: {
  session: Session;
  path: string | null;
  onSelectPath: (path: string | null) => void;
}) {
  const preview = usePullRequestPreview(session.id, { active: true });
  const files = preview.data?.files ?? [];
  const selected = files.find((file) => file.path === path) ?? files[0] ?? null;

  useEffect(() => {
    if (preview.data && (selected?.path ?? null) !== path) onSelectPath(selected?.path ?? null);
  }, [selected, path, preview.data, onSelectPath]);

  if (preview.loading) return <div className="changes-view changes-diff-empty"><Spinner size={18} label="Building the PR preview" /></div>;
  if (!preview.data) {
    return (
      <div className="changes-view changes-diff-empty">
        <p role="alert" className="changes-error">{preview.error}</p>
        <Button variant="ghost" onClick={preview.refresh}><RefreshIcon size={13} /> Retry</Button>
      </div>
    );
  }
  return (
    <div className="changes-view">
      <aside className="changes-view-files" aria-label="Pull request files">
        <div className="changes-toolbar">
          <PreviewSummary data={preview.data} />
          <button type="button" className="changes-icon-btn" aria-label="Refresh PR preview" title="Refresh" onClick={preview.refresh}><RefreshIcon size={13} /></button>
        </div>
        {preview.error && <p role="alert" className="changes-error">Showing the last result: {preview.error}</p>}
        <PreviewCommits commits={preview.data.commits} total={preview.data.commitCount} />
        <div className="changes-scroll">
          {files.length === 0
            ? <p className="changes-empty">No differences from {preview.data.base ?? 'the last commit'} yet.</p>
            : <PreviewFileList files={files} selectedPath={selected?.path} onSelect={(file) => onSelectPath(file.path)} />}
        </div>
      </aside>
      <div className="changes-view-diff">
        {selected
          ? <PreviewDiffPanel key={selected.path} sessionId={session.id} file={selected} revision={preview.version} />
          : <div className="changes-diff-empty"><p className="changes-empty">Nothing to preview yet. Changes the session makes appear here.</p></div>}
      </div>
    </div>
  );
}
