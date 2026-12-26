import { useEffect, useRef, useState } from 'react';
import { useActivity } from '../../hooks/use-activity.js';
import { activityDelay } from '../../lib/activity.js';

/** Busy shows only after this delay, so fast requests never flash the spinner. */
export const BUSY_SHOW_DELAY_MS = 300;
/** Once shown, busy stays at least this long, so it never flickers off and on. */
export const BUSY_MIN_VISIBLE_MS = 600;

/** Debounces a busy flag: shown after 300ms, then held for at least 600ms. */
function useDebouncedBusy(busy: boolean): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (busy === shown) return undefined;
    const wait = busy ? BUSY_SHOW_DELAY_MS : Math.max(0, BUSY_MIN_VISIBLE_MS - (Date.now() - shownAt.current));
    const timer = window.setTimeout(() => {
      if (busy) shownAt.current = Date.now();
      setShown(busy);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [busy, shown]);
  return shown;
}

export function ActivityStatus() {
  const activity = useActivity();
  const [, tick] = useState(0);
  const busy = activity.pending > 0;
  const showBusy = useDebouncedBusy(busy);
  // While busy is held visible after the work finished, keep its last label.
  const busyLabel = useRef('');
  if (busy) busyLabel.current = activity.label!;
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1_000);
    return () => window.clearInterval(timer);
  }, [busy]);
  const delayed = activityDelay(activity, Date.now());
  // Pending operations always carry a label.
  const label = activity.error ?? (showBusy ? busyLabel.current : 'Ready');
  const detail = delayed === null ? label :
    `${label} Oldest pending request: ${delayed}s. Still waiting for a response; progress is unknown. Wait, or retry a failed read. Check the result before repeating a save or other action.`;
  return (
    <span className={`statusbar-activity ${activity.error ? 'is-error' : showBusy ? 'is-busy' : 'is-idle'}`}
      title={detail} aria-description={detail}>
      {showBusy && !activity.error
        ? <span className="spinner statusbar-spinner" aria-hidden="true" />
        : <span className="statusbar-activity-dot" aria-hidden="true" />}
      <span className="statusbar-activity-label" aria-live="polite">
        {label}{delayed !== null && !activity.error ? ' Delayed' : ''}
      </span>
      {delayed !== null && <span aria-hidden="true"> · {delayed}s</span>}
    </span>
  );
}