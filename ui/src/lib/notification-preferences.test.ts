import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NOTIFICATION_PREFERENCES, NOTIFICATION_PREFERENCES_KEY, getNotificationPreferences, isInQuietHours,
  normalizeNotificationPreferences, parseClockTime, resetNotificationPreferencesForTests, routeNotification,
  subscribeNotificationPreferences, updateNotificationPreferences, type NotificationPreferences, type RouteContext,
} from './notification-preferences.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetNotificationPreferencesForTests();
});

const at = (hours: number, minutes = 0) => new Date(2026, 0, 1, hours, minutes);
const context = (overrides: Partial<RouteContext> = {}, prefs: Partial<NotificationPreferences> = {}): RouteContext => ({
  prefs: { ...structuredClone(DEFAULT_NOTIFICATION_PREFERENCES), ...prefs }, background: true, desktop: true, now: at(12), ...overrides,
});

describe('notification preferences model', () => {
  it('parses clock times strictly', () => {
    expect(parseClockTime('07:30')).toBe(450);
    expect(parseClockTime('23:59')).toBe(1439);
    for (const bad of ['24:00', '7:30', '12:60', 12, null]) expect(parseClockTime(bad)).toBeNull();
  });

  it('normalizes garbage, partial and foreign-version values', () => {
    expect(normalizeNotificationPreferences(null)).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(normalizeNotificationPreferences([])).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(normalizeNotificationPreferences({ version: 2, osEnabled: false })).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    const partial = normalizeNotificationPreferences({
      osEnabled: false, onlyInBackground: 'no', categories: { ai: { toast: false }, errors: 'x' },
      quietHours: { enabled: true, start: '21:15', end: 'late' }, taskbarBadge: false,
    });
    expect(partial).toMatchObject({
      version: 1, osEnabled: false, onlyInBackground: true, taskbarBadge: false, taskbarFlash: true,
      quietHours: { enabled: true, start: '21:15', end: '07:00' },
    });
    expect(partial.categories.ai).toEqual({ toast: false, os: true });
    expect(partial.categories.errors).toEqual({ toast: true, os: true });
    expect(partial.categories.system).toEqual({ toast: true, os: false });
  });

  it('applies quiet hours within a day and across midnight', () => {
    const quiet = { enabled: true, start: '22:00', end: '07:00' };
    expect(isInQuietHours({ ...quiet, enabled: false }, at(23))).toBe(false);
    expect(isInQuietHours(quiet, at(23))).toBe(true);
    expect(isInQuietHours(quiet, at(6, 59))).toBe(true);
    expect(isInQuietHours(quiet, at(7))).toBe(false);
    expect(isInQuietHours({ enabled: true, start: '12:00', end: '13:00' }, at(12, 30))).toBe(true);
    expect(isInQuietHours({ enabled: true, start: '12:00', end: '13:00' }, at(13))).toBe(false);
    expect(isInQuietHours({ enabled: true, start: '09:00', end: '09:00' }, at(9))).toBe(false);
  });
});

describe('routeNotification', () => {
  it('routes critical, actionable and info notifications', () => {
    expect(routeNotification({ severity: 'critical', category: 'errors' }, context()))
      .toEqual({ toast: true, sticky: true, os: true, attention: true, osBlockedBy: null });
    expect(routeNotification({ severity: 'actionable', category: 'ai' }, context()))
      .toEqual({ toast: true, sticky: false, os: true, attention: false, osBlockedBy: null });
    expect(routeNotification({ severity: 'info', category: 'ai' }, context()))
      .toMatchObject({ toast: false, os: false, osBlockedBy: 'severity' });
    expect(routeNotification({ severity: 'info', category: 'ai', toast: true, attention: true }, context()))
      .toMatchObject({ toast: true, os: true, attention: true });
  });

  it('honours category toggles, but critical toasts always show', () => {
    const prefs = { categories: { ...DEFAULT_NOTIFICATION_PREFERENCES.categories, ai: { toast: false, os: false } } };
    expect(routeNotification({ severity: 'actionable', category: 'ai' }, context({}, prefs)))
      .toMatchObject({ toast: false, os: false, osBlockedBy: 'category' });
    expect(routeNotification({ severity: 'critical', category: 'ai' }, context({}, prefs))).toMatchObject({ toast: true, os: false });
    expect(routeNotification({ severity: 'actionable', category: 'ai', test: true }, context({}, prefs)).os).toBe(true);
  });

  it('explains why no OS notification was sent', () => {
    const route = (overrides: Partial<RouteContext>, prefs: Partial<NotificationPreferences> = {}, test = false) =>
      routeNotification({ severity: 'critical', category: 'errors', test }, context(overrides, prefs));
    expect(route({ desktop: false })).toMatchObject({ osBlockedBy: 'desktop', attention: false });
    expect(route({}, { osEnabled: false }).osBlockedBy).toBe('disabled');
    expect(route({ now: at(23) }, { quietHours: { enabled: true, start: '22:00', end: '07:00' } }))
      .toMatchObject({ osBlockedBy: 'quiet', attention: false });
    expect(route({ background: false })).toMatchObject({ osBlockedBy: 'foreground', attention: false });
    expect(route({ background: false }, {}, true)).toMatchObject({ os: true, attention: false });
    expect(route({ background: false }, { onlyInBackground: false }).os).toBe(true);
    expect(route({}, { taskbarFlash: false }).attention).toBe(false);
  });
});

describe('notification preferences store', () => {
  it('loads saved preferences, saves changes and notifies subscribers', () => {
    localStorage.setItem(NOTIFICATION_PREFERENCES_KEY, JSON.stringify({ osEnabled: false }));
    expect(getNotificationPreferences().osEnabled).toBe(false);
    expect(getNotificationPreferences()).toBe(getNotificationPreferences());
    const listener = vi.fn();
    const stop = subscribeNotificationPreferences(listener);
    expect(updateNotificationPreferences((previous) => ({ ...previous, taskbarBadge: false }))).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_PREFERENCES_KEY)!)).toMatchObject({ osEnabled: false, taskbarBadge: false });
    stop();
    updateNotificationPreferences((previous) => previous);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('follows changes saved by another window and ignores other keys', () => {
    const listener = vi.fn();
    const stop = subscribeNotificationPreferences(listener);
    getNotificationPreferences();
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(listener).not.toHaveBeenCalled();
    localStorage.setItem(NOTIFICATION_PREFERENCES_KEY, JSON.stringify({ taskbarFlash: false }));
    window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_PREFERENCES_KEY }));
    expect(listener).toHaveBeenCalledOnce();
    expect(getNotificationPreferences().taskbarFlash).toBe(false);
    stop();
  });

  it('keeps working without usable storage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(updateNotificationPreferences((previous) => ({ ...previous, osEnabled: false }))).toBe(false);
    expect(getNotificationPreferences().osEnabled).toBe(false);
    resetNotificationPreferencesForTests();
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('denied'); });
    expect(getNotificationPreferences()).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(updateNotificationPreferences((previous) => previous)).toBe(false);
  });
});
