import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NotificationsHost } from './notifications-host.js';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { activateNotification, getNotificationCenter, recordNotification, type NotificationTarget } from '../../lib/notification-center.js';
import { updateNotificationPreferences } from '../../lib/notification-preferences.js';
import { useViewSection } from '../../hooks/use-view-section.js';

const host = vi.hoisted(() => ({ value: null as null | { openOwner?: ReturnType<typeof vi.fn> } }));
vi.mock('../monitoring/monitoring-host.js', () => ({ useMonitoringHost: () => host.value }));
const activity = vi.hoisted(() => ({ failActivity: vi.fn() }));
vi.mock('../../lib/activity.js', () => activity);

afterEach(() => {
  delete (globalThis as { desktop?: unknown }).desktop;
  host.value = null;
  activity.failActivity.mockReset();
});

function setup(api: Partial<ApiClient> = {}, connection: 'online' | 'backend-down' = 'online', children?: ReactNode) {
  const onOpenView = vi.fn();
  const view = (state: typeof connection) => <ApiProvider value={api as ApiClient}>
    <NotificationsHost onOpenView={onOpenView} connection={state} shortcut="Ctrl+Shift+N" />{children}
  </ApiProvider>;
  const result = render(view(connection));
  return { onOpenView, rerender: (state: typeof connection) => result.rerender(view(state)) };
}

const open = (target: NotificationTarget) => {
  const entry = recordNotification({ key: JSON.stringify(target), kind: 'info', category: 'ai', severity: 'actionable', title: 'T', message: null, target });
  act(() => { activateNotification(entry.id); });
};

describe('NotificationsHost', () => {
  it('opens views and their sections', () => {
    const sections = vi.fn();
    function Settings() {
      useViewSection('settings', sections);
      return null;
    }
    const { onOpenView } = setup({}, 'online', <Settings />);
    open({ kind: 'view', view: 'settings', section: 'notifications' });
    open({ kind: 'view', view: 'usage' });
    expect(onOpenView.mock.calls).toEqual([['settings'], ['usage']]);
    expect(sections).toHaveBeenCalledWith('notifications');
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    fireEvent.click(screen.getByRole('button', { name: 'Notification settings' }));
    expect(onOpenView).toHaveBeenLastCalledWith('settings');
    expect(sections).toHaveBeenCalledTimes(2);
  });

  it('opens consoles and agent tabs through the monitoring host, resolving the attachment when needed', async () => {
    const openOwner = vi.fn().mockResolvedValue(undefined);
    host.value = { openOwner };
    const api = {
      getSession: vi.fn().mockResolvedValue({ id: 's1', featureId: 'f1' }),
      listFeatureAgents: vi.fn().mockResolvedValue([{ attachment: { id: 'x', agentId: 'bug-bash' } }, { attachment: { id: 'rb1', agentId: 'review-board' } }]),
    };
    setup(api as Partial<ApiClient>);
    open({ kind: 'session', sessionId: 's1' });
    await waitFor(() => expect(openOwner).toHaveBeenCalledWith({ featureId: 'f1', sessionId: 's1' }));
    open({ kind: 'agent', featureId: 'f1', agentId: 'review-board' });
    await waitFor(() => expect(openOwner).toHaveBeenLastCalledWith({ featureId: 'f1', attachmentId: 'rb1', agentId: 'review-board' }));
    open({ kind: 'agent', featureId: 'f1', agentId: 'new-task', attachmentId: 'nt1' });
    await waitFor(() => expect(openOwner).toHaveBeenLastCalledWith({ featureId: 'f1', attachmentId: 'nt1', agentId: 'new-task' }));
    open({ kind: 'agent', featureId: 'f1', agentId: 'missing' });
    await waitFor(() => expect(activity.failActivity).toHaveBeenCalledWith('The agent is no longer attached to this feature.'));
    openOwner.mockRejectedValueOnce('nope');
    open({ kind: 'agent', featureId: 'f1', agentId: 'new-task', attachmentId: 'nt1' });
    await waitFor(() => expect(activity.failActivity).toHaveBeenLastCalledWith('Could not open this notification.'));
  });

  it('explains when nothing can open agent targets', async () => {
    setup();
    open({ kind: 'session', sessionId: 's1' });
    await waitFor(() => expect(activity.failActivity).toHaveBeenCalledWith('This item cannot be opened from here.'));
  });

  it('follows OS notification clicks, keeps the badge in step and reports connection changes', () => {
    let activate: (payload: { id: string }) => void = () => undefined;
    const setBadgeCount = vi.fn();
    (globalThis as { desktop?: unknown }).desktop = {
      notifications: { setBadgeCount, onActivate: (cb: typeof activate) => { activate = cb; return () => undefined; } },
    };
    const { onOpenView, rerender } = setup();
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);
    let id = '';
    act(() => { id = recordNotification({ key: 'u', kind: 'info', category: 'updates', severity: 'actionable', title: 'Update ready', message: null,
      target: { kind: 'view', view: 'settings' } }).id; });
    expect(setBadgeCount).toHaveBeenLastCalledWith(1);
    act(() => activate({ id }));
    expect(onOpenView).toHaveBeenCalledWith('settings');
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);
    act(() => activate({ id: 'unknown' }));
    expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeInTheDocument();
    act(() => { recordNotification({ key: 'v', kind: 'info', category: 'system', severity: 'info', title: 'Unread', message: null }); });
    expect(setBadgeCount).toHaveBeenLastCalledWith(1);
    act(() => { updateNotificationPreferences((prefs) => ({ ...prefs, taskbarBadge: false })); });
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);
    rerender('backend-down');
    expect(getNotificationCenter().entries[0]).toMatchObject({ title: 'Backend connection lost' });
  });
});
