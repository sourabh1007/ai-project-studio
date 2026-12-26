/**
 * App-wide notification queue. Any code can `notify()`; the single <Toaster>
 * renders the queue, runs the per-toast timers (paused while hovered/focused)
 * and animates entrances and exits. Framework-free so API wrappers and stores
 * can publish without React, and read via `useSyncExternalStore`.
 *
 * Lifecycle: notify → visible → dismissToast (auto-expiry, close button, or
 * overflow) marks it `leaving` → the Toaster removes it with removeToast once
 * its exit animation has played. Toasts never vanish without an exit.
 *
 * Every `notify()` is also recorded in the notification centre
 * (notification-center.ts) and routed by severity, category and the user's
 * notification preferences: toasts are a preview of the centre, and the desktop
 * shell may also show a native notification or flash the taskbar.
 */

import {
  activateNotification, hasNotificationAction, recordNotification, type NotificationTarget,
} from './notification-center.js';
import {
  getNotificationPreferences, routeNotification, type NotificationCategory, type NotificationSeverity, type RouteContext,
} from './notification-preferences.js';
import { hasDesktopNotifications, isAppInBackground, requestAttention, showOsNotification } from './notification-os.js';

export type ToastKind = 'success' | 'info' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onSelect: () => void;
}

export interface ToastInput {
  kind: ToastKind;
  title: string;
  message?: string | null;
  /** Shorthand for `severity: 'critical'`: the toast stays until handled. */
  critical?: boolean;
  /** Overrides auto-dismiss: a duration in ms, or null to stay until dismissed. */
  durationMs?: number | null;
  /** Toasts with the same key merge (count + restarted timer). Defaults to kind/title/message. */
  key?: string;
  /** Runtime action (lost on reload); prefer `target` for navigation. */
  action?: ToastAction;
  /** Defaults to `errors` for error toasts, otherwise `system`. */
  category?: NotificationCategory;
  /**
   * Routing (see notification-preferences.ts). Defaults: `critical` when
   * `critical` is set; `actionable` with an action/target or for errors and
   * warnings; otherwise `info` (centre only unless `toast: true`).
   */
  severity?: NotificationSeverity;
  /** Also show an `info` notification as a toast. */
  toast?: boolean;
  /** Where it came from, shown in the centre ("Review Board · PR #12"). */
  source?: string;
  /** Serializable action that survives reloads and OS notification clicks. */
  target?: NotificationTarget;
  /** Button label for `target` (default "Open"). */
  actionLabel?: string;
  /** Merge repeats within a short window under `groupTitle(count)`. Uses `key` as the group. */
  groupTitle?: (count: number) => string;
  /** The user is needed (e.g. a console waits for input): flash the taskbar. */
  attention?: boolean;
  /** False for transient progress toasts that should not enter the centre or be routed. */
  record?: boolean;
  /** A user-requested test notification: shown natively even while focused. */
  test?: boolean;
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
 * Default visibility per kind. Ordinary notifications leave on their own —
 * errors included — so the app never accumulates banners; timers pause while a
 * toast is hovered or focused. Critical notifications and an explicit
 * `durationMs: null` (live progress replaced on completion) stay until handled.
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

/** The live inputs routing uses right now. */
export function notificationRouteContext(): RouteContext {
  return {
    prefs: getNotificationPreferences(), background: isAppInBackground(), desktop: hasDesktopNotifications(), now: new Date(),
  };
}

/** The severity a notification gets when the caller does not set one. */
export function notificationSeverity(input: Pick<ToastInput, 'severity' | 'critical' | 'action' | 'target' | 'kind'>): NotificationSeverity {
  if (input.severity) return input.severity;
  if (input.critical) return 'critical';
  return input.action || input.target || input.kind === 'error' || input.kind === 'warning' ? 'actionable' : 'info';
}

/**
 * Records a notification in the centre and routes it to a toast, a native
 * notification and taskbar attention. Returns the toast id, or '' when routing
 * kept it out of the toast stack (it is still in the centre).
 */
export function notify(input: ToastInput): string {
  const message = input.message?.trim() || null;
  const key = input.key ?? `${input.kind}\u0000${input.title}\u0000${message ?? ''}`;
  if (input.record === false) return showToast(input, key, input.title, message, toastDuration(input), input.action);
  const severity = notificationSeverity(input);
  const category = input.category ?? (input.kind === 'error' ? 'errors' : 'system');
  const context = notificationRouteContext();
  const route = routeNotification({ severity, category, toast: input.toast, attention: input.attention, test: input.test }, context);
  const entry = recordNotification({
    key, kind: input.kind, category, severity, title: input.title, message, source: input.source ?? null,
    actionLabel: input.action?.label ?? (input.target ? input.actionLabel ?? 'Open' : null), target: input.target ?? null,
    onSelect: input.action?.onSelect, groupTitle: input.groupTitle, announce: !route.toast,
  });
  if (route.os) void showOsNotification(entry, { onlyWhenBackground: context.prefs.onlyInBackground && !input.test });
  if (route.attention) requestAttention(severity === 'critical');
  if (!route.toast) return '';
  const action = entry.actionLabel && hasNotificationAction(entry)
    ? { label: entry.actionLabel, onSelect: () => { activateNotification(entry.id); } } : undefined;
  return showToast(input, key, entry.title, message, route.sticky ? null : toastDuration(input), action);
}

/** Shows a toast, or refreshes an identical visible one; returns its id. */
function showToast(input: ToastInput, key: string, title: string, message: string | null,
  durationMs: number | null, action: ToastAction | undefined): string {
  const existing = toasts.find((toast) => toast.key === key && !toast.leaving);
  if (existing) {
    emit(toasts.map((toast) => toast === existing ? {
      ...toast, kind: input.kind, title, message, durationMs, action,
      count: toast.count + 1, revision: toast.revision + 1,
    } : toast));
    return existing.id;
  }
  const toast: Toast = {
    id: `toast-${nextId++}`, key, kind: input.kind, title, message, durationMs,
    ...(action ? { action } : {}), count: 1, revision: 0, leaving: false,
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
