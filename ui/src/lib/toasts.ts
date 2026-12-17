/**
 * App-wide notification queue. Any code can `notify()`; the single <Toaster>
 * renders the queue, runs the per-toast timers (paused while hovered/focused)
 * and animates entrances and exits. Framework-free so API wrappers and stores
 * can publish without React, and read via `useSyncExternalStore`.
 *
 * Lifecycle: notify → visible → dismissToast (auto-expiry, close button, or
 * overflow) marks it `leaving` → the Toaster removes it with removeToast once
 * its exit animation has played. Toasts never vanish without an exit.
 */

export type ToastKind = 'success' | 'info' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onSelect: () => void;
}

export interface ToastInput {
  kind: ToastKind;
  title: string;
  message?: string | null;
  /** Marks a high-priority error; it still leaves after its duration (hover pauses it). */
  critical?: boolean;
  /** Overrides auto-dismiss: a duration in ms, or null to stay until dismissed. */
  durationMs?: number | null;
  /** Toasts with the same key merge (count + restarted timer). Defaults to kind/title/message. */
  key?: string;
  action?: ToastAction;
}

export interface Toast {
  id: string;
  key: string;
  kind: ToastKind;
  title: string;
  message: string | null;
  /** Auto-dismiss delay; null stays until dismissed. */
  durationMs: number | null;
  action?: ToastAction;
  /** How many identical notifications this toast represents. */
  count: number;
  /** Increments when a duplicate arrives, restarting the timer and progress bar. */
  revision: number;
  /** Exit animation in progress; no longer counts as visible. */
  leaving: boolean;
}

/**
 * Default visibility per kind. Every notification leaves on its own — errors
 * included — so the app never accumulates banners; timers pause while a toast
 * is hovered or focused. Only an explicit `durationMs: null` (live progress
 * that is replaced on completion) stays until dismissed.
 */
export const TOAST_DURATIONS: Record<ToastKind, number> = {
  success: 3000,
  info: 4000,
  warning: 10_000,
  error: 10_000,
};

/** Toasts shown at once; older ones gracefully leave to make room. */
export const MAX_VISIBLE_TOASTS = 4;
const MIN_DURATION_MS = 1000;
/** Bound on retained leaving toasts if no Toaster is mounted to remove them. */
const MAX_RETAINED = MAX_VISIBLE_TOASTS * 3;

type Listener = () => void;
const listeners = new Set<Listener>();
let toasts: readonly Toast[] = [];
let nextId = 1;

export function toastDuration(input: Pick<ToastInput, 'kind' | 'critical' | 'durationMs' | 'action'>): number | null {
  if (input.durationMs !== undefined) {
    return input.durationMs === null ? null : Math.max(MIN_DURATION_MS, input.durationMs);
  }
  return TOAST_DURATIONS[input.kind];
}

function emit(next: readonly Toast[]): void {
  toasts = next;
  for (const listener of listeners) listener();
}

function markLeaving(list: Toast[], id: string): void {
  const index = list.findIndex((toast) => toast.id === id);
  list[index] = { ...list[index]!, leaving: true };
}

/** Shows a toast, or refreshes an identical visible one; returns its id. */
export function notify(input: ToastInput): string {
  const message = input.message?.trim() || null;
  const key = input.key ?? `${input.kind}\u0000${input.title}\u0000${message ?? ''}`;
  const durationMs = toastDuration(input);
  const existing = toasts.find((toast) => toast.key === key && !toast.leaving);
  if (existing) {
    emit(toasts.map((toast) => toast === existing ? {
      ...toast, kind: input.kind, title: input.title, message, durationMs, action: input.action,
      count: toast.count + 1, revision: toast.revision + 1,
    } : toast));
    return existing.id;
  }
  const toast: Toast = {
    id: `toast-${nextId++}`, key, kind: input.kind, title: input.title, message, durationMs,
    ...(input.action ? { action: input.action } : {}), count: 1, revision: 0, leaving: false,
  };
  const next = [...toasts, toast];
  let active = next.filter((entry) => !entry.leaving);
  while (active.length > MAX_VISIBLE_TOASTS) {
    // Make room by retiring the oldest auto-dismissing toast; sticky ones only
    // give way when every visible toast is sticky.
    const victim = active.find((entry) => entry.durationMs !== null) ?? active[0]!;
    markLeaving(next, victim.id);
    active = next.filter((entry) => !entry.leaving);
  }
  while (next.length > MAX_RETAINED) {
    next.splice(next.findIndex((entry) => entry.leaving), 1);
  }
  emit(next);
  return toast.id;
}

/** Starts a toast's exit; the Toaster removes it after the animation. */
export function dismissToast(id: string): void {
  const toast = toasts.find((entry) => entry.id === id);
  if (!toast || toast.leaving) return;
  const next = [...toasts];
  markLeaving(next, id);
  emit(next);
}

/** Drops a toast once its exit animation has finished. */
export function removeToast(id: string): void {
  if (!toasts.some((toast) => toast.id === id)) return;
  emit(toasts.filter((toast) => toast.id !== id));
}

/** Removes every toast immediately (sign-out, tests). */
export function clearToasts(): void {
  if (toasts.length) emit([]);
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Current queue, oldest first (stable reference until it changes). */
export function getToasts(): readonly Toast[] {
  return toasts;
}
