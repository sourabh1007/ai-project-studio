import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useApi } from '../../app/api-context.js';
import { failActivity } from '../../lib/activity.js';
import type { ConnectionState } from '../../lib/connection-status.js';
import {
  activateNotification, getNotificationCenter, requestNotificationCenter, setNotificationNavigator,
  subscribeNotificationCenter, type NotificationView,
} from '../../lib/notification-center.js';
import { getNotificationPreferences, subscribeNotificationPreferences } from '../../lib/notification-preferences.js';
import { onOsNotificationActivated, setBadgeCount } from '../../lib/notification-os.js';
import { requestViewSection } from '../../hooks/use-view-section.js';
import { useMonitoringHost } from '../monitoring/monitoring-host.js';
import { connectionNotification } from './notification-events.js';
import { NotificationCenter } from './notification-center.js';
import { useTransitionNotification } from './use-transition-notification.js';

/**
 * App-shell glue for notifications: renders the status-bar bell, resolves
 * notification targets into navigation (views, agent tabs, consoles), follows
 * clicks on native OS notifications, keeps the taskbar badge in step with the
 * unread count and reports backend connection changes.
 */
export function NotificationsHost({ onOpenView, connection, shortcut }: {
  onOpenView: (view: NotificationView) => void;
  connection: ConnectionState;
  shortcut: string;
}) {
  const api = useApi();
  const host = useMonitoringHost();
  const onOpenViewRef = useRef(onOpenView);
  onOpenViewRef.current = onOpenView;
  const center = useSyncExternalStore(subscribeNotificationCenter, getNotificationCenter, getNotificationCenter);
  const prefs = useSyncExternalStore(subscribeNotificationPreferences, getNotificationPreferences, getNotificationPreferences);

  useTransitionNotification(connection, connectionNotification);

  useEffect(() => setNotificationNavigator(async (target) => {
    try {
      if (target.kind === 'view') {
        onOpenViewRef.current(target.view);
        if (target.section) requestViewSection(target.view, target.section);
        return;
      }
      if (!host?.openOwner) throw new Error('This item cannot be opened from here.');
      if (target.kind === 'session') {
        const session = await api.getSession(target.sessionId);
        await host.openOwner({ featureId: session.featureId, sessionId: session.id });
        return;
      }
      let attachmentId = target.attachmentId;
      if (!attachmentId) {
        const attached = await api.listFeatureAgents(target.featureId);
        attachmentId = attached.find(({ attachment }) => attachment.agentId === target.agentId)?.attachment.id;
        if (!attachmentId) throw new Error('The agent is no longer attached to this feature.');
      }
      await host.openOwner({ featureId: target.featureId, attachmentId, agentId: target.agentId });
    } catch (error) {
      failActivity(error instanceof Error ? error.message : 'Could not open this notification.');
    }
  }), [api, host]);

  useEffect(() => onOsNotificationActivated((id) => {
    if (!activateNotification(id)) requestNotificationCenter('open');
  }), []);

  const badge = prefs.taskbarBadge ? center.unread : 0;
  useEffect(() => setBadgeCount(badge), [badge]);

  return <NotificationCenter shortcut={shortcut} onOpenSettings={() => {
    onOpenViewRef.current('settings');
    requestViewSection('settings', 'notifications');
  }} />;
}
