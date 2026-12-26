import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hasDesktopNotifications, isAppInBackground, notificationsBridge, onOsNotificationActivated, requestAttention, setBadgeCount,
  setTaskbarProgress, showOsNotification,
} from './notification-os.js';
import type { NotificationEntry } from './notification-center.js';

const entry: NotificationEntry = {
  id: 'n-1', key: 'k', kind: 'error', category: 'errors', severity: 'critical', title: 'Failed', message: 'Why', source: 'Src',
  createdAt: 1, read: false, count: 1, actionLabel: null, target: null,
};

function setBridge(notifications: unknown): void {
  (globalThis as { desktop?: unknown }).desktop = { notifications };
}

afterEach(() => {
  delete (globalThis as { desktop?: unknown }).desktop;
  vi.restoreAllMocks();
});

describe('notification OS bridge', () => {
  it('is a no-op without the desktop bridge', async () => {
    expect(notificationsBridge()).toBeUndefined();
    expect(hasDesktopNotifications()).toBe(false);
    expect(await showOsNotification(entry, { onlyWhenBackground: true })).toBe(false);
    requestAttention(true);
    setBadgeCount(2);
    setTaskbarProgress(0.5);
    expect(onOsNotificationActivated(vi.fn())()).toBeUndefined();
    setBridge('not an object');
    expect(notificationsBridge()).toBeUndefined();
    setBridge({});
    expect(hasDesktopNotifications()).toBe(false);
  });

  it('shows notifications with the message and source as the body', async () => {
    const show = vi.fn().mockResolvedValueOnce({ shown: true }).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('x'));
    setBridge({ show });
    expect(hasDesktopNotifications()).toBe(true);
    expect(await showOsNotification(entry, { onlyWhenBackground: false })).toBe(true);
    expect(show).toHaveBeenCalledWith({ id: 'n-1', title: 'Failed', body: 'Why\nSrc', critical: true, onlyWhenBackground: false });
    expect(await showOsNotification({ ...entry, message: null, source: null, severity: 'info' }, { onlyWhenBackground: true })).toBe(false);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body: '', critical: false }));
    expect(await showOsNotification(entry, { onlyWhenBackground: true })).toBe(false);
  });

  it('forwards badge, attention and clamped progress', () => {
    const bridge = { setBadgeCount: vi.fn(), requestAttention: vi.fn(), setProgress: vi.fn() };
    setBridge(bridge);
    setBadgeCount(2.7);
    setBadgeCount(-3);
    requestAttention(false);
    setTaskbarProgress(1.5);
    setTaskbarProgress(-1);
    setTaskbarProgress(Number.NaN);
    setTaskbarProgress(null);
    expect(bridge.setBadgeCount.mock.calls).toEqual([[2], [0]]);
    expect(bridge.requestAttention).toHaveBeenCalledWith({ critical: false });
    expect(bridge.setProgress.mock.calls).toEqual([[1], [0], [null], [null]]);
  });

  it('reports activated entry ids and ignores malformed payloads', () => {
    let emit: (payload: unknown) => void = () => undefined;
    const stop = vi.fn();
    setBridge({ onActivate: (cb: (payload: unknown) => void) => { emit = cb; return stop; } });
    const activated = vi.fn();
    const unsubscribe = onOsNotificationActivated(activated);
    emit({ id: 'n-1' });
    emit({ id: 5 });
    emit(null);
    expect(activated.mock.calls).toEqual([['n-1']]);
    unsubscribe();
    expect(stop).toHaveBeenCalled();
  });

  it('treats hidden or unfocused windows as in the background', () => {
    const doc = { visibilityState: 'visible', hasFocus: () => true } as unknown as Document;
    expect(isAppInBackground(doc)).toBe(false);
    expect(isAppInBackground({ ...doc, hasFocus: () => false } as Document)).toBe(true);
    expect(isAppInBackground({ visibilityState: 'hidden', hasFocus: () => true } as unknown as Document)).toBe(true);
    expect(typeof isAppInBackground()).toBe('boolean');
  });
});
