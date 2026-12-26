import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Motion } from '../lib/ui-preferences.js';

/** Shared policy for JavaScript animations; CSS follows the same preferences. */
export function useMotion(): Motion {
  const [media] = useState(() => typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)') : null);
  const subscribe = useCallback((notify: () => void) => {
    const observer = new MutationObserver(notify);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    media?.addEventListener('change', notify);
    return () => {
      observer.disconnect();
      media?.removeEventListener('change', notify);
    };
  }, [media]);
  const snapshot = useCallback((): Motion => {
    const choice = document.documentElement.getAttribute('data-motion');
    if (choice === 'off') return 'off';
    return choice === 'reduced' || media?.matches ? 'reduced' : 'full';
  }, [media]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** Duration tokens (design-tokens.css) that time an exit before unmounting. */
type MotionExitToken =
  | '--motion-panel-duration'
  | '--motion-overlay-duration'
  | '--motion-modal-exit'
  | '--motion-popup-exit'
  | '--motion-tooltip'
  | '--motion-toast-exit';

/** Retain closing surfaces until their shared CSS transition finishes. */
export function useAnimatedPresence(
  open: boolean,
  token: MotionExitToken,
  onExited?: () => void,
): { present: boolean; exiting: boolean } {
  const motion = useMotion();
  const [retained, setRetained] = useState(open);
  const callback = useRef(onExited);
  callback.current = onExited;
  useLayoutEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    const duration = exitDurationMs(token, motion);
    const finish = () => {
      setRetained(false);
      callback.current?.();
    };
    if (duration === 0) {
      finish();
      return;
    }
    const timer = window.setTimeout(finish, duration);
    return () => window.clearTimeout(timer);
  }, [open, retained, motion, token]);
  return { present: open || retained, exiting: !open && retained };
}

/** A motion token's duration in ms; production CSS may rewrite ms as seconds. */
function motionDurationMs(token: MotionExitToken): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return (Number.parseFloat(raw) || 0) * (raw.endsWith('ms') ? 1 : 1000);
}

/** Reduced motion keeps exits as short fades (at most 120ms); Off removes them. */
export const REDUCED_MOTION_MAX_MS = 120;

function exitDurationMs(token: MotionExitToken, motion: Motion): number {
  if (motion === 'off') return 0;
  const duration = motionDurationMs(token);
  return motion === 'reduced' ? Math.min(duration, REDUCED_MOTION_MAX_MS) : duration;
}

/**
 * Plays a surface's exit after React has already unmounted it: an inert,
 * non-interactive snapshot replaces it, transitions to `.is-exiting`, then
 * removes itself. Lets every dialog animate out even when its caller closes it
 * by unmounting. Reduced motion plays a short fade; skipped with motion Off and
 * for live media (iframes and video would reload in a clone).
 */
export function playExitGhost(node: HTMLElement | null, token: MotionExitToken, motion: Motion): void {
  if (!node?.isConnected || motion === 'off' ||
    node.querySelector('iframe, video, webview')) return;
  const duration = exitDurationMs(token, motion);
  if (duration <= 0) return;
  const ghost = node.cloneNode(true) as HTMLElement;
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.removeAttribute('id');
  ghost.classList.remove('is-exiting');
  // Resolve the snapshot's first style with transitions off, so it starts
  // fully visible instead of replaying its entrance, then animate it out.
  ghost.classList.add('is-exit-ghost');
  node.after(ghost);
  void ghost.getBoundingClientRect();
  ghost.classList.remove('is-exit-ghost');
  ghost.classList.add('is-exiting');
  window.setTimeout(() => ghost.remove(), duration + 50);
}