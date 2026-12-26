/**
 * Notification preferences and the pure routing model that decides where each
 * notification goes (centre, toast, OS notification, taskbar attention).
 *
 * Preferences live in localStorage (`studio.notifications.prefs`), are
 * versioned and validated field by field on read, so a corrupt or older entry
 * falls back to defaults instead of breaking notifications. The store is
 * framework-free so `notify()` can route without React.
 */

import { readPersisted, writePersisted, type KeyValueStore } from './persisted-state.js';

export type NotificationCategory = 'errors' | 'ai' | 'updates' | 'meetings' | 'system';
/**
 * `critical` — sticky toast until handled, plus the centre and the OS.
 * `actionable` — toast with an action, plus the centre and the OS.
 * `info` — the centre only, unless the caller explicitly asks for a toast.
 */
export type NotificationSeverity = 'critical' | 'actionable' | 'info';

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = ['errors', 'ai', 'updates', 'meetings', 'system'];
export const NOTIFICATION_SEVERITIES: readonly NotificationSeverity[] = ['critical', 'actionable', 'info'];

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  errors: 'Errors',
  ai: 'AI work',
  updates: 'Updates',
  meetings: 'Meetings',
  system: 'System',
};

export const CATEGORY_DESCRIPTIONS: Record<NotificationCategory, string> = {
  errors: 'Failed actions and backend errors',
  ai: 'Reviews, tasks, bug bashes and consoles waiting for you',
  updates: 'App updates ready to install',
  meetings: 'Teams meeting imports',
  system: 'Connection, metasession health and confirmations',
};

export interface CategoryPreference {
  /** Show an in-app toast (critical notifications always do). */
  toast: boolean;
  /** Allow a native OS notification. */
  os: boolean;
}

export interface QuietHours {
  enabled: boolean;
  /** Local start time, `HH:MM`. */
  start: string;
  /** Local end time, `HH:MM`; earlier than `start` wraps past midnight. */
  end: string;
}

export interface NotificationPreferences {
  version: 1;
  /** Master switch for native OS notifications. */
  osEnabled: boolean;
  /** Native notifications only while the app window is unfocused or minimized. */
  onlyInBackground: boolean;
  categories: Record<NotificationCategory, CategoryPreference>;
  quietHours: QuietHours;
  /** Unread count on the dock/taskbar. */
  taskbarBadge: boolean;
  /** Flash the taskbar button / bounce the dock when input is needed or on critical errors. */
  taskbarFlash: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  version: 1,
  osEnabled: true,
  onlyInBackground: true,
  categories: {
    errors: { toast: true, os: true },
    ai: { toast: true, os: true },
    updates: { toast: true, os: true },
    meetings: { toast: true, os: true },
    system: { toast: true, os: false },
  },
  quietHours: { enabled: false, start: '22:00', end: '07:00' },
  taskbarBadge: true,
  taskbarFlash: true,
};

export const NOTIFICATION_PREFERENCES_KEY = 'studio.notifications.prefs';

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes since midnight for a valid `HH:MM`, otherwise null. */
export function parseClockTime(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = TIME.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Validates a persisted (possibly partial or foreign) value into complete preferences. */
export function normalizeNotificationPreferences(value: unknown): NotificationPreferences {
  const raw = record(value);
  const defaults = DEFAULT_NOTIFICATION_PREFERENCES;
  // A future version is not understood; never half-apply it.
  if (raw.version !== undefined && raw.version !== 1) return structuredClone(defaults);
  const categories = record(raw.categories);
  const quiet = record(raw.quietHours);
  return {
    version: 1,
    osEnabled: bool(raw.osEnabled, defaults.osEnabled),
    onlyInBackground: bool(raw.onlyInBackground, defaults.onlyInBackground),
    categories: Object.fromEntries(NOTIFICATION_CATEGORIES.map((category) => {
      const saved = record(categories[category]);
      const fallback = defaults.categories[category];
      return [category, { toast: bool(saved.toast, fallback.toast), os: bool(saved.os, fallback.os) }];
    })) as Record<NotificationCategory, CategoryPreference>,
    quietHours: {
      enabled: bool(quiet.enabled, defaults.quietHours.enabled),
      start: parseClockTime(quiet.start) === null ? defaults.quietHours.start : quiet.start as string,
      end: parseClockTime(quiet.end) === null ? defaults.quietHours.end : quiet.end as string,
    },
    taskbarBadge: bool(raw.taskbarBadge, defaults.taskbarBadge),
    taskbarFlash: bool(raw.taskbarFlash, defaults.taskbarFlash),
  };
}

/** Whether `now` (local time) falls inside the quiet hours; equal start/end means none. */
export function isInQuietHours(quiet: QuietHours, now: Date): boolean {
  if (!quiet.enabled) return false;
  const start = parseClockTime(quiet.start)!;
  const end = parseClockTime(quiet.end)!;
  if (start === end) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

export interface RouteInput {
  severity: NotificationSeverity;
  category: NotificationCategory;
  /** Explicitly request a toast for an `info` notification. */
  toast?: boolean;
  /** Needs the user (e.g. a console waiting for input): flash the taskbar. */
  attention?: boolean;
  /** A user-requested test: ignore the category toggle and "only in the background". */
  test?: boolean;
}

export interface RouteContext {
  prefs: NotificationPreferences;
  /** The app window is unfocused, hidden or minimized. */
  background: boolean;
  /** The desktop shell exposes OS notifications. */
  desktop: boolean;
  now: Date;
}

export interface NotificationRoute {
  toast: boolean;
  /** The toast stays until handled. */
  sticky: boolean;
  os: boolean;
  /** Taskbar flash / dock bounce. */
  attention: boolean;
  /** Why no OS notification was sent, for the settings test button. */
  osBlockedBy: 'desktop' | 'disabled' | 'category' | 'quiet' | 'foreground' | 'severity' | null;
}

/** Pure routing decision for one notification. */
export function routeNotification(input: RouteInput, context: RouteContext): NotificationRoute {
  const { prefs } = context;
  const category = prefs.categories[input.category];
  const critical = input.severity === 'critical';
  const quiet = isInQuietHours(prefs.quietHours, context.now);
  const background = context.background || input.test === true;
  const osBlockedBy: NotificationRoute['osBlockedBy'] = !context.desktop ? 'desktop'
    : !prefs.osEnabled ? 'disabled'
      : !category.os && input.test !== true ? 'category'
        : input.severity === 'info' && !input.attention ? 'severity'
          : quiet ? 'quiet'
            : prefs.onlyInBackground && !background ? 'foreground'
              : null;
  return {
    toast: critical || (category.toast && (input.severity === 'actionable' || input.toast === true)),
    sticky: critical,
    os: osBlockedBy === null,
    attention: context.desktop && prefs.taskbarFlash && context.background && !quiet && (critical || input.attention === true),
    osBlockedBy,
  };
}

type Listener = () => void;
const listeners = new Set<Listener>();
let current: NotificationPreferences | null = null;
let syncInstalled = false;

function defaultStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

function load(): NotificationPreferences {
  const store = defaultStore();
  return normalizeNotificationPreferences(store ? readPersisted(store, NOTIFICATION_PREFERENCES_KEY, isObject, {}) : {});
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** Keeps preferences in step when another app window (a pop-out) saves them. */
function installStorageSync(): void {
  if (syncInstalled) return;
  syncInstalled = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== NOTIFICATION_PREFERENCES_KEY) return;
    current = load();
    emit();
  });
}

/** The current preferences (stable reference until they change). */
export function getNotificationPreferences(): NotificationPreferences {
  current ??= load();
  return current;
}

/** Saves a change (merged and validated); returns whether it was persisted. */
export function updateNotificationPreferences(
  change: (previous: NotificationPreferences) => NotificationPreferences,
): boolean {
  current = normalizeNotificationPreferences(change(getNotificationPreferences()));
  const store = defaultStore();
  const saved = store ? writePersisted(store, NOTIFICATION_PREFERENCES_KEY, current) : false;
  emit();
  return saved;
}

export function subscribeNotificationPreferences(listener: Listener): () => void {
  installStorageSync();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test hook: forget the cached preferences. */
export function resetNotificationPreferencesForTests(): void {
  current = null;
}
