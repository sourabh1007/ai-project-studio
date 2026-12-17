import { useSyncExternalStore } from 'react';
import {
  dismissOperationNotices,
  getOperationNotices,
  subscribeOperationNotices,
} from '../lib/operation-notices.js';
import { TransientNotice } from './transient-notice.js';

/** Notices that must survive dialogs closing and navigation; float and leave on their own. */
export function OperationNoticeBanner() {
  const notice = useSyncExternalStore(subscribeOperationNotices, getOperationNotices, getOperationNotices);
  if (notice.message === null) return null;
  return (
    <TransientNotice signature={`${notice.message}|${notice.count}`} onExpire={dismissOperationNotices}>
    <div className="connection-banner connection-banner--backend-down" role="status" aria-live="polite">
      <span className="connection-banner-dot" aria-hidden="true" />
      <span className="connection-banner-title">{notice.message}</span>
      {notice.count > 1 && <span className="connection-banner-detail">· {notice.count} notices</span>}
      <button type="button" className="connection-banner-action" onClick={dismissOperationNotices}>
        Dismiss
      </button>
    </div>
    </TransientNotice>
  );
}
