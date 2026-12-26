/**
 * Renderer side of the desktop notification bridge (`window.desktop.notifications`,
 * see desktop/os-notifications.cjs): native OS notifications, the unread badge,
 * taskbar flash / dock bounce and the taskbar progress bar. Every function is a
 * no-op in a browser or an older shell without the bridge.
 */

import { desktopBridge, type DesktopNotificationsBridge } from './desktop-bridge.js';
import type { NotificationEntry } from './notification-center.js';

export function notificationsBridge(): DesktopNotificationsBridge | undefined {
  const bridge = desktopBridge()?.notifications;
  return typeof bridge === 'object' && bridge !== null ? bridge : undefined;
}

/** Whether native OS notifications can be shown from this window. */
export function hasDesktopNotifications(): boolean {
  return typeof notificationsBridge()?.show === 'function';
}

/** The window is hidden, minimized or not focused. */
export function isAppInBackground(doc: Document = document): boolean {
  return doc.visibilityState === 'hidden' || !doc.hasFocus();
}

/** Shows a native notification for an entry; resolves whether the shell showed it. */
export async function showOsNotification(entry: NotificationEntry, options: { onlyWhenBackground: boolean }): Promise<boolean> {
  const show = notificationsBridge()?.show;
  if (!show) return false;
  try {
    const result = await show({
      id: entry.id,
      title: entry.title,
      body: [entry.message, entry.source].filter(Boolean).join('\n'),
      critical: entry.severity === 'critical',
      onlyWhenBackground: options.onlyWhenBackground,
    });
    return result?.shown === true;
  } catch {
    return false;
  }
}

/** Flashes the taskbar button (Windows/Linux) or bounces the dock (macOS). */
export function requestAttention(critical: boolean): void {
  notificationsBridge()?.requestAttention?.({ critical });
}

export function setBadgeCount(count: number): void {
  notificationsBridge()?.setBadgeCount?.(Math.max(0, Math.floor(count)));
}

/** A determinate fraction in [0, 1], or null to clear the taskbar progress bar. */
export function setTaskbarProgress(fraction: number | null): void {
  const set = notificationsBridge()?.setProgress;
  if (!set) return;
  set(fraction === null || !Number.isFinite(fraction) ? null : Math.max(0, Math.min(1, fraction)));
}

/** Clicks on OS notifications; the callback receives the entry id. */
export function onOsNotificationActivated(callback: (id: string) => void): () => void {
  const subscribe = notificationsBridge()?.onActivate;
  if (!subscribe) return () => undefined;
  return subscribe((payload) => {
    if (typeof payload?.id === 'string') callback(payload.id);
  });
}
