/**
 * Notification centre history: the last {@link MAX_NOTIFICATIONS} notifications,
 * newest first, with read state, grouping and one-click actions.
 *
 * History persists in localStorage (`studio.notifications.history`, versioned,
 * every entry validated on read). Actions are serializable targets (a view,
 * an agent tab, a session) resolved by the navigator the app shell registers;
 * runtime-only callbacks (e.g. Retry) work until the app reloads. Framework-free
 * and read via `useSyncExternalStore`.
 */

import { readPersisted, writePersisted, type KeyValueStore } from './persisted-state.js';
import {
  NOTIFICATION_CATEGORIES, NOTIFICATION_SEVERITIES, type NotificationCategory, type NotificationSeverity,
} from './notification-preferences.js';
import type { ToastKind } from './toasts.js';

export type NotificationView = 'workspace' | 'planner' | 'skills' | 'mcp' | 'automations' | 'usage' | 'agents' | 'settings';
const VIEWS: readonly NotificationView[] = ['workspace', 'planner', 'skills', 'mcp', 'automations', 'usage', 'agents', 'settings'];

export type NotificationTarget =
  /** A top-level view, optionally a section within it (a Settings tab, the Task Tracker's `meetings`). */
  | { kind: 'view'; view: NotificationView; section?: string }
  /** An agent tab; without `attachmentId` the feature's single attachment of `agentId` opens. */
  | { kind: 'agent'; featureId: string; agentId: string; attachmentId?: string }
  | { kind: 'session'; sessionId: string };

export interface NotificationEntry {
  id: string;
  /** The same key and kind within {@link GROUP_WINDOW_MS} merge into one entry. */
  key: string;
  kind: ToastKind;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string | null;
  /** Where it came from, e.g. "Review Board · PR #12". */
  source: string | null;
  /** Epoch ms of the latest occurrence. */
  createdAt: number;
  read: boolean;
  /** How many occurrences this entry represents. */
  count: number;
  actionLabel: string | null;
  target: NotificationTarget | null;
}

export interface RecordInput {
  key: string;
  kind: ToastKind;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string | null;
  source?: string | null;
  actionLabel?: string | null;
  target?: NotificationTarget | null;
  /** Runtime-only action; lost when the app reloads. */
  onSelect?: () => void;
  /** Title for a merged group, given its occurrence count ("3 reviews finished"). */
  groupTitle?: (count: number) => string;
  /** Announce through the centre's polite live region (nothing else announced it). */
  announce?: boolean;
  now?: number;
}

export interface NotificationCenterSnapshot {
  entries: readonly NotificationEntry[];
  unread: number;
  /** The latest entry to announce politely, for screen readers. */
  announcement: { id: string; text: string } | null;
  /** Bumps when something asks the centre to open (or toggle, for the keyboard shortcut). */
  openRequest: { count: number; mode: 'open' | 'toggle' };
}

export const MAX_NOTIFICATIONS = 100;
export const GROUP_WINDOW_MS = 2 * 60_000;
export const NOTIFICATION_HISTORY_KEY = 'studio.notifications.history';
const HISTORY_VERSION = 1;
const MAX_TEXT = 2000;

type Navigator = (target: NotificationTarget) => void | Promise<void>;
type Listener = () => void;

const listeners = new Set<Listener>();
const actions = new Map<string, () => void>();
let navigator: Navigator | null = null;
let snapshot: NotificationCenterSnapshot | null = null;
let nextId = 1;
let syncInstalled = false;

function defaultStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isString = (value: unknown, max = MAX_TEXT): value is string => typeof value === 'string' && value.length <= max;
const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w:.@-]{1,200}$/.test(value);

function isTarget(value: unknown): value is NotificationTarget {
  if (typeof value !== 'object' || value === null) return false;
  const target = value as Record<string, unknown>;
  if (target.kind === 'view') {
    return VIEWS.includes(target.view as NotificationView) && (target.section === undefined || isId(target.section));
  }
  if (target.kind === 'agent') {
    return isId(target.featureId) && isId(target.agentId) && (target.attachmentId === undefined || isId(target.attachmentId));
  }
  return target.kind === 'session' && isId(target.sessionId);
}

function isEntry(value: unknown): value is NotificationEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return isId(entry.id) && isString(entry.key) && ['success', 'info', 'warning', 'error'].includes(entry.kind as string)
    && NOTIFICATION_CATEGORIES.includes(entry.category as NotificationCategory)
    && NOTIFICATION_SEVERITIES.includes(entry.severity as NotificationSeverity)
    && isString(entry.title) && entry.title.length > 0 && (entry.message === null || isString(entry.message))
    && (entry.source === null || isString(entry.source, 200))
    && Number.isFinite(entry.createdAt) && typeof entry.read === 'boolean'
    && Number.isInteger(entry.count) && (entry.count as number) >= 1
    && (entry.actionLabel === null || isString(entry.actionLabel, 60))
    && (entry.target === null || isTarget(entry.target));
}

/** Parses a persisted history, keeping only valid entries, newest first and bounded. */
export function parseNotificationHistory(value: unknown): NotificationEntry[] {
  if (typeof value !== 'object' || value === null) return [];
  const raw = value as { version?: unknown; entries?: unknown };
  if (raw.version !== HISTORY_VERSION || !Array.isArray(raw.entries)) return [];
  const seen = new Set<string>();
  return raw.entries.filter((entry): entry is NotificationEntry => {
    if (!isEntry(entry) || seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  }).sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_NOTIFICATIONS);
}

const accept = (value: unknown): value is unknown => value !== undefined;

function load(): NotificationEntry[] {
  const store = defaultStore();
  return store ? parseNotificationHistory(readPersisted(store, NOTIFICATION_HISTORY_KEY, accept, null)) : [];
}

function build(entries: readonly NotificationEntry[], previous: NotificationCenterSnapshot | null,
  announcement = previous?.announcement ?? null, openRequest = previous?.openRequest ?? { count: 0, mode: 'open' as const }): NotificationCenterSnapshot {
  return { entries, unread: entries.filter((entry) => !entry.read).length, announcement, openRequest };
}

function state(): NotificationCenterSnapshot {
  if (!snapshot) {
    installStorageSync();
    snapshot = build(load(), null);
  }
  return snapshot;
}

function emit(next: NotificationCenterSnapshot, persist = true): void {
  snapshot = next;
  for (const id of actions.keys()) {
    if (!next.entries.some((entry) => entry.id === id)) actions.delete(id);
  }
  const store = persist ? defaultStore() : null;
  if (store) writePersisted(store, NOTIFICATION_HISTORY_KEY, { version: HISTORY_VERSION, entries: next.entries });
  for (const listener of listeners) listener();
}

/** Another app window (a pop-out) recorded or changed history: follow it. */
function installStorageSync(): void {
  if (syncInstalled) return;
  syncInstalled = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== NOTIFICATION_HISTORY_KEY || !snapshot) return;
    emit(build(load(), snapshot), false);
  });
}

/** Records a notification, merging it into a recent identical one; returns the stored entry. */
export function recordNotification(input: RecordInput): NotificationEntry {
  const now = input.now ?? Date.now();
  const previous = state();
  const existing = previous.entries.find((entry) => entry.key === input.key && entry.kind === input.kind
    && now - entry.createdAt <= GROUP_WINDOW_MS);
  const count = existing ? existing.count + 1 : 1;
  const message = input.message?.slice(0, MAX_TEXT) ?? null;
  const entry: NotificationEntry = {
    id: existing?.id ?? `n-${now.toString(36)}-${nextId++}`,
    key: input.key.slice(0, MAX_TEXT),
    kind: input.kind,
    category: input.category,
    severity: input.severity,
    title: ((count > 1 && input.groupTitle ? input.groupTitle(count) : input.title) || 'Notification').slice(0, MAX_TEXT),
    message,
    source: input.source?.slice(0, 200) ?? null,
    createdAt: now,
    read: false,
    count,
    actionLabel: input.actionLabel?.slice(0, 60) ?? null,
    target: input.target ?? null,
  };
  if (input.onSelect) actions.set(entry.id, input.onSelect);
  else actions.delete(entry.id);
  const entries = [entry, ...previous.entries.filter((item) => item.id !== entry.id)].slice(0, MAX_NOTIFICATIONS);
  const announcement = input.announce ? { id: `${entry.id}:${count}`, text: message ? `${entry.title}. ${message}` : entry.title } : previous.announcement;
  emit(build(entries, previous, announcement));
  return entry;
}

function change(map: (entries: readonly NotificationEntry[]) => readonly NotificationEntry[]): void {
  const previous = state();
  const entries = map(previous.entries);
  if (entries !== previous.entries) emit(build(entries, previous));
}

export function markNotificationRead(id: string): void {
  change((entries) => entries.some((entry) => entry.id === id && !entry.read)
    ? entries.map((entry) => entry.id === id ? { ...entry, read: true } : entry) : entries);
}

export function markAllNotificationsRead(): void {
  change((entries) => entries.some((entry) => !entry.read) ? entries.map((entry) => entry.read ? entry : { ...entry, read: true }) : entries);
}

export function dismissNotification(id: string): void {
  change((entries) => entries.some((entry) => entry.id === id) ? entries.filter((entry) => entry.id !== id) : entries);
}

/** Removes every entry, or only those in `category`. */
export function clearNotifications(category?: NotificationCategory): void {
  change((entries) => {
    const kept = category ? entries.filter((entry) => entry.category !== category) : [];
    return kept.length === entries.length ? entries : kept;
  });
}

/** Whether an entry has something to do when activated. */
export function hasNotificationAction(entry: NotificationEntry): boolean {
  return actions.has(entry.id) || (entry.target !== null && navigator !== null);
}

/**
 * Runs an entry's action (runtime callback first, then its target) and marks it
 * read. Returns false when there was nothing to run, so callers can fall back
 * to opening the centre.
 */
export function activateNotification(id: string): boolean {
  const entry = state().entries.find((item) => item.id === id);
  if (!entry) return false;
  markNotificationRead(id);
  const action = actions.get(id);
  if (action) {
    action();
    return true;
  }
  if (entry.target && navigator) {
    void Promise.resolve(navigator(entry.target)).catch(() => undefined);
    return true;
  }
  return false;
}

/** The app shell resolves targets into navigation; returns an unregister function. */
export function setNotificationNavigator(next: Navigator): () => void {
  navigator = next;
  return () => {
    if (navigator === next) navigator = null;
  };
}

/** Asks the mounted centre to open (OS notification click) or toggle (keyboard shortcut). */
export function requestNotificationCenter(mode: 'open' | 'toggle' = 'open'): void {
  const previous = state();
  emit(build(previous.entries, previous, previous.announcement, { count: previous.openRequest.count + 1, mode }), false);
}

export function subscribeNotificationCenter(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getNotificationCenter(): NotificationCenterSnapshot {
  return state();
}

/** Test hook: drop in-memory state so the next read reloads from storage. */
export function resetNotificationCenterForTests(): void {
  snapshot = null;
  navigator = null;
  actions.clear();
}
