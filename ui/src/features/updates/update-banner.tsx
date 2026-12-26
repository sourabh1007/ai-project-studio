import { useEffect, useState } from 'react';
import { progressFill } from '../../lib/progress.js';
import { useAppUpdates } from '../../hooks/use-app-updates.js';
import { Button } from '../../components/ui.js';
import { TransientNotice } from '../../components/transient-notice.js';
import { setTaskbarProgress } from '../../lib/notification-os.js';
import { updateNotification } from '../notifications/notification-events.js';
import { useTransitionNotification } from '../notifications/use-transition-notification.js';

/**
 * A slim, dismissible top-of-app banner that surfaces an available/downloading/
 * ready update. Renders nothing unless the desktop bridge reports an actionable
 * update. Verified releases download and install in place on Windows and macOS;
 * anything the updater cannot verify falls back to opening the release page.
 */
export function UpdateBanner() {
  const { state, ui, supported, download, install } = useAppUpdates();
  const [dismissed, setDismissed] = useState(false);
  useTransitionNotification(state, updateNotification);
  // The taskbar shows a real download fraction only; anything else clears it.
  const downloadFraction = state.status === 'downloading' && state.total > 0 ? state.percent / 100 : null;
  useEffect(() => {
    setTaskbarProgress(downloadFraction);
  }, [downloadFraction]);
  useEffect(() => () => setTaskbarProgress(null), []);

  if (!supported || !ui.showBanner || dismissed) {
    return null;
  }

  return (
    <TransientNotice signature={`${ui.tone}|${ui.headline}|${ui.canDownload}|${ui.canInstall}`}>
    <div className={`update-banner update-banner-${ui.tone}`} role="status" aria-live="polite">
      <div className="update-banner-main">
        <span className="update-banner-title" title={ui.headline}>
          {ui.headline}
        </span>
        {ui.detail && (
          <span className="update-banner-detail" title={ui.detail}>
            {ui.detail}
          </span>
        )}
        {ui.showProgress && (
          <div
            className={`update-banner-progress${ui.stalled ? ' is-stalled' : ''}`}
            role="progressbar"
            aria-valuenow={ui.progressPercent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="update-banner-progress-fill"
              style={progressFill(ui.progressPercent)}
            />
          </div>
        )}
        {ui.showActivity && (
          <div
            className="update-banner-progress update-banner-progress-indeterminate"
            role="progressbar"
            aria-label={ui.headline}
          >
            <div className="update-banner-progress-bar" />
          </div>
        )}
      </div>
      <div className="update-banner-actions">
        {ui.canDownload && (
          <Button variant="primary" onClick={download}>
            {ui.autoInstall ? 'Update & restart' : 'Get update'}
          </Button>
        )}
        {ui.canInstall && (
          <Button variant="primary" onClick={install}>
            {ui.autoInstall ? 'Restart & install' : 'Open release page'}
          </Button>
        )}
        {ui.dismissible && (
          <Button
            variant="ghost"
            onClick={() => setDismissed(true)}
            ariaLabel="Dismiss update notification"
          >
            Later
          </Button>
        )}
      </div>
    </div>
    </TransientNotice>
  );
}
