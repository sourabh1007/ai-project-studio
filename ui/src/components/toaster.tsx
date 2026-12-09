import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedPresence } from '../hooks/use-motion.js';
import { dismissToast, getToasts, removeToast, subscribeToasts, type Toast, type ToastKind } from '../lib/toasts.js';
import { CheckIcon, CloseIcon, InfoIcon, WarningIcon } from './icons.js';

const ICONS: Record<ToastKind, () => ReactElement> = {
  success: () => <CheckIcon size={13} />,
  info: () => <InfoIcon size={13} />,
  warning: () => <WarningIcon size={13} />,
  error: () => <CloseIcon size={12} />,
};

function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return hidden;
}

/**
 * Renders the app-wide toast queue (lib/toasts.ts). Mounted once; placement
 * follows the Notifications appearance preference via `data-toast-placement`.
 * The region never blocks clicks outside the toasts themselves.
 */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  const hidden = useDocumentHidden();
  return createPortal(
    <section className="toaster" aria-label="Notifications">
      {toasts.map((toast) => <ToastView key={toast.id} toast={toast} pageHidden={hidden} />)}
    </section>,
    document.body,
  );
}

function ToastView({ toast, pageHidden }: { toast: Toast; pageHidden: boolean }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused || pageHidden;
  const remaining = useRef(toast.durationMs);
  const revision = useRef(toast.revision);
  if (revision.current !== toast.revision) {
    // A duplicate arrived: show it for a full duration again.
    revision.current = toast.revision;
    remaining.current = toast.durationMs;
  }
  useEffect(() => {
    if (toast.leaving || paused || remaining.current === null) return undefined;
    const started = performance.now();
    const runRevision = toast.revision;
    const timer = window.setTimeout(() => dismissToast(toast.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      // Pausing keeps the unused time; a restart has already reset it.
      if (revision.current === runRevision && remaining.current !== null) {
        remaining.current = Math.max(0, remaining.current - (performance.now() - started));
      }
    };
  }, [toast.id, toast.leaving, toast.revision, paused]);
  const presence = useAnimatedPresence(!toast.leaving, '--motion-toast-exit', () => removeToast(toast.id));
  const urgent = toast.kind === 'error' || toast.kind === 'warning';
  return (
    <div className={`toast-slot${presence.exiting ? ' is-exiting' : ''}`}>
      <div className="toast-slot-inner">
        <div
          className={`toast toast-${toast.kind}${paused ? ' is-paused' : ''}`}
          role={urgent ? 'alert' : 'status'}
          aria-live={urgent ? 'assertive' : 'polite'}
          aria-atomic="true"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              dismissToast(toast.id);
            }
          }}
        >
          <span className="toast-icon" aria-hidden="true">{ICONS[toast.kind]()}</span>
          <div className="toast-body">
            <p className="toast-title">
              {toast.title}
              {toast.count > 1 && <span className="toast-count" aria-label={`${toast.count} times`}>×{toast.count}</span>}
            </p>
            {toast.message && <p className="toast-message">{toast.message}</p>}
            {toast.action && (
              <button type="button" className="toast-action" onClick={() => {
                toast.action!.onSelect();
                dismissToast(toast.id);
              }}>{toast.action.label}</button>
            )}
          </div>
          <button type="button" className="toast-close" aria-label="Dismiss notification" title="Dismiss"
            onClick={() => dismissToast(toast.id)}>
            <CloseIcon size={12} />
          </button>
          {toast.durationMs !== null && (
            <span key={toast.revision} className="toast-progress" aria-hidden="true"
              style={{ animationDuration: `${toast.durationMs}ms` }} />
          )}
        </div>
      </div>
    </div>
  );
}
