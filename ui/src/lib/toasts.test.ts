import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearToasts, dismissToast, getToasts, MAX_VISIBLE_TOASTS, notificationRouteContext, notificationSeverity, notify, removeToast,
  subscribeToasts, TOAST_DURATIONS, toastDuration,
} from './toasts.js';
import { getNotificationCenter, setNotificationNavigator } from './notification-center.js';
import { updateNotificationPreferences } from './notification-preferences.js';

afterEach(() => clearToasts());

describe('toastDuration', () => {
  it('uses per-kind defaults; routing (not the duration) keeps critical toasts', () => {
    expect(toastDuration({ kind: 'success' })).toBe(3000);
    expect(toastDuration({ kind: 'info' })).toBe(4000);
    expect(toastDuration({ kind: 'warning' })).toBe(10_000);
    expect(toastDuration({ kind: 'error' })).toBe(10_000);
    expect(toastDuration({ kind: 'error', critical: true })).toBe(10_000);
    expect(toastDuration({ kind: 'error', action: { label: 'Retry', onSelect: () => {} } })).toBe(10_000);
    expect(toastDuration({ kind: 'warning', critical: true })).toBe(TOAST_DURATIONS.warning);
  });

  it('honours explicit durations with a readable minimum', () => {
    expect(toastDuration({ kind: 'info', durationMs: null })).toBeNull();
    expect(toastDuration({ kind: 'info', durationMs: 200 })).toBe(1000);
    expect(toastDuration({ kind: 'error', critical: true, durationMs: 8000 })).toBe(8000);
  });
});

describe('toast queue', () => {
  it('adds toasts oldest first with trimmed messages and notifies subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    const id = notify({ kind: 'success', toast: true, title: 'Saved', message: '  ' });
    const action = { label: 'Open', onSelect: vi.fn() };
    notify({ kind: 'info', toast: true, title: 'Cloning', message: ' repo ', action });
    expect(getToasts()).toMatchObject([
      { id, kind: 'success', title: 'Saved', message: null, durationMs: 3000, count: 1, revision: 0, leaving: false },
      { kind: 'info', message: 'repo', action: { label: 'Open' } },
    ]);
    getToasts()[1]!.action!.onSelect();
    expect(action.onSelect).toHaveBeenCalledOnce();
    expect(getToasts()[0]).not.toHaveProperty('action');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    notify({ kind: 'info', toast: true, title: 'Later' });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('merges duplicates into one toast with a count and a restarted timer', () => {
    const first = notify({ kind: 'error', title: 'Saving failed', message: 'HTTP 500' });
    const again = notify({ kind: 'error', title: 'Saving failed', message: 'HTTP 500' });
    expect(again).toBe(first);
    expect(getToasts()).toHaveLength(1);
    expect(getToasts()[0]).toMatchObject({ count: 2, revision: 1 });
    notify({ kind: 'error', title: 'Saving failed', message: 'HTTP 502', key: 'save' });
    notify({ kind: 'error', title: 'Saving failed again', message: 'HTTP 503', key: 'save' });
    expect(getToasts()).toHaveLength(2);
    expect(getToasts()[1]).toMatchObject({ title: 'Saving failed again', message: 'HTTP 503', count: 2 });
    notify({ kind: 'success', toast: true, title: 'Recovered', key: 'save' });
    expect(getToasts()[1]).toMatchObject({ kind: 'success', title: 'Recovered', durationMs: 3000 });
  });

  it('starts a fresh toast once the duplicate is already leaving', () => {
    const first = notify({ kind: 'info', toast: true, title: 'Same' });
    dismissToast(first);
    const second = notify({ kind: 'info', toast: true, title: 'Same' });
    expect(second).not.toBe(first);
    expect(getToasts().map((toast) => toast.leaving)).toEqual([true, false]);
  });

  it('retires the oldest auto-dismissing toast to stay within the visible limit', () => {
    const sticky = notify({ kind: 'info', toast: true, title: 'Cloning', durationMs: null });
    const ids = Array.from({ length: MAX_VISIBLE_TOASTS }, (_, i) => notify({ kind: 'info', toast: true, title: `t${i}` }));
    const states = Object.fromEntries(getToasts().map((toast) => [toast.id, toast.leaving]));
    expect(states[sticky]).toBe(false);
    expect(states[ids[0]!]).toBe(true);
    expect(getToasts().filter((toast) => !toast.leaving)).toHaveLength(MAX_VISIBLE_TOASTS);
  });

  it('lets sticky toasts give way only when every visible toast is sticky', () => {
    const ids = Array.from({ length: MAX_VISIBLE_TOASTS + 1 }, (_, i) => notify({ kind: 'info', toast: true, title: `c${i}`, durationMs: null }));
    expect(getToasts().find((toast) => toast.id === ids[0])?.leaving).toBe(true);
  });

  it('bounds retained leaving toasts when nothing removes them', () => {
    for (let i = 0; i < 40; i += 1) notify({ kind: 'info', toast: true, title: `n${i}` });
    expect(getToasts().length).toBeLessThanOrEqual(MAX_VISIBLE_TOASTS * 3);
    expect(getToasts().filter((toast) => !toast.leaving).map((toast) => toast.title))
      .toEqual(['n36', 'n37', 'n38', 'n39']);
  });

  it('dismisses with an exit first, then removes; unknown and repeated calls are ignored', () => {
    const listener = vi.fn();
    subscribeToasts(listener);
    const id = notify({ kind: 'warning', title: 'Low disk' });
    dismissToast(id);
    dismissToast(id);
    dismissToast('missing');
    expect(getToasts()[0]?.leaving).toBe(true);
    removeToast(id);
    removeToast(id);
    expect(getToasts()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(3);
    clearToasts();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('notification routing', () => {
  afterEach(() => {
    delete (globalThis as { desktop?: unknown }).desktop;
    vi.restoreAllMocks();
  });

  it('records every notification, keeping info out of the toast stack unless asked', () => {
    expect(notificationSeverity({ kind: 'warning' })).toBe('actionable');
    expect(notificationSeverity({ kind: 'success' })).toBe('info');
    expect(notificationSeverity({ kind: 'info', critical: true })).toBe('critical');
    expect(notify({ kind: 'success', title: 'Synced', category: 'meetings' })).toBe('');
    expect(getToasts()).toEqual([]);
    expect(getNotificationCenter().entries[0]).toMatchObject({ title: 'Synced', category: 'meetings', severity: 'info' });
    expect(getNotificationCenter().announcement?.text).toBe('Synced');
    notify({ kind: 'error', title: 'Broke' });
    expect(getNotificationCenter().entries[0]).toMatchObject({ category: 'errors', severity: 'actionable' });
    expect(getToasts()).toHaveLength(1);
  });

  it('keeps critical toasts until handled and groups repeats under one title', () => {
    notify({ kind: 'error', title: 'Clone failed', critical: true, durationMs: 5000 });
    expect(getToasts()[0]).toMatchObject({ durationMs: null });
    const group = (count: number) => `${count} reviews finished`;
    notify({ kind: 'success', title: 'Review finished', key: 'review', severity: 'actionable', groupTitle: group });
    notify({ kind: 'success', title: 'Review finished', key: 'review', severity: 'actionable', groupTitle: group });
    expect(getToasts()[1]).toMatchObject({ title: '2 reviews finished', count: 2 });
    expect(getNotificationCenter().entries[0]).toMatchObject({ title: '2 reviews finished', count: 2 });
  });

  it('turns a target into a toast action through the registered navigator', () => {
    notify({ kind: 'success', title: 'No navigator', target: { kind: 'view', view: 'usage' } });
    expect(getToasts()[0]).not.toHaveProperty('action');
    const navigate = vi.fn();
    const stop = setNotificationNavigator(navigate);
    notify({ kind: 'success', title: 'Plan ready', target: { kind: 'view', view: 'planner' }, actionLabel: 'Open task' });
    notify({ kind: 'success', title: 'Default label', target: { kind: 'view', view: 'agents' } });
    expect(getToasts()[2]!.action!.label).toBe('Open');
    getToasts()[1]!.action!.onSelect();
    expect(navigate).toHaveBeenCalledWith({ kind: 'view', view: 'planner' });
    expect(getNotificationCenter().entries[1]!.read).toBe(true);
    stop();
  });

  it('skips the centre and routing for transient progress toasts', () => {
    notify({ kind: 'info', title: 'Cloning…', durationMs: null, record: false });
    expect(getToasts()[0]).toMatchObject({ durationMs: null });
    expect(getNotificationCenter().entries).toEqual([]);
  });

  it('honours category toast preferences', () => {
    updateNotificationPreferences((prefs) => ({ ...prefs, categories: { ...prefs.categories, ai: { toast: false, os: true } } }));
    expect(notify({ kind: 'warning', title: 'Console waits', category: 'ai' })).toBe('');
    expect(getNotificationCenter().entries[0]!.title).toBe('Console waits');
  });

  it('sends OS notifications and taskbar attention through the desktop bridge', async () => {
    const show = vi.fn().mockResolvedValue({ shown: true });
    const requestAttention = vi.fn();
    (globalThis as { desktop?: unknown }).desktop = { notifications: { show, requestAttention } };
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    notify({ kind: 'error', title: 'Down', critical: true, category: 'system', severity: 'critical' });
    expect(show).not.toHaveBeenCalled();
    expect(requestAttention).toHaveBeenCalledWith({ critical: true });
    notify({ kind: 'warning', title: 'Console waits', category: 'ai', attention: true });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: 'Console waits', onlyWhenBackground: true }));
    expect(requestAttention).toHaveBeenLastCalledWith({ critical: false });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    notify({ kind: 'info', title: 'Test', category: 'errors', severity: 'actionable', test: true });
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Test', onlyWhenBackground: false }));
    expect(notificationRouteContext()).toMatchObject({ background: false, desktop: true });
  });
});