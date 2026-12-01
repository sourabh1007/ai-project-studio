import { useEffect, useMemo, useRef, useState } from 'react';
import { Decoration, Diff, Hunk, markEdits, parseDiff, tokenize, type HunkData, type ViewType } from 'react-diff-view';
import 'react-diff-view/style/index.css';
import { useApi } from '../../app/api-context.js';
import { Button } from '../../components/ui.js';
import { CheckIcon, RefreshIcon, SplitViewIcon, UndoIcon, UnifiedViewIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { usePersistentState } from '../../hooks/use-persistent-state.js';
import { ApiError } from '../../lib/api.js';
import { CHANGE_KIND, changedLineCount, documentHunks, splitPath, unifiedText } from '../../lib/working-changes.js';
import type { Session, WorkingChangeAction, WorkingFileDiff, WorkingHunk } from '../../lib/types.js';
import { BranchSummary, ChangeFileList, CommitBox, UndoBar, useFileActions } from './changes-panel.js';
import { errorText, useWorkingChanges } from './use-working-changes.js';
import './changes.css';

/** Word-level highlighting is skipped for very large diffs to stay responsive. */
const MAX_MARKED_LINES = 2000;

interface HunkGroupProps {
  title: string;
  path: string;
  hunks: WorkingHunk[];
  viewType: ViewType;
  diffType: 'add' | 'delete' | 'modify';
  busyHunk: string | null;
  actions: Array<{ action: WorkingChangeAction; label: string; title: string }>;
  onAction: (hunk: WorkingHunk, action: WorkingChangeAction) => void;
}

/** One set of hunks rendered by react-diff-view, with actions on each hunk header. */
export function HunkGroup({ title, path, hunks, viewType, diffType, busyHunk, actions, onAction }: HunkGroupProps) {
  const parsed = useMemo<HunkData[]>(() => parseDiff(unifiedText(path, hunks))[0]?.hunks ?? [], [path, hunks]);
  const tokens = useMemo(() => {
    if (parsed.length === 0 || changedLineCount(hunks) > MAX_MARKED_LINES) return null;
    return tokenize(parsed, { highlight: false, enhancers: [markEdits(parsed, { type: 'block' })] });
  }, [parsed, hunks]);
  if (parsed.length === 0) return null;
  return (
    <section className="changes-hunk-group" aria-label={`${title} hunks (${hunks.length})`}>
      <h4 className="changes-section-title">{title} <span>{hunks.length}</span></h4>
      <Diff viewType={viewType} diffType={diffType} hunks={parsed} tokens={tokens} className="changes-diff">
        {(rendered) => rendered.flatMap((hunk, index) => {
          const source = hunks[index];
          return [
            <Decoration key={`decoration-${source.id}`} className="changes-hunk-decoration">
              <div className="changes-hunk-head">
                <code>{source.header}</code>
                <span className="changes-hunk-actions">
                  {busyHunk === source.id ? <Spinner size={13} label="Applying" showLabel={false} /> : actions.map((item) => (
                    <button key={item.action} type="button" className={`changes-hunk-btn is-${item.action}`} title={item.title}
                      disabled={busyHunk !== null}
                      aria-label={`${item.label} change at ${source.header}`} onClick={() => onAction(source, item.action)}>
                      {item.action === 'stage' ? <CheckIcon size={12} /> : item.action === 'revert' ? <RefreshIcon size={12} /> : <UndoIcon size={12} />}
                      {item.label}
                    </button>
                  ))}
                </span>
              </div>
            </Decoration>,
            <Hunk key={`hunk-${source.id}`} hunk={hunk} />,
          ];
        })}
      </Diff>
    </section>
  );
}

/** Hunk-level review of one file: accept, revert or unstage each change. */
export function FileDiffPanel({ sessionId, path, revision, onChanged }: {
  sessionId: string;
  path: string;
  /** Changes when the file's row in the list changes, so the diff refreshes only for real edits. */
  revision: string;
  onChanged: () => void;
}) {
  const api = useApi();
  const [viewType, setViewType] = usePersistentState<ViewType>('cw-changes-view-type', 'split');
  const [state, setState] = useState<{ path: string; diff: WorkingFileDiff | null; error: string | null } | null>(null);
  const [busyHunk, setBusyHunk] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Bumped by every action so a diff fetched before it can't overwrite the action's result.
  const epoch = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const started = epoch.current;
    api.getWorkingFileDiff(sessionId, path).then(
      (diff) => { if (!cancelled && started === epoch.current) setState({ path, diff, error: null }); },
      (cause) => {
        if (!cancelled && started === epoch.current) setState((previous) => ({ path, diff: previous?.path === path ? previous.diff : null, error: errorText(cause) }));
      },
    );
    return () => { cancelled = true; };
  }, [api, sessionId, path, revision, reload]);

  const current = state?.path === path ? state : null;
  const diff = current?.diff ?? null;
  const doc = diff?.document ?? null;
  const documentView = useMemo(() => (doc ? documentHunks(doc.before, doc.after) : null), [doc]);

  const act = async (run: () => Promise<{ diff: WorkingFileDiff }>, busyId: string) => {
    if (busyHunk !== null) return;
    epoch.current += 1;
    setBusyHunk(busyId);
    setNotice(null);
    try {
      const result = await run();
      epoch.current += 1;
      setState({ path, diff: result.diff, error: null });
    } catch (cause) {
      setNotice(cause instanceof ApiError && cause.status === 409
        ? `${errorText(cause)} The diff was refreshed.`
        : errorText(cause));
      epoch.current += 1;
      setReload((value) => value + 1);
    } finally {
      setBusyHunk(null);
      onChanged();
    }
  };
  const hunkAction = (hunk: WorkingHunk, action: WorkingChangeAction) => diff && void act(
    () => api.applyWorkingHunk(sessionId, { path, hunkId: hunk.id, token: diff.token, action }), hunk.id);
  const fileAction = (action: WorkingChangeAction) => diff && void act(
    () => api.applyWorkingFile(sessionId, { path, token: diff.token, action }), `file:${action}`);

  if (!current) return <div className="changes-diff-empty"><Spinner size={16} label="Loading diff" /></div>;
  if (!diff) return <div className="changes-diff-empty"><p role="alert" className="changes-error">{current.error}</p></div>;

  const { name, dir } = splitPath(path);
  const diffType = diff.kind === 'untracked' || diff.kind === 'added' ? 'add' : diff.kind === 'deleted' ? 'delete' : 'modify';
  const hunkActions = diff.actions.hunks;
  const busy = busyHunk !== null;
  return (
    <div className="changes-diff-panel">
      <div className="changes-diff-toolbar">
        <span className="changes-kind" aria-hidden="true" data-kind={diff.kind}>{CHANGE_KIND[diff.kind].letter}</span>
        <span className="sr-only">{CHANGE_KIND[diff.kind].label}: </span>
        <span className="changes-diff-title"><strong>{name}</strong>{dir && <span className="changes-dir">{dir}</span>}</span>
        <span className="changes-diff-file-actions">
          {diff.actions.stage && <Button variant="secondary" disabled={busy && busyHunk !== 'file:stage'} loading={busyHunk === 'file:stage'} onClick={() => fileAction('stage')}><CheckIcon size={13} /> Accept file</Button>}
          {diff.actions.unstage && <Button variant="ghost" disabled={busy && busyHunk !== 'file:unstage'} loading={busyHunk === 'file:unstage'} onClick={() => fileAction('unstage')}><UndoIcon size={13} /> Unstage file</Button>}
          {diff.actions.revert && <Button variant="ghost" disabled={busy && busyHunk !== 'file:revert'} loading={busyHunk === 'file:revert'} onClick={() => fileAction('revert')}><RefreshIcon size={13} /> Revert file</Button>}
          <span className="changes-view-toggle" role="radiogroup" aria-label="Diff layout">
            <button type="button" role="radio" aria-checked={viewType === 'split'} title="Side by side" aria-label="Side by side" onClick={() => setViewType('split')}><SplitViewIcon size={14} /></button>
            <button type="button" role="radio" aria-checked={viewType === 'unified'} title="Inline" aria-label="Inline" onClick={() => setViewType('unified')}><UnifiedViewIcon size={14} /></button>
          </span>
        </span>
      </div>
      {diff.note && <p className="changes-note">{diff.note}</p>}
      {notice && <p role="alert" className="changes-error">{notice}</p>}
      {current.error && <p role="alert" className="changes-error">Showing the last diff: {current.error}</p>}
      <div className="changes-diff-scroll">
        {diff.tooLarge && <p className="changes-empty">This diff is too large to review here. Accept or revert the whole file, or review it in your editor.</p>}
        {diff.binary && !documentView && <p className="changes-empty">Binary file changed. Accept or revert the whole file.</p>}
        {documentView && (documentView.length > 0
          ? <HunkGroup title="Document text" path={path} hunks={documentView} viewType={viewType} diffType={diffType}
            busyHunk={null} actions={[]} onAction={() => undefined} />
          : <p className="changes-empty">The document's text is unchanged (only formatting or embedded content changed).</p>)}
        <HunkGroup title="Changes" path={path} hunks={diff.unstaged} viewType={viewType} diffType={diffType} busyHunk={busyHunk}
          actions={hunkActions ? [
            { action: 'stage', label: 'Accept', title: 'Accept this change (stage it for commit)' },
            { action: 'revert', label: 'Revert', title: 'Discard this change from the file (undo available)' },
          ] : []}
          onAction={hunkAction} />
        <HunkGroup title="Accepted" path={path} hunks={diff.staged} viewType={viewType} diffType={diffType} busyHunk={busyHunk}
          actions={hunkActions ? [{ action: 'unstage', label: 'Unstage', title: 'Un-accept this change (keeps it in the file)' }] : []}
          onAction={hunkAction} />
        {!diff.tooLarge && !diff.binary && diff.unstaged.length === 0 && diff.staged.length === 0 && (
          <p className="changes-empty">{diff.note ?? 'No line changes (for example, only the file mode changed).'}</p>
        )}
      </div>
    </div>
  );
}

/** What the list knows about a file; the open diff reloads when it changes. */
export function fileSignature(file: object | undefined): string {
  return file ? JSON.stringify(file) : '';
}

/**
 * The Changes tab: every change in the session's checkout with a hunk-level
 * diff, accept/revert per hunk or file, undo, and commit of accepted changes.
 */
export function ChangesView({ session, path, onSelectPath, liveSignal = 0 }: {
  session: Session;
  path: string | null;
  onSelectPath: (path: string | null) => void;
  /** Bumped whenever the session reports a file edit; refreshes at once. */
  liveSignal?: number;
}) {
  const [scanUntracked] = usePersistentState('cw-changes-scan-untracked', false);
  const changes = useWorkingChanges(session.id, { active: true, scanUntracked, signal: liveSignal });
  const actions = useFileActions(session.id, changes.refresh);
  const files = changes.data?.files ?? [];
  const selected = path && files.some((file) => file.path === path) ? path : files[0]?.path ?? null;
  const staged = files.filter((file) => file.staged).length;
  const [manualRefresh, setManualRefresh] = useState(0);
  const refresh = () => { setManualRefresh((value) => value + 1); changes.refresh(); };

  useEffect(() => {
    if (selected !== path && changes.data) onSelectPath(selected);
  }, [selected, path, changes.data, onSelectPath]);

  if (changes.loading) return <div className="changes-view changes-diff-empty"><Spinner size={18} label="Reading changes" /></div>;
  if (!changes.data) {
    return (
      <div className="changes-view changes-diff-empty">
        <p role="alert" className="changes-error">{changes.error}</p>
        <Button variant="ghost" onClick={changes.refresh}><RefreshIcon size={13} /> Retry</Button>
      </div>
    );
  }
  return (
    <div className="changes-view">
      <aside className="changes-view-files" aria-label="Changed files">
        <div className="changes-toolbar">
          <BranchSummary data={changes.data} live={changes.live} />
          <button type="button" className="changes-icon-btn" aria-label="Refresh changes" title="Refresh" onClick={refresh}><RefreshIcon size={13} /></button>
        </div>
        {actions.error && <p role="alert" className="changes-error">{actions.error}</p>}
        <UndoBar sessionId={session.id} undo={changes.data.undo} onDone={changes.refresh} />
        <div className="changes-scroll">
          {files.length === 0
            ? <p className="changes-empty">No uncommitted changes in this checkout.</p>
            : <ChangeFileList files={files} scope={session.id} selectedPath={selected} busyPath={actions.busyPath}
              onSelect={(file) => onSelectPath(file.path)} onAction={(file, action) => void actions.run(file, action)} />}
        </div>
        <CommitBox sessionId={session.id} staged={staged} onCommitted={changes.refresh} />
      </aside>
      <div className="changes-view-diff">
        {selected
          ? <FileDiffPanel key={selected} sessionId={session.id} path={selected} revision={`${manualRefresh}:${fileSignature(files.find((file) => file.path === selected))}`} onChanged={changes.refresh} />
          : <div className="changes-diff-empty"><p className="changes-empty">Nothing to review. Changes the session makes appear here.</p></div>}
      </div>
    </div>
  );
}
