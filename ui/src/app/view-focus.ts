import { hasOpenModalDialog } from '../lib/focus-ownership.js';

/** Retries while a lazily loaded view renders its heading (20 × 50ms). */
const ATTEMPTS = 20;
const RETRY_MS = 50;

/**
 * Moves keyboard focus to the newly shown view's `h1` after navigation so
 * screen-reader and keyboard users land at the top of the new page. The
 * heading gets `tabindex="-1"` and the `view-heading` class (no visible ring
 * for this programmatic focus). Leaves focus alone when the view already
 * focused something inside itself or a modal dialog is open; falls back to
 * `<main id="main-content">` when the view never renders a heading.
 * Returns a cancel function.
 */
export function focusViewHeading(view: string): () => void {
  let cancelled = false;
  let timer: number | undefined;
  const attempt = (left: number): void => {
    if (cancelled || hasOpenModalDialog()) return;
    const container = document.querySelector<HTMLElement>(`[data-view="${view}"]`);
    const active = document.activeElement;
    if (container && active && active !== document.body && container.contains(active)) return;
    const heading = container?.querySelector<HTMLElement>('h1');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.classList.add('view-heading');
      heading.focus({ preventScroll: true });
      return;
    }
    if (left <= 0) {
      document.getElementById('main-content')?.focus({ preventScroll: true });
      return;
    }
    timer = window.setTimeout(() => attempt(left - 1), RETRY_MS);
  };
  timer = window.setTimeout(() => attempt(ATTEMPTS), 0);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}
