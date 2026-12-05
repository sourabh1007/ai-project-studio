import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { Spinner } from '../../components/loading.js';
import { CodeBlockIcon, FolderIcon, PopOutIcon, PreviewIcon, RefreshIcon } from '../../components/icons.js';
import { desktopBridge } from '../../lib/desktop-bridge.js';
import { previewDataUrl, previewKind, sameContent } from '../../lib/file-preview.js';
import type { PreviewFileContent, Session } from '../../lib/types.js';
import { RenderedPreview } from './preview-view.js';
import { errorText } from './use-working-changes.js';
import { fileTabLabel, type FileTabMode } from './workspace-tabs.js';
import './changes.css';

/** How often an open file is re-read so edits the session makes show up live. */
export const FILE_REFRESH_MS = 2_000;

function SourceView({ sessionId, path, revision, actions }: {
  sessionId: string; path: string; revision: number; actions: React.ReactNode;
}) {
  const api = useApi();
  const [state, setState] = useState<{ content: PreviewFileContent | null; error: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.getSessionFileContent(sessionId, path).then(
      (content) => { if (!cancelled) setState((previous) => (previous?.content && !previous.error && sameContent(previous.content, content)
        ? previous : { content, error: null })); },
      (cause) => { if (!cancelled) setState((previous) => ({ content: previous?.content ?? null, error: errorText(cause) })); },
    );
    return () => { cancelled = true; };
  }, [api, sessionId, path, revision]);
  if (!state) return <div className="changes-diff-empty"><Spinner size={16} label="Loading file" /></div>;
  const { content } = state;
  return (
    <div className="changes-diff-panel rendered-preview">
      <div className="changes-diff-toolbar">
        <span className="changes-diff-title"><strong>{fileTabLabel(path)}</strong><span className="changes-dir">Source</span></span>
        {actions}
      </div>
      {state.error && <p role="alert" className="changes-error">{content ? `Showing the last copy: ${state.error}` : state.error}</p>}
      <div className="changes-diff-scroll rendered-preview-scroll">
        {content && !content.exists && <p className="changes-empty">This file does not exist (yet). It appears here as soon as it is written.</p>}
        {content?.tooLarge && <p className="changes-empty">This file is too large to show here.</p>}
        {content?.exists && !content.tooLarge && (content.encoding === 'base64'
          ? <img className="rendered-image" alt={`Preview of ${fileTabLabel(path)}`} src={previewDataUrl(path, content.content)} />
          : <pre className="session-file-source">{content.content}</pre>)}
      </div>
    </div>
  );
}

/**
 * A file a session made or is editing — a presentation, a report, an image —
 * shown beside the console and re-read every few seconds so it updates in real
 * time. Rendered files can switch to their source, and the view can be torn
 * out into its own window.
 */
export function SessionFileView({ session, path, mode, liveSignal = 0, onModeChange, onPopOut }: {
  session: Session;
  path: string;
  mode?: FileTabMode;
  liveSignal?: number;
  onModeChange?: (mode: FileTabMode) => void;
  onPopOut?: () => void;
}) {
  const api = useApi();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), FILE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const revision = tick + liveSignal;
  const kind = previewKind(path);
  const shown: FileTabMode = kind && mode !== 'source' ? 'preview' : 'source';
  const load = useCallback((sessionId: string, file: string) => api.getSessionFileContent(sessionId, file), [api]);
  const canReveal = Boolean(desktopBridge()?.revealFile);
  const actions = (
    <span className="session-file-actions" role="toolbar" aria-label="File actions">
      {kind && onModeChange && (
        <button type="button" className="session-file-btn" onClick={() => onModeChange(shown === 'preview' ? 'source' : 'preview')}
          title={shown === 'preview' ? 'Show the source' : 'Show the rendered preview'}>
          {shown === 'preview' ? <CodeBlockIcon size={13} /> : <PreviewIcon size={13} />}
          <span>{shown === 'preview' ? 'Source' : 'Preview'}</span>
        </button>
      )}
      <button type="button" className="session-file-btn is-icon" aria-label="Reload file" title="Reload now" onClick={() => setTick((value) => value + 1)}>
        <RefreshIcon size={13} />
      </button>
      {canReveal && (
        <button type="button" className="session-file-btn" title="Show in the file manager" onClick={() => desktopBridge()?.revealFile?.(path)}>
          <FolderIcon size={13} /><span>Reveal</span>
        </button>
      )}
      {onPopOut && (
        <button type="button" className="session-file-btn is-icon" aria-label="Open in a new window" title="Open in its own window" onClick={onPopOut}>
          <PopOutIcon size={13} />
        </button>
      )}
    </span>
  );
  return (
    <div className="session-file-view">
      {shown === 'preview' && kind
        ? <RenderedPreview sessionId={session.id} path={path} kind={kind} revision={revision} load={load} actions={actions} allowScripts />
        : <SourceView sessionId={session.id} path={path} revision={revision} actions={actions} />}
    </div>
  );
}
