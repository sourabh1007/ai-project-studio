/**
 * Cross-fades a light/dark theme switch instead of snapping every surface at
 * once. Full motion uses the View Transitions API when the browser has it
 * (Electron's Chromium does): one composited snapshot cross-fade. Otherwise,
 * and under reduced motion, a short-lived `is-theme-switching` class fades
 * colours (design-tokens.css caps it at 120ms when motion is reduced). Motion
 * Off and the first paint switch instantly.
 */

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => unknown };

export const THEME_SWITCH_CLASS = 'is-theme-switching';
/** Matches --motion-theme (full) and the reduced-motion cap, plus a frame of slack. */
const SWITCH_MS = { full: 250, reduced: 170 } as const;

let clearTimer: number | undefined;

function motionPreference(root: HTMLElement): 'full' | 'reduced' | 'off' {
  const choice = root.getAttribute('data-motion');
  if (choice === 'off') return 'off';
  const osReduced = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return choice === 'reduced' || osReduced ? 'reduced' : 'full';
}

/** Sets `data-theme` on `root`, cross-fading when the theme actually changes. */
export function applyThemeWithTransition(root: HTMLElement, theme: string): void {
  const previous = root.getAttribute('data-theme');
  const apply = () => root.setAttribute('data-theme', theme);
  const motion = motionPreference(root);
  if (previous === null || previous === theme || motion === 'off') {
    apply();
    return;
  }
  const doc = root.ownerDocument as ViewTransitionDocument;
  if (motion === 'full' && typeof doc.startViewTransition === 'function') {
    doc.startViewTransition(apply);
    return;
  }
  root.classList.add(THEME_SWITCH_CLASS);
  apply();
  window.clearTimeout(clearTimer);
  clearTimer = window.setTimeout(() => root.classList.remove(THEME_SWITCH_CLASS), SWITCH_MS[motion]);
}
