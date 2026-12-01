import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '../../components/ui.js';
import { BranchIcon, ChevronIcon, CommitIcon, ExternalLinkIcon, FileIcon, FolderIcon, PullRequestIcon, RefreshIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { CHANGE_KIND, countLabel, previewWithoutTests } from '../../lib/working-changes.js';
import { TestsToggle, useIncludeTests } from './tests-toggle.js';
import { buildFileTree, fileBadge, type FileTreeNode } from '../../lib/file-tree.js';
import type { PreviewCommit, PreviewFile, PullRequestPreview } from '../../lib/types.js';
import { useFreshRows } from '../../hooks/use-fresh-rows.js';
import { openExternal } from './changes-panel.js';
import { usePullRequestPreview } from './use-working-changes.js';
import './changes.css';

/** Source → target branch, totals, and a link to the hosted compare page. */
export function PreviewSummary({ data, live = false }: { data: PullRequestPreview; live?: boolean }) {
  const provider = data.compare?.provider === 'azure-devops' ? 'Azure DevOps' : 'GitHub';
  const uncommitted = data.files.filter((file) => file.uncommitted).length;
  return (
    <div className="preview-summary">
      <div className="changes-branch">
        <BranchIcon size={13} />
        <span className="changes-branch-name" title={data.root}>{data.branch ?? 'detached HEAD'}</span>
        <span className="preview-arrow" aria-hidden="true">→</span>
        <span className="sr-only">into</span>
        <span className="changes-branch-name preview-base">{data.base ?? 'no target branch'}</span>
        {data.compare && (
          <button type="button" className="changes-icon-btn" onClick={() => openExternal(data.compare!.url)}
            aria-label={`Open branch compare in ${provider}`} title={`Compare this branch in ${provider}`}>
            <ExternalLinkIcon size={13} />
          </button>
        )}
      </div>
      <p className="preview-stats">
        {live && <span className="preview-live" role="status"><span className="preview-live-dot" aria-hidden="true" />Live</span>}
        {countLabel(data.commitCount, 'commit')} · {countLabel(data.files.length, 'file')} ·{' '}
        {/* Keyed by the totals so the pulse replays whenever they change. */}
        <span key={`+${data.additions}-${data.deletions}`} className="changes-stat preview-totals"><span className="is-add">+{data.additions}</span> <span className="is-del">−{data.deletions}</span></span>
      </p>
      {uncommitted > 0 && <p className="preview-note">Includes {countLabel(uncommitted, 'file')} with edits not committed yet.</p>}
      {!data.base && <p className="preview-note">No target branch (main or master) was found, so this shows changes since the last commit.</p>}
    </div>
  );
}

/**
 * Files the pull request would change as a folder tree, like a pull request's
 * Files view: collapsible folders (single-folder chains merged), file type
 * badges, change counts, and a dot for edits not committed yet.
 */
export function PreviewFileList({ files, selectedPath, onSelect, scope = '' }: {
  files: PreviewFile[];
  selectedPath?: string | null;
  onSelect: (file: PreviewFile) => void;
  /** Rows that change within the same scope (session) briefly highlight. */
  scope?: string;
}) {
  const fresh = useFreshRows(scope, files.map((file) => [file.path, `${file.kind}:${file.additions}:${file.deletions}:${file.uncommitted}`] as const));
  const tree = useMemo(() => buildFileTree(files, (file) => file.path), [files]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });
  const indent = (depth: number) => ({ '--tree-depth': depth } as CSSProperties);
  const render = (nodes: FileTreeNode<PreviewFile>[], depth: number): ReactNode => nodes.map((node) => {
    if (node.kind === 'folder') {
      const open = !collapsed.has(node.path);
      return (
        <li key={`folder:${node.path}`} role="treeitem" aria-expanded={open} aria-label={node.name} className="preview-tree-folder">
          <button type="button" className="preview-tree-row" style={indent(depth)} title={node.path} onClick={() => toggle(node.path)}>
            <ChevronIcon size={12} open={open} />
            <FolderIcon size={14} className="preview-tree-folder-icon" />
            <span className="preview-tree-name">{node.name}</span>
          </button>
          {open && <ul role="group">{render(node.children, depth + 1)}</ul>}
        </li>
      );
    }
    const file = node.item;
    const kind = CHANGE_KIND[file.kind];
    const badge = fileBadge(node.name);
    return (
      <li key={file.path} role="treeitem" aria-selected={file.path === selectedPath}
        className={`changes-row preview-tree-file${file.path === selectedPath ? ' is-selected' : ''}${fresh.has(file.path) ? ' is-fresh' : ''}`} data-kind={file.kind}>
        <button type="button" className="changes-row-main preview-tree-row" style={indent(depth)} onClick={() => onSelect(file)}
          title={`${kind.label}: ${file.path}`} aria-current={file.path === selectedPath || undefined}>
          <span className="preview-file-badge" aria-hidden="true">{badge ?? <FileIcon size={13} />}</span>
          <span className="sr-only">{kind.label}: </span>
          <span className="changes-name">{node.name}</span>
          <span className="changes-kind preview-tree-kind" aria-hidden="true">{kind.letter}</span>
          {file.uncommitted && <><span className="preview-uncommitted" title="Has edits not committed yet" aria-hidden="true" /><span className="sr-only">, not committed yet</span></>}
          {file.additions !== null && <span className="changes-stat"><span className="is-add">+{file.additions}</span> <span className="is-del">−{file.deletions}</span></span>}
          {file.binary && <span className="changes-stat">{/\.docx$/i.test(file.path) ? 'document' : 'binary'}</span>}
        </button>
      </li>
    );
  });
  return <ul className="changes-list preview-tree" role="tree" aria-label="Files in the pull request">{render(tree, 0)}</ul>;
}

/** The branch's commits since the target, newest first. */
export function PreviewCommits({ commits, total }: { commits: PreviewCommit[]; total: number }) {
  if (total === 0) return null;
  return (
    <details className="preview-commits">
      <summary><CommitIcon size={13} /> Commits <span>{total}</span></summary>
      <ol>
        {commits.map((commit) => (
          <li key={commit.sha} title={`${commit.sha}\n${commit.author} · ${new Date(commit.at).toLocaleString()}`}>
            <code>{commit.sha.slice(0, 7)}</code> <span className="preview-commit-subject">{commit.subject}</span>
            <span className="preview-commit-author">{commit.author}</span>
          </li>
        ))}
      </ol>
      {total > commits.length && <p className="changes-empty">and {countLabel(total - commits.length, 'older commit')}</p>}
    </details>
  );
}

/**
 * Right-pane preview of the pull request this session would open: its branch
 * against the target branch, including edits not committed yet, refreshed live.
 */
export function PreviewPane({ sessionId, active, onOpen, liveSignal = 0 }: {
  sessionId: string;
  active: boolean;
  onOpen: (path: string | null) => void;
  /** Bumped whenever the session reports a file edit; refreshes at once. */
  liveSignal?: number;
}) {
  const preview = usePullRequestPreview(sessionId, { active, signal: liveSignal });
  const [includeTests, setIncludeTests] = useIncludeTests();
  if (preview.loading) {
    return <div className="changes-pane changes-pane-loading"><Spinner size={16} label="Building the PR preview" /></div>;
  }
  if (!preview.data) {
    return (
      <div className="changes-pane">
        <p role="alert" className="changes-error">{preview.error}</p>
        <Button variant="ghost" onClick={preview.refresh}><RefreshIcon size={13} /> Retry</Button>
      </div>
    );
  }
  const all = preview.data;
  const data = includeTests ? all : previewWithoutTests(all);
  const hiddenTests = all.files.length - data.files.length;
  return (
    <div className="changes-pane">
      <div className="changes-toolbar">
        <PreviewSummary data={data} live={preview.live} />
        <TestsToggle include={includeTests} onChange={setIncludeTests} hidden={hiddenTests} />
        <button type="button" className="changes-icon-btn" aria-label="Open the PR preview tab" title="Open the full PR preview" onClick={() => onOpen(null)}><PullRequestIcon size={14} /></button>
        <button type="button" className="changes-icon-btn" aria-label="Refresh PR preview" title="Refresh" onClick={preview.refresh}><RefreshIcon size={13} /></button>
      </div>
      {preview.error && <p role="alert" className="changes-error">Showing the last result: {preview.error}</p>}
      <PreviewCommits commits={data.commits} total={data.commitCount} />
      <div className="changes-scroll">
        {data.files.length === 0 && hiddenTests > 0
          ? <p className="changes-empty">Only test files changed. Turn on Tests to see them.</p>
          : data.files.length === 0
          ? <p className="changes-empty">No differences from {data.base ?? 'the last commit'} yet. Changes the session makes appear here.</p>
          : <PreviewFileList files={data.files} scope={sessionId} onSelect={(file) => onOpen(file.path)} />}
        {data.truncated && <p className="changes-empty">Showing the first {data.files.length} files.</p>}
      </div>
    </div>
  );
}
