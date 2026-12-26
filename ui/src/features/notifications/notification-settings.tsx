import { useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/ui.js';
import { BellIcon, ClockIcon, LaunchIcon } from '../../components/icons.js';
import {
  CATEGORY_DESCRIPTIONS, CATEGORY_LABELS, DEFAULT_NOTIFICATION_PREFERENCES, NOTIFICATION_CATEGORIES,
  getNotificationPreferences, parseClockTime, routeNotification, subscribeNotificationPreferences,
  updateNotificationPreferences, type NotificationPreferences, type NotificationRoute,
} from '../../lib/notification-preferences.js';
import { hasDesktopNotifications } from '../../lib/notification-os.js';
import { notificationRouteContext, notify } from '../../lib/toasts.js';
import './notifications.css';

const BLOCKED: Record<NonNullable<NotificationRoute['osBlockedBy']>, string> = {
  desktop: 'Desktop notifications are only available in the desktop app.',
  disabled: 'Desktop notifications are turned off.',
  category: 'Desktop notifications are off for this category.',
  severity: 'This notification is not routed to the desktop.',
  quiet: 'Quiet hours are on: it was recorded without a desktop notification.',
  foreground: 'Desktop notifications only show while the app is in the background.',
};

function Check({ label, hint, checked, disabled, onChange }: {
  label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return <label className="appearance-check">
    <input type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={(event) => onChange(event.target.checked)} />
    <span>{label}{hint && <small>{hint}</small>}</span>
  </label>;
}

/**
 * Settings ▸ Notifications: OS notifications (master, background-only,
 * per-category), in-app toasts per category, quiet hours, taskbar badge and
 * attention, and a test notification. Saved immediately to local preferences.
 */
export function NotificationSettings() {
  const prefs = useSyncExternalStore(subscribeNotificationPreferences, getNotificationPreferences, getNotificationPreferences);
  const [saveFailed, setSaveFailed] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const desktop = hasDesktopNotifications();
  const update = (change: (previous: NotificationPreferences) => NotificationPreferences) => {
    setSaveFailed(!updateNotificationPreferences(change));
  };
  const setTime = (edge: 'start' | 'end', value: string) => {
    if (parseClockTime(value) === null) return;
    update((previous) => ({ ...previous, quietHours: { ...previous.quietHours, [edge]: value } }));
  };
  const sendTest = () => {
    const route = routeNotification({ severity: 'actionable', category: 'system', test: true }, notificationRouteContext());
    notify({ kind: 'info', severity: 'actionable', category: 'system', toast: true, test: true, key: `notification-test:${Date.now()}`,
      title: 'Test notification', message: 'Notifications are working.', source: 'Settings',
      target: { kind: 'view', view: 'settings', section: 'notifications' }, actionLabel: 'Open settings' });
    setTestResult(route.os ? 'Sent to the notification centre and the desktop.'
      : `Sent to the notification centre. ${BLOCKED[route.osBlockedBy!]}`);
  };

  return <>
    <section className="appearance-group" aria-label="Desktop notifications">
      <div className="appearance-group-heading"><LaunchIcon size={15} /><span>Desktop notifications</span></div>
      {!desktop && <p className="notif-settings-note">Available in the desktop app. In a browser, notifications stay in the app.</p>}
      <div className="appearance-grid">
        <Check label="Show desktop notifications" hint="Native OS notifications for finished work, errors and anything that needs you"
          checked={prefs.osEnabled} onChange={(osEnabled) => update((previous) => ({ ...previous, osEnabled }))} />
        <Check label="Only when the app is in the background" hint="Skip them while the window is focused"
          checked={prefs.onlyInBackground} disabled={!prefs.osEnabled}
          onChange={(onlyInBackground) => update((previous) => ({ ...previous, onlyInBackground }))} />
        <Check label="Show unread count on the taskbar or dock" checked={prefs.taskbarBadge}
          onChange={(taskbarBadge) => update((previous) => ({ ...previous, taskbarBadge }))} />
        <Check label="Flash the taskbar or bounce the dock" hint="When a console needs input or on critical errors"
          checked={prefs.taskbarFlash} onChange={(taskbarFlash) => update((previous) => ({ ...previous, taskbarFlash }))} />
      </div>
    </section>

    <section className="appearance-group" aria-label="Categories">
      <div className="appearance-group-heading"><BellIcon size={15} /><span>Categories</span></div>
      <table className="notif-settings-table">
        <thead><tr><th scope="col">Category</th><th scope="col" className="notif-settings-check">In-app toasts</th>
          <th scope="col" className="notif-settings-check">Desktop</th></tr></thead>
        <tbody>
          {NOTIFICATION_CATEGORIES.map((category) => <tr key={category}>
            <td>{CATEGORY_LABELS[category]}<small>{CATEGORY_DESCRIPTIONS[category]}</small></td>
            <td className="notif-settings-check">
              <input type="checkbox" aria-label={`${CATEGORY_LABELS[category]}: in-app toasts`} checked={prefs.categories[category].toast}
                onChange={(event) => update((previous) => ({ ...previous,
                  categories: { ...previous.categories, [category]: { ...previous.categories[category], toast: event.target.checked } } }))} />
            </td>
            <td className="notif-settings-check">
              <input type="checkbox" aria-label={`${CATEGORY_LABELS[category]}: desktop notifications`} checked={prefs.categories[category].os}
                disabled={!prefs.osEnabled}
                onChange={(event) => update((previous) => ({ ...previous,
                  categories: { ...previous.categories, [category]: { ...previous.categories[category], os: event.target.checked } } }))} />
            </td>
          </tr>)}
        </tbody>
      </table>
      <p className="notif-settings-note">Every notification is kept in the notification centre. Critical problems always show a
        toast until handled; informational updates stay in the centre.</p>
    </section>

    <section className="appearance-group" aria-label="Quiet hours">
      <div className="appearance-group-heading"><ClockIcon size={15} /><span>Quiet hours</span></div>
      <div className="notif-quiet">
        <Check label="Quiet hours" hint="No desktop notifications or taskbar flashing; still recorded in the centre"
          checked={prefs.quietHours.enabled}
          onChange={(enabled) => update((previous) => ({ ...previous, quietHours: { ...previous.quietHours, enabled } }))} />
        <label className="appearance-field">
          <span className="appearance-field-label">From</span>
          <input type="time" className="input" aria-label="Quiet hours start" value={prefs.quietHours.start}
            disabled={!prefs.quietHours.enabled} onChange={(event) => setTime('start', event.target.value)} />
        </label>
        <label className="appearance-field">
          <span className="appearance-field-label">To</span>
          <input type="time" className="input" aria-label="Quiet hours end" value={prefs.quietHours.end}
            disabled={!prefs.quietHours.enabled} onChange={(event) => setTime('end', event.target.value)} />
        </label>
      </div>
    </section>

    <div className="notif-quiet">
      <Button variant="secondary" onClick={sendTest}>Send test notification</Button>
      <Button variant="ghost" onClick={() => update(() => structuredClone(DEFAULT_NOTIFICATION_PREFERENCES))}>Reset to defaults</Button>
      {testResult && <p className="notif-test-result" role="status">{testResult}</p>}
      {saveFailed && <p className="error-text" role="alert">Couldn't save notification settings. They apply until the app restarts.</p>}
    </div>
  </>;
}
