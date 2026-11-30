import { Button } from '../../components/ui.js';
import { BranchIcon, CommitIcon, ExternalLinkIcon, PullRequestIcon, RefreshIcon } from '../../components/icons.js';
import { Spinner } from '../../components/loading.js';
import { CHANGE_KIND, countLabel, splitPath } from '../../lib/working-changes.js';
import type { PreviewCommit, PreviewFile, PullRequestPreview } from '../../lib/types.js';
import { openExternal } from './changes-panel.js';
import { usePullRequestPreview } from './use-working-changes.js';
import './changes.css';

/** Source → target branch, totals, and a link to the hosted compare page. */
export function PreviewSummary({ data }: { data: PullRequestPreview }) {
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
        {countLabel(data.commitCount, 'commit')} · {countLabel(data.files.length, 'file')} ·{' '}
        <span className="changes-stat"><span className="is-add">+{data.additions}</span> <span className="is-del">−{data.deletions}</span></span>
      </p>
      {uncommitted > 0 && <p className="preview-note">Includes {countLabel(uncommitted, 'file')} with edits not committed yet.</p>}
      {!data.base && <p className="preview-note">No target branch (main or master) was found, so this shows changes since the last commit.</p>}
    </div>
  );
}

/** Files the pull request would change, with uncommitted edits marked. */
export function PreviewFileList({ files, selectedPath, onSelect }: {
  files: PreviewFile[];
  selectedPath?: string | null;
  onSelect: (file: PreviewFile) => void;
}) {
  return (
    <ul className="changes-list" aria-label="Files in the pull request">
      {files.map((file) => {
        const { name, dir } = splitPath(file.path);
        const kind = CHANGE_KIND[file.kind];
        return (
          <li key={file.path} className={`changes-row${file.path === selectedPath ? ' is-selected' : ''}`} data-kind={file.kind}>
            <button type="button" className="changes-row-main" onClick={() => onSelect(file)} title={`${kind.label}: ${file.path}`}
              aria-current={file.path === selectedPath || undefined}>
              <span className="changes-kind" aria-hidden="true">{kind.letter}</span>
              <span className="sr-only">{kind.label}: </span>
              <span className="changes-name">{name}</span>
              {dir && <span className="changes-dir">{dir}</span>}
              {file.uncommitted && <><span className="preview-uncommitted" title="Has edits not committed yet" aria-hidden="true" /><span className="sr-only">, not committed yet</span></>}
              {file.additions !== null && <span className="changes-stat"><span className="is-add">+{file.additions}</span> <span className="is-del">−{file.deletions}</span></span>}
              {file.binary && <span className="changes-stat">binary</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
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
export function PreviewPane({ sessionId, active, onOpen }: {
  sessionId: string;
  active: boolean;
  onOpen: (path: string | null) => void;
}) {
  const preview = usePullRequestPreview(sessionId, { active });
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
  const data = preview.data;
  return (
    <div className="changes-pane">
      <div className="changes-toolbar">
        <PreviewSummary data={data} />
        <button type="button" className="changes-icon-btn" aria-label="Open the PR preview tab" title="Open the full PR preview" onClick={() => onOpen(null)}><PullRequestIcon size={14} /></button>
        <button type="button" className="changes-icon-btn" aria-label="Refresh PR preview" title="Refresh" onClick={preview.refresh}><RefreshIcon size={13} /></button>
      </div>
      {preview.error && <p role="alert" className="changes-error">Showing the last result: {preview.error}</p>}
      <PreviewCommits commits={data.commits} total={data.commitCount} />
      <div className="changes-scroll">
        {data.files.length === 0
          ? <p className="changes-empty">No differences from {data.base ?? 'the last commit'} yet. Changes the session makes appear here.</p>
          : <PreviewFileList files={data.files} onSelect={(file) => onOpen(file.path)} />}
        {data.truncated && <p className="changes-empty">Showing the first {data.files.length} files.</p>}
      </div>
    </div>
  );
}
