import { useMemo, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { Button, ConfirmDialog } from '../../components/ui.js';
import { BranchIcon, ChangesIcon, CheckIcon, CommitIcon, ExternalLinkIcon, RefreshIcon, UndoIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { desktopBridge } from '../../lib/desktop-bridge.js';
import { CHANGE_KIND, changeCounts, commitLabel, filterChangeFiles, splitPath, type ChangeScope } from '../../lib/working-changes.js';
import type { WorkingChangeFile, WorkingChanges, WorkingUndoEntry } from '../../lib/types.js';
import { usePersistentState } from '../../hooks/use-persistent-state.js';
import { useFreshRows } from '../../hooks/use-fresh-rows.js';
import { errorText, useWorkingChanges } from './use-working-changes.js';
import './changes.css';

type FileAction = 'stage' | 'unstage' | 'revert';

/** Opens a link in the default browser through the desktop bridge. */
export function openExternal(url: string): void {
  const bridge = desktopBridge();
  if (bridge?.openExternal) bridge.openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

/** One changed file: status letter, name, folder, +/− and hover actions. */
function ChangeRow({ file, accepted, selected, busy, fresh, onSelect, onAction }: {
  file: WorkingChangeFile;
  /** Rows in the Accepted section only offer Unstage; pending rows offer Accept/Revert. */
  accepted: boolean;
  selected: boolean;
  busy: boolean;
  /** Just added or changed by the session: briefly highlighted. */
  fresh: boolean;
  onSelect: () => void;
  onAction: (action: FileAction) => void;
}) {
  const { name, dir } = splitPath(file.path);
  const kind = CHANGE_KIND[file.kind];
  return (
    <li className={`changes-row${selected ? ' is-selected' : ''}${fresh ? ' is-fresh' : ''}`} data-kind={file.kind}>
      <button type="button" className="changes-row-main" onClick={onSelect} title={`${kind.label}: ${file.path}${file.note ? `\n${file.note}` : ''}`}
        aria-current={selected || undefined}>
        <span className="changes-kind" aria-hidden="true">{kind.letter}</span>
        <span className="sr-only">{kind.label}: </span>
        <span className="changes-name">{name}</span>
        {dir && <span className="changes-dir">{dir}</span>}
        {file.touchedBySession && <><span className="changes-session-dot" title="Changed by this session" aria-hidden="true" /><span className="sr-only">, changed by this session</span></>}
        {file.additions !== null && <span className="changes-stat"><span className="is-add">+{file.additions}</span> <span className="is-del">−{file.deletions}</span></span>}
        {file.binary && <span className="changes-stat">binary</span>}
      </button>
      <span className="changes-row-actions">
        {busy ? <Spinner size={13} label={`Updating ${name}`} showLabel={false} /> : <>
          {!accepted && file.actions.stage && (
            <button type="button" className="changes-icon-btn is-accept" aria-label={`Accept ${file.path}`} title="Accept (stage for commit)" onClick={() => onAction('stage')}><CheckIcon size={13} /></button>
          )}
          {accepted && file.actions.unstage && (
            <button type="button" className="changes-icon-btn" aria-label={`Unstage ${file.path}`} title="Unstage (keep the change, un-accept it)" onClick={() => onAction('unstage')}><UndoIcon size={13} /></button>
          )}
          {!accepted && file.actions.revert && (
            <button type="button" className="changes-icon-btn is-revert" aria-label={`Revert ${file.path}`} title="Revert this file's unaccepted changes (undo available)" onClick={() => onAction('revert')}><RefreshIcon size={13} /></button>
          )}
        </>}
      </span>
    </li>
  );
}

/** Accepted (staged) and pending (unstaged) sections; a partly accepted file appears in both. */
export function ChangeFileList({ files, selectedPath, busyPath, onSelect, onAction, scope = '' }: {
  files: WorkingChangeFile[];
  selectedPath?: string | null;
  busyPath: string | null;
  onSelect: (file: WorkingChangeFile) => void;
  onAction: (file: WorkingChangeFile, action: FileAction) => void;
  /** Rows that change within the same scope (session) briefly highlight. */
  scope?: string;
}) {
  const fresh = useFreshRows(scope, files.map((file) =>
    [file.path, `${file.kind}:${file.staged}:${file.unstaged}:${file.additions}:${file.deletions}`] as const));
  const accepted = files.filter((file) => file.staged);
  const pending = files.filter((file) => file.unstaged);
  const section = (title: string, items: WorkingChangeFile[]) => items.length > 0 && (
    <section className="changes-section" aria-label={`${title} (${items.length})`}>
      <h4 className="changes-section-title">{title} <span>{items.length}</span></h4>
      <ul className="changes-list">
        {items.map((file) => (
          <ChangeRow key={`${title}:${file.path}`} file={file} accepted={title === 'Accepted'} selected={file.path === selectedPath} busy={busyPath === file.path}
            fresh={fresh.has(file.path)} onSelect={() => onSelect(file)} onAction={(action) => onAction(file, action)} />
        ))}
      </ul>
    </section>
  );
  return <>{section('Changes', pending)}{section('Accepted', accepted)}</>;
}

/** Undo for the most recent revert in this checkout. */
export function UndoBar({ sessionId, undo, onDone }: { sessionId: string; undo: WorkingUndoEntry[]; onDone: () => void }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = undo[0];
  if (!latest) return null;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.undoWorkingChange(sessionId, latest.id);
      onDone();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="changes-undo" role="status">
      <span>{latest.label}</span>
      <Button variant="ghost" loading={busy} onClick={() => void run()} ariaLabel={`Undo: ${latest.label}`}><UndoIcon size={13} /> Undo</Button>
      {error && <p role="alert" className="changes-error">{error}</p>}
    </div>
  );
}

/** Commit message + commit of accepted (staged) files. */
export function CommitBox({ sessionId, staged, onCommitted }: { sessionId: string; staged: number; onCommitted: () => void }) {
  const api = useApi();
  const [message, setMessage] = usePersistentState(`cw-commit-message:${sessionId}`, '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const commit = async () => {
    setBusy(true);
    setResult(null);
    try {
      const done = await api.commitWorkingChanges(sessionId, message);
      setMessage('');
      setResult({ ok: true, text: `Committed ${done.files} file${done.files === 1 ? '' : 's'} as ${done.commit.slice(0, 7)}.` });
      onCommitted();
    } catch (cause) {
      setResult({ ok: false, text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="changes-commit">
      <textarea className="textarea changes-commit-message" aria-label="Commit message" placeholder="Commit message"
        rows={2} value={message} onChange={(event) => setMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && staged > 0 && message.trim() && !busy) void commit();
        }} />
      <Button onClick={() => void commit()} disabled={staged === 0 || !message.trim()} loading={busy}
        title={staged === 0 ? 'Accept changes first; only accepted changes are committed.' : 'Commit accepted changes (Ctrl+Enter)'}>
        <CommitIcon size={14} /> {commitLabel(staged)}
      </Button>
      {result && <p role={result.ok ? 'status' : 'alert'} className={result.ok ? 'changes-ok' : 'changes-error'}>{result.text}</p>}
    </div>
  );
}

/** Runs a file action and reports its undo/error; shared by the panel and the review tab. */
export function useFileActions(sessionId: string, refresh: () => void) {
  const api = useApi();
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (file: WorkingChangeFile, action: FileAction) => {
    setBusyPath(file.path);
    setError(null);
    try {
      await api.applyWorkingFile(sessionId, { path: file.path, action });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusyPath(null);
      refresh();
    }
  };
  return { busyPath, error, run, clearError: () => setError(null) };
}

/** Branch, ahead/behind and the compare link in Azure DevOps or GitHub. */
export function BranchSummary({ data, live = false }: { data: WorkingChanges; live?: boolean }) {
  return (
    <div className="changes-branch">
      {live ? <span className="preview-live" role="status"><span className="preview-live-dot" aria-hidden="true" /><span className="sr-only">Live</span></span> : <BranchIcon size={13} />}
      <span className="changes-branch-name" title={data.root}>{data.branch ?? 'detached HEAD'}</span>
      {data.upstream && <span className="changes-branch-sync" title={`Compared with ${data.upstream}`}>↑{data.ahead ?? 0} ↓{data.behind ?? 0}</span>}
      {data.compare && (
        <button type="button" className="changes-icon-btn" onClick={() => openExternal(data.compare!.url)}
          aria-label={`Open branch compare in ${data.compare.provider === 'azure-devops' ? 'Azure DevOps' : 'GitHub'}`}
          title={`Compare this branch in ${data.compare.provider === 'azure-devops' ? 'Azure DevOps' : 'GitHub'}`}>
          <ExternalLinkIcon size={13} />
        </button>
      )}
    </div>
  );
}

/**
 * Right-pane review of the session's working changes. Lists what changed in the
 * session's checkout (its own files first), accepts or reverts whole files, and
 * commits accepted changes. Opening a file shows its hunks in the Changes tab.
 */
export function ChangesPane({ sessionId, active, onOpen, liveSignal = 0 }: {
  sessionId: string;
  active: boolean;
  onOpen: (path: string | null) => void;
  /** Bumped whenever the session reports a file edit; refreshes at once. */
  liveSignal?: number;
}) {
  const api = useApi();
  const [scope, setScope] = usePersistentState<ChangeScope>('cw-changes-scope', 'session');
  const [scanUntracked, setScanUntracked] = usePersistentState('cw-changes-scan-untracked', false);
  const [query, setQuery] = useState('');
  const changes = useWorkingChanges(sessionId, { active, scanUntracked, signal: liveSignal });
  const actions = useFileActions(sessionId, changes.refresh);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const files = useMemo(() => changes.data?.files ?? [], [changes.data]);
  const visible = useMemo(() => filterChangeFiles(files, scope, query), [files, scope, query]);
  const counts = changeCounts(files);
  const pendingVisible = visible.filter((file) => file.unstaged);

  const bulk = async (action: 'stage' | 'revert') => {
    setConfirmRevert(false);
    setBulkBusy(true);
    actions.clearError();
    try {
      await api.applyWorkingFiles(sessionId, { paths: pendingVisible.map((file) => file.path), action });
    } catch (cause) {
      changes.refresh();
      throw cause;
    } finally {
      setBulkBusy(false);
      changes.refresh();
    }
  };

  if (changes.loading) {
    return <div className="changes-pane changes-pane-loading"><Spinner size={16} label="Reading changes" /></div>;
  }
  if (!changes.data) {
    return (
      <div className="changes-pane">
        <p role="alert" className="changes-error">{changes.error}</p>
        <Button variant="ghost" onClick={changes.refresh}><RefreshIcon size={13} /> Retry</Button>
      </div>
    );
  }
  const data = changes.data;
  return (
    <div className="changes-pane">
      <div className="changes-toolbar">
        <BranchSummary data={data} live={changes.live} />
        <button type="button" className="changes-icon-btn" aria-label="Open the review tab" title="Review hunk by hunk" onClick={() => onOpen(null)}><ChangesIcon size={14} /></button>
        <button type="button" className="changes-icon-btn" aria-label="Refresh changes" title="Refresh" onClick={changes.refresh}><RefreshIcon size={13} /></button>
      </div>
      <div className="changes-scope" role="radiogroup" aria-label="Which changes">
        <button type="button" role="radio" aria-checked={scope === 'session'} onClick={() => setScope('session')}>This session <span>{counts.session}</span></button>
        <button type="button" role="radio" aria-checked={scope === 'all'} onClick={() => setScope('all')}>All in checkout <span>{counts.total}</span></button>
      </div>
      <input className="input changes-search" type="search" placeholder="Filter files" aria-label="Filter changed files" value={query} onChange={(event) => setQuery(event.target.value)} />
      <label className="changes-scan">
        <input type="checkbox" checked={scanUntracked} onChange={(event) => setScanUntracked(event.target.checked)} />
        Include every new file in the checkout
      </label>
      {changes.error && <p role="alert" className="changes-error">Showing the last result: {changes.error}</p>}
      {actions.error && <p role="alert" className="changes-error">{actions.error}</p>}
      <UndoBar sessionId={sessionId} undo={data.undo} onDone={changes.refresh} />
      <div className="changes-scroll">
        {visible.length === 0 ? (
          <p className="changes-empty">{files.length === 0
            ? 'No uncommitted changes in this checkout.'
            : scope === 'session' && !query ? 'This session has not changed any files yet. Switch to "All in checkout" to see other changes.' : 'No files match the filter.'}</p>
        ) : (
          <ChangeFileList files={visible} scope={sessionId} busyPath={actions.busyPath} onSelect={(file) => onOpen(file.path)}
            onAction={(file, action) => void actions.run(file, action)} />
        )}
        {data.truncated && <p className="changes-empty">Showing the first {files.length} files.</p>}
      </div>
      {pendingVisible.length > 0 && (
        <div className="changes-bulk">
          <Button variant="secondary" loading={bulkBusy} onClick={() => void bulk('stage').catch(() => undefined)}><CheckIcon size={13} /> Accept {pendingVisible.length === 1 ? 'file' : `all ${pendingVisible.length}`}</Button>
          <Button variant="ghost" disabled={bulkBusy} onClick={() => setConfirmRevert(true)}><RefreshIcon size={13} /> Revert…</Button>
        </div>
      )}
      <CommitBox sessionId={sessionId} staged={counts.staged} onCommitted={changes.refresh} />
      {confirmRevert && (
        <ConfirmDialog
          title={`Revert ${pendingVisible.length} file${pendingVisible.length === 1 ? '' : 's'}?`}
          confirmLabel="Revert"
          message={<p>Discards the unaccepted changes in {scope === 'session' ? 'the files this session changed' : 'every listed file'}{query ? ' that match the filter' : ''}. New files are deleted. You can undo this right after.</p>}
          onConfirm={() => void bulk('revert').catch(() => undefined)}
          onCancel={() => setConfirmRevert(false)}
        />
      )}
    </div>
  );
}
