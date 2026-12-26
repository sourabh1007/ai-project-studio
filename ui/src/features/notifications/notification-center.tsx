import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedPresence } from '../../hooks/use-motion.js';
import { attachDialogFocusOwnership } from '../../lib/focus-ownership.js';
import {
  activateNotification, clearNotifications, dismissNotification, getNotificationCenter, hasNotificationAction,
  markAllNotificationsRead, markNotificationRead, subscribeNotificationCenter, type NotificationEntry,
} from '../../lib/notification-center.js';
import { CATEGORY_LABELS, NOTIFICATION_CATEGORIES, type NotificationCategory } from '../../lib/notification-preferences.js';
import type { ToastKind } from '../../lib/toasts.js';
import { BellIcon, CheckIcon, CloseIcon, InfoIcon, SettingsIcon, TrashIcon, WarningIcon } from '../../components/icons.js';
import './notifications.css';

const KIND_ICONS: Record<ToastKind, () => ReactElement> = {
  success: () => <CheckIcon size={13} />,
  info: () => <InfoIcon size={13} />,
  warning: () => <WarningIcon size={13} />,
  error: () => <CloseIcon size={12} />,
};

const KIND_LABELS: Record<ToastKind, string> = { success: 'Success', info: 'Info', warning: 'Warning', error: 'Error' };

/** "just now", "5 min ago", "3 h ago", "yesterday", or a short date. */
export function formatRelativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  if (hours < 48) return 'yesterday';
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

type Filter = 'all' | NotificationCategory;

/**
 * Status-bar bell with the unread count, opening the notification centre:
 * history (newest first), category filters, one-click actions, mark read,
 * dismiss and clear. The panel traps focus, closes on Escape or an outside
 * click and returns focus to the bell. Entries that never showed a toast are
 * announced politely here; toasts announce themselves.
 */
export function NotificationCenter({ onOpenSettings, shortcut }: { onOpenSettings: () => void; shortcut: string }) {
  const center = useSyncExternalStore(subscribeNotificationCenter, getNotificationCenter, getNotificationCenter);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [now, setNow] = useState(() => Date.now());
  const bell = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const presence = useAnimatedPresence(open, '--motion-popup-exit');
  const handled = useRef(center.openRequest.count);

  useEffect(() => {
    if (center.openRequest.count === handled.current) return;
    handled.current = center.openRequest.count;
    setOpen((previous) => center.openRequest.mode === 'toggle' ? !previous : true);
  }, [center.openRequest]);

  useEffect(() => {
    if (!open) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    const release = attachDialogFocusOwnership(panel.current!, { restoreFocus: { element: bell.current!, owner: null, token: null } });
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current!.contains(target) && !bell.current!.contains(target)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('mousedown', outside);
      release();
    };
  }, [open]);

  const counts = Object.fromEntries(NOTIFICATION_CATEGORIES.map((category) =>
    [category, center.entries.filter((entry) => entry.category === category).length])) as Record<NotificationCategory, number>;
  const shown = filter === 'all' ? center.entries : center.entries.filter((entry) => entry.category === filter);
  const unreadLabel = center.unread === 1 ? '1 unread' : `${center.unread} unread`;
  const close = () => setOpen(false);

  return <>
    <button ref={bell} type="button" className={`statusbar-item notif-bell${center.unread ? ' has-unread' : ''}`}
      aria-label={center.unread ? `Notifications, ${unreadLabel}` : 'Notifications'}
      title={`Notifications (${shortcut})`} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen((previous) => !previous)}>
      <BellIcon size={13} />
      {center.unread > 0 && <span className="notif-bell-count" aria-hidden="true">{center.unread > 99 ? '99+' : center.unread}</span>}
    </button>
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{center.announcement?.text ?? ''}</span>
    {presence.present && createPortal(
      <div ref={panel} className={`notif-panel${presence.exiting ? ' is-exiting' : ''}`} role="dialog" aria-modal="true"
        aria-labelledby={titleId} tabIndex={-1}
        onKeyDown={(event) => {
          const toggleKey = (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'n';
          if (event.key === 'Escape' || toggleKey) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}>
        <header className="notif-header">
          <h2 id={titleId} className="notif-title">Notifications</h2>
          <span className="notif-unread">{unreadLabel}</span>
          <div className="notif-header-actions">
            <button type="button" className="notif-icon-button" aria-label="Mark all as read" title="Mark all as read"
              disabled={center.unread === 0} onClick={markAllNotificationsRead}><CheckIcon size={14} /></button>
            <button type="button" className="notif-icon-button"
              aria-label={filter === 'all' ? 'Clear all notifications' : `Clear ${CATEGORY_LABELS[filter]} notifications`}
              title="Clear" disabled={shown.length === 0}
              onClick={() => clearNotifications(filter === 'all' ? undefined : filter)}><TrashIcon size={14} /></button>
            <button type="button" className="notif-icon-button" aria-label="Notification settings" title="Notification settings"
              onClick={() => { close(); onOpenSettings(); }}><SettingsIcon size={14} /></button>
            <button type="button" className="notif-icon-button" aria-label="Close notifications" title="Close (Esc)"
              onClick={close}><CloseIcon size={14} /></button>
          </div>
        </header>
        <div className="notif-filters" role="group" aria-label="Filter by category">
          {(['all', ...NOTIFICATION_CATEGORIES] as const).map((id) => {
            const count = id === 'all' ? center.entries.length : counts[id];
            return <button key={id} type="button" className={`notif-filter${filter === id ? ' is-active' : ''}`}
              aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {id === 'all' ? 'All' : CATEGORY_LABELS[id]}<span className="notif-filter-count">{count}</span>
            </button>;
          })}
        </div>
        {shown.length === 0 ? (
          <div className="notif-empty">
            <BellIcon size={20} />
            <p>{center.entries.length === 0 ? "You're all caught up" : 'Nothing in this category'}</p>
            <small>Finished reviews, tasks, updates and anything that needs you appear here.</small>
          </div>
        ) : (
          <ul className="notif-list" aria-label="Notification history">
            {shown.map((entry) => <NotificationItem key={entry.id} entry={entry} now={now} onActivated={close} />)}
          </ul>
        )}
        <footer className="notif-footer">Keeps the latest 100 · <kbd>{shortcut}</kbd> toggles this panel</footer>
      </div>,
      document.body,
    )}
  </>;
}

function NotificationItem({ entry, now, onActivated }: { entry: NotificationEntry; now: number; onActivated: () => void }) {
  const actionable = entry.actionLabel !== null && hasNotificationAction(entry);
  return (
    <li className={`notif-item notif-kind-${entry.kind}${entry.read ? '' : ' is-unread'}`}
      onClick={() => markNotificationRead(entry.id)}>
      <span className="notif-item-icon" role="img" aria-label={KIND_LABELS[entry.kind]}>{KIND_ICONS[entry.kind]()}</span>
      <div className="notif-item-body">
        <p className="notif-item-title">
          {!entry.read && <span className="sr-only">Unread: </span>}
          {entry.title}
          {entry.count > 1 && !entry.title.startsWith(`${entry.count} `) && <span className="notif-item-count" aria-label={`${entry.count} times`}>×{entry.count}</span>}
        </p>
        {entry.message && <p className="notif-item-message">{entry.message}</p>}
        <p className="notif-item-meta">
          <time dateTime={new Date(entry.createdAt).toISOString()} title={new Date(entry.createdAt).toLocaleString()}>
            {formatRelativeTime(entry.createdAt, now)}
          </time>
          <span aria-hidden="true">·</span>
          <span>{CATEGORY_LABELS[entry.category]}</span>
          {entry.source && <><span aria-hidden="true">·</span><span className="notif-item-source">{entry.source}</span></>}
        </p>
        {actionable && <button type="button" className="notif-item-action" onClick={(event) => {
          event.stopPropagation();
          onActivated();
          activateNotification(entry.id);
        }}>{entry.actionLabel}</button>}
      </div>
      <button type="button" className="notif-item-dismiss" aria-label={`Dismiss ${entry.title}`} title="Dismiss"
        onClick={(event) => {
          event.stopPropagation();
          dismissNotification(entry.id);
        }}><CloseIcon size={12} /></button>
    </li>
  );
}
