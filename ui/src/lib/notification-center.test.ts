import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GROUP_WINDOW_MS, MAX_NOTIFICATIONS, NOTIFICATION_HISTORY_KEY, activateNotification, clearNotifications, dismissNotification,
  getNotificationCenter, hasNotificationAction, markAllNotificationsRead, markNotificationRead, parseNotificationHistory,
  recordNotification, requestNotificationCenter, resetNotificationCenterForTests, setNotificationNavigator,
  subscribeNotificationCenter, type NotificationEntry, type RecordInput,
} from './notification-center.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetNotificationCenterForTests();
});

const base: RecordInput = { key: 'k', kind: 'info', category: 'system', severity: 'info', title: 'Hello', message: null, now: 1_000 };
const entry = (overrides: Partial<NotificationEntry> = {}): NotificationEntry => ({
  id: 'n-1', key: 'k', kind: 'info', category: 'system', severity: 'info', title: 'T', message: null, source: null,
  createdAt: 1, read: false, count: 1, actionLabel: null, target: null, ...overrides,
});

describe('parseNotificationHistory', () => {
  it('accepts only the current version with valid, unique entries, newest first', () => {
    expect(parseNotificationHistory(null)).toEqual([]);
    expect(parseNotificationHistory({ version: 2, entries: [] })).toEqual([]);
    expect(parseNotificationHistory({ version: 1, entries: 'x' })).toEqual([]);
    const valid = [
      entry({ id: 'a', createdAt: 1 }),
      entry({ id: 'b', createdAt: 3, target: { kind: 'view', view: 'planner', section: 'meetings' }, actionLabel: 'Open' }),
      entry({ id: 'c', createdAt: 2, target: { kind: 'agent', featureId: 'f', agentId: 'review-board' } }),
      entry({ id: 'd', createdAt: 4, target: { kind: 'agent', featureId: 'f', agentId: 'new-task', attachmentId: 'x' } }),
      entry({ id: 'e', createdAt: 5, target: { kind: 'session', sessionId: 's' }, message: 'm', source: 'src' }),
      entry({ id: 'f', createdAt: 6, target: { kind: 'view', view: 'settings' } }),
    ];
    const invalid = [
      null, 'x', entry({ id: 'a' }), entry({ id: 'bad id' }), entry({ id: 'g', kind: 'odd' as never }),
      entry({ id: 'h', category: 'nope' as never }), entry({ id: 'i', severity: 'nope' as never }), entry({ id: 'j', title: '' }),
      entry({ id: 'k', message: 5 as never }), entry({ id: 'l', source: 'x'.repeat(201) }), entry({ id: 'm', createdAt: Number.NaN }),
      entry({ id: 'n', read: 'no' as never }), entry({ id: 'o', count: 0 }), entry({ id: 'p', actionLabel: 'x'.repeat(61) }),
      entry({ id: 'q', target: { kind: 'view', view: 'elsewhere' } as never }),
      entry({ id: 'r', target: { kind: 'view', view: 'usage', section: 'bad section' } as never }),
      entry({ id: 's', target: { kind: 'agent', featureId: 'f', agentId: 'a', attachmentId: '' } as never }),
      entry({ id: 't', target: { kind: 'agent', featureId: '', agentId: 'a' } as never }),
      entry({ id: 'u', target: { kind: 'session', sessionId: '' } as never }),
      entry({ id: 'v', target: 'x' as never }), entry({ id: 'w', key: 5 as never }),
    ];
    expect(parseNotificationHistory({ version: 1, entries: [...valid, ...invalid] }).map((item) => item.id))
      .toEqual(['f', 'e', 'd', 'b', 'c', 'a']);
    const many = Array.from({ length: MAX_NOTIFICATIONS + 5 }, (_, index) => entry({ id: `n${index}`, createdAt: index }));
    expect(parseNotificationHistory({ version: 1, entries: many })).toHaveLength(MAX_NOTIFICATIONS);
  });
});

describe('notification centre store', () => {
  it('loads persisted history and records new entries newest first', () => {
    localStorage.setItem(NOTIFICATION_HISTORY_KEY, JSON.stringify({ version: 1, entries: [entry({ id: 'old', key: 'old', read: true })] }));
    expect(getNotificationCenter()).toMatchObject({ unread: 0, announcement: null, openRequest: { count: 0, mode: 'open' } });
    const listener = vi.fn();
    const stop = subscribeNotificationCenter(listener);
    const created = recordNotification({ ...base, message: 'x'.repeat(3000), source: 'Review', actionLabel: 'Open',
      target: { kind: 'view', view: 'usage' }, announce: true });
    expect(created).toMatchObject({ count: 1, read: false, source: 'Review', actionLabel: 'Open' });
    expect(created.message).toHaveLength(2000);
    expect(getNotificationCenter().entries.map((item) => item.id)).toEqual([created.id, 'old']);
    expect(getNotificationCenter().unread).toBe(1);
    expect(getNotificationCenter().announcement).toEqual({ id: `${created.id}:1`, text: `Hello. ${'x'.repeat(2000)}` });
    expect(listener).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_HISTORY_KEY)!).entries).toHaveLength(2);
    stop();
  });

  it('merges the same key and kind within the window under a group title', () => {
    const first = recordNotification({ ...base, groupTitle: (count) => `${count} things` });
    markNotificationRead(first.id);
    const second = recordNotification({ ...base, now: 1_000 + GROUP_WINDOW_MS, groupTitle: (count) => `${count} things`, announce: true });
    expect(second).toMatchObject({ id: first.id, count: 2, title: '2 things', read: false });
    expect(getNotificationCenter().announcement).toEqual({ id: `${first.id}:2`, text: '2 things' });
    const plain = recordNotification({ ...base, now: 1_000 + GROUP_WINDOW_MS, title: '' });
    expect(plain).toMatchObject({ count: 3, title: 'Notification' });
    expect(recordNotification({ ...base, kind: 'error', now: 2_000 }).id).not.toBe(first.id);
    expect(recordNotification({ ...base, now: 1_000 + 3 * GROUP_WINDOW_MS }).id).not.toBe(first.id);
    expect(getNotificationCenter().entries).toHaveLength(3);
  });

  it('keeps only the newest entries', () => {
    for (let index = 0; index < MAX_NOTIFICATIONS + 3; index += 1) recordNotification({ ...base, key: `k${index}`, now: index });
    expect(getNotificationCenter().entries).toHaveLength(MAX_NOTIFICATIONS);
    expect(getNotificationCenter().entries[0]!.key).toBe(`k${MAX_NOTIFICATIONS + 2}`);
  });

  it('marks read, dismisses and clears, ignoring no-ops', () => {
    const listener = vi.fn();
    subscribeNotificationCenter(listener);
    const a = recordNotification({ ...base, key: 'a' });
    const b = recordNotification({ ...base, key: 'b', category: 'ai' });
    listener.mockClear();
    markNotificationRead(a.id);
    markNotificationRead(a.id);
    markNotificationRead('missing');
    expect(listener).toHaveBeenCalledOnce();
    markAllNotificationsRead();
    markAllNotificationsRead();
    expect(getNotificationCenter().unread).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);
    dismissNotification('missing');
    clearNotifications('meetings');
    expect(listener).toHaveBeenCalledTimes(2);
    clearNotifications('ai');
    expect(getNotificationCenter().entries.map((item) => item.id)).toEqual([a.id]);
    dismissNotification(a.id);
    expect(getNotificationCenter().entries).toEqual([]);
    recordNotification({ ...base, key: 'c' });
    clearNotifications();
    clearNotifications();
    expect(getNotificationCenter().entries).toEqual([]);
    expect(b.id).toBeTruthy();
  });

  it('activates runtime actions first, then targets through the navigator', async () => {
    const onSelect = vi.fn();
    const withAction = recordNotification({ ...base, key: 'a', onSelect, actionLabel: 'Retry', target: { kind: 'view', view: 'usage' } });
    const withTarget = recordNotification({ ...base, key: 'b', target: { kind: 'view', view: 'usage' } });
    const plain = recordNotification({ ...base, key: 'c' });
    expect(hasNotificationAction(withAction)).toBe(true);
    expect(hasNotificationAction(withTarget)).toBe(false);
    expect(activateNotification(withTarget.id)).toBe(false);
    expect(activateNotification('missing')).toBe(false);
    expect(activateNotification(withAction.id)).toBe(true);
    expect(onSelect).toHaveBeenCalledOnce();
    const navigate = vi.fn().mockRejectedValue(new Error('gone'));
    const stop = setNotificationNavigator(navigate);
    expect(hasNotificationAction(withTarget)).toBe(true);
    expect(activateNotification(withTarget.id)).toBe(true);
    expect(navigate).toHaveBeenCalledWith({ kind: 'view', view: 'usage' });
    expect(activateNotification(plain.id)).toBe(false);
    expect(getNotificationCenter().entries.every((item) => item.read)).toBe(true);
    await Promise.resolve();
    const other = setNotificationNavigator(vi.fn());
    stop();
    expect(hasNotificationAction(withTarget)).toBe(true);
    other();
    expect(hasNotificationAction(withTarget)).toBe(false);
    recordNotification({ ...base, key: 'a' });
    expect(hasNotificationAction(withAction)).toBe(false);
    const removable = recordNotification({ ...base, key: 'z', onSelect });
    expect(hasNotificationAction(removable)).toBe(true);
    dismissNotification(removable.id);
    expect(hasNotificationAction(removable)).toBe(false);
    expect(recordNotification({ key: 'now', kind: 'info', category: 'system', severity: 'info', title: 'T', message: null }).createdAt)
      .toBeGreaterThan(1_000_000);
  });

  it('asks the mounted centre to open or toggle without persisting', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    requestNotificationCenter();
    requestNotificationCenter('toggle');
    expect(getNotificationCenter().openRequest).toEqual({ count: 2, mode: 'toggle' });
    expect(setItem).not.toHaveBeenCalled();
  });

  it('follows history recorded by another window', () => {
    getNotificationCenter();
    const listener = vi.fn();
    subscribeNotificationCenter(listener);
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    localStorage.setItem(NOTIFICATION_HISTORY_KEY, JSON.stringify({ version: 1, entries: [entry({ id: 'remote' })] }));
    window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_HISTORY_KEY }));
    expect(listener).toHaveBeenCalledOnce();
    expect(getNotificationCenter().entries.map((item) => item.id)).toEqual(['remote']);
    resetNotificationCenterForTests();
    window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_HISTORY_KEY }));
    expect(listener).toHaveBeenCalledOnce();
  });

  it('works in memory when storage is unavailable', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('denied'); });
    expect(getNotificationCenter().entries).toEqual([]);
    recordNotification(base);
    expect(getNotificationCenter().entries).toHaveLength(1);
  });
});
