import {
  useEffect, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedPresence } from '../hooks/use-motion.js';
import { usePersistentState } from '../hooks/use-persistent-state.js';
import { dismissToast, getToasts, removeToast, subscribeToasts, type Toast, type ToastKind } from '../lib/toasts.js';
import { CheckIcon, ChevronIcon, CloseIcon, DragHandleIcon, InfoIcon, LocateIcon, WarningIcon } from './icons.js';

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

export interface ToasterOffset {
  x: number;
  y: number;
}

export const TOASTER_OFFSET_KEY = 'studio.toaster.offset';
export const TOASTER_COLLAPSED_KEY = 'studio.toaster.collapsed';
const ORIGIN: ToasterOffset = { x: 0, y: 0 };
const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;
const DIRECTIONS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const isOffset = (value: unknown): value is ToasterOffset =>
  typeof value === 'object' && value !== null
  && Number.isFinite((value as ToasterOffset).x) && Number.isFinite((value as ToasterOffset).y);
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

/**
 * Clamps a requested offset so the stack — measured as `rect` while it sits at
 * `current` — stays inside the viewport. A stack larger than the viewport pins
 * to its top-left edge.
 */
export function clampToasterOffset(next: ToasterOffset, current: ToasterOffset, rect: Box,
  viewport: { width: number; height: number }): ToasterOffset {
  const axis = (value: number, now: number, start: number, end: number, size: number) =>
    Math.round(Math.max(now - start, Math.min(value, now + size - end)));
  return {
    x: axis(next.x, current.x, rect.left, rect.right, viewport.width),
    y: axis(next.y, current.y, rect.top, rect.bottom, viewport.height),
  };
}

/**
 * Renders the app-wide toast queue (lib/toasts.ts). Mounted once; placement
 * follows the Notifications appearance preference via `data-toast-placement`.
 * The region never blocks clicks outside the toasts themselves. A small bar
 * above the stack moves it (drag, or arrow keys; Home resets) within the
 * viewport and collapses it out of the way; both choices persist.
 */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  const hidden = useDocumentHidden();
  const [offset, setOffset] = usePersistentState<ToasterOffset>(TOASTER_OFFSET_KEY, ORIGIN, { validate: isOffset });
  const [collapsed, setCollapsed] = usePersistentState<boolean>(TOASTER_COLLAPSED_KEY, false, { validate: isBoolean });
  const [dragging, setDragging] = useState(false);
  const region = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const stopDrag = useRef<(() => void) | null>(null);

  useEffect(() => {
    list.current!.toggleAttribute('inert', collapsed);
  }, [collapsed]);
  useEffect(() => () => stopDrag.current?.(), []);

  // A saved position can fall off-screen after the window shrinks, the display
  // changes or the anchor corner moves; pull the stack back so its controls
  // always stay reachable.
  const setOffsetRef = useRef(setOffset);
  setOffsetRef.current = setOffset;
  useEffect(() => {
    const keepVisible = () => {
      const current = offsetRef.current;
      if (current.x === 0 && current.y === 0) return;
      const next = clampToasterOffset(current, current, region.current!.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight });
      if (next.x !== current.x || next.y !== current.y) setOffsetRef.current(next);
    };
    keepVisible();
    window.addEventListener('resize', keepVisible);
    const placement = new MutationObserver(keepVisible);
    placement.observe(document.documentElement, { attributes: true, attributeFilter: ['data-toast-placement'] });
    return () => {
      window.removeEventListener('resize', keepVisible);
      placement.disconnect();
    };
  }, []);

  const moveTo = (next: ToasterOffset) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    setOffset(clampToasterOffset(next, offsetRef.current, region.current!.getBoundingClientRect(), viewport));
  };

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const origin = { x: event.clientX, y: event.clientY };
    const start = offsetRef.current;
    const move = (moveEvent: PointerEvent) => {
      moveTo({ x: start.x + moveEvent.clientX - origin.x, y: start.y + moveEvent.clientY - origin.y });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      stopDrag.current = null;
      setDragging(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    stopDrag.current = end;
    setDragging(true);
  };

  const onHandleKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Home') {
      event.preventDefault();
      setOffset(ORIGIN);
      return;
    }
    const direction = DIRECTIONS[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    moveTo({ x: offsetRef.current.x + direction[0] * step, y: offsetRef.current.y + direction[1] * step });
  };

  const visible = toasts.filter((toast) => !toast.leaving).length;
  const moved = offset.x !== 0 || offset.y !== 0;
  const toggleLabel = collapsed ? 'Expand notifications' : 'Collapse notifications';
  return createPortal(
    <section ref={region}
      className={`toaster${collapsed ? ' is-collapsed' : ''}${dragging ? ' is-dragging' : ''}`}
      aria-label="Notifications"
      style={moved ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined}>
      {toasts.length > 0 && (
        <div className="toaster-bar" role="group" aria-label="Notification controls">
          <button type="button" className="toaster-handle" aria-label="Move notifications"
            title="Drag to move · Arrow keys nudge (Shift for more) · Home resets"
            onPointerDown={startDrag} onKeyDown={onHandleKey}>
            <DragHandleIcon size={13} />
            <span className="toaster-bar-label">Notifications</span>
          </button>
          <span className="toaster-bar-count" aria-live="polite">
            {visible}<span className="sr-only">{collapsed ? ' hidden notifications' : ' notifications'}</span>
          </span>
          {moved && (
            <button type="button" className="toaster-bar-button" aria-label="Reset notification position"
              title="Reset position" onClick={() => setOffset(ORIGIN)}>
              <LocateIcon size={13} />
            </button>
          )}
          <button type="button" className="toaster-bar-button" aria-expanded={!collapsed} aria-label={toggleLabel}
            title={toggleLabel} onClick={() => setCollapsed((value) => !value)}>
            <ChevronIcon size={13} open={!collapsed} />
          </button>
        </div>
      )}
      <div ref={list} className="toaster-list">
        {toasts.map((toast) => <ToastView key={toast.id} toast={toast} pageHidden={hidden} />)}
      </div>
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
