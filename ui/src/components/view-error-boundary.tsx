import { useState, type ReactNode } from 'react';
import { ErrorBoundary } from './error-boundary.js';
import { classifyError } from '../lib/error-model.js';
import { notify } from '../lib/toasts.js';
import { copyText } from '../hooks/clipboard-write.js';

function errorDetails(label: string, error: Error): string {
  return [`View: ${label}`, `${error.name}: ${error.message}`, error.stack ?? ''].filter(Boolean).join('\n');
}

function ViewErrorPanel({ label, error, reset, reloadPage }: {
  label: string;
  error: Error;
  reset: () => void;
  reloadPage: () => void;
}) {
  const [copied, setCopied] = useState(false);
  // A stale lazy chunk keeps failing until the page reloads, so retrying the view would not help.
  const staleAssets = classifyError(error).category === 'asset-load';
  return (
    <div className="error-boundary view-error-boundary" role="alert">
      <h3>This view hit an error</h3>
      <p>{label} stopped rendering. The rest of the app keeps working.</p>
      <p className="error-boundary-message">{error.message}</p>
      <div className="view-error-actions">
        <button type="button" className="error-boundary-retry" onClick={staleAssets ? reloadPage : reset}>
          {staleAssets ? 'Reload app' : 'Reload view'}
        </button>
        <button type="button" className="error-boundary-retry" onClick={() => {
          void copyText(errorDetails(label, error)).then((result) => setCopied(result.ok));
        }}>
          {copied ? 'Copied' : 'Copy details'}
        </button>
      </div>
    </div>
  );
}

/**
 * Contains a render crash to one top-level view or agent tab: the view shows
 * a recovery panel (Reload view / Copy details) and an error notification is
 * raised, instead of the whole app going blank. Reload view remounts the view.
 */
export function ViewErrorBoundary({ label, children, reloadPage = () => window.location.reload() }: {
  label: string;
  children: ReactNode;
  reloadPage?: () => void;
}) {
  return (
    <ErrorBoundary
      label={label}
      onError={(error) => notify({
        kind: 'error',
        title: `${label} hit an error`,
        message: error.message,
        key: `view-error:${label}`,
        source: label,
      })}
      fallback={(error, reset) => <ViewErrorPanel label={label} error={error} reset={reset} reloadPage={reloadPage} />}
    >
      {children}
    </ErrorBoundary>
  );
}
