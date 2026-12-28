/**
 * App-wide click feedback for every button-like control: a ripple that grows
 * from the press point and a press that shrinks the control by a constant ~2px
 * (so a wide row moves as little as a small icon button). Installed once on
 * the document so every feature gets it without per-component wiring; the
 * visuals live in styles/motion.css (`.press-ripple`, `--press-scale`).
 */

const PRESSABLE = 'button, [role="button"], summary, a.btn';
/** Fallback removal when the ripple's animation never fires (motion off, hidden tab). */
const RIPPLE_CLEANUP_MS = 700;
const PRESS_SHRINK_PX = 2;

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

function motionReduced(doc: Document): boolean {
  const pref = doc.documentElement.dataset.motion;
  if (pref === 'reduced' || pref === 'off') return true;
  return doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** The pressable control an event landed on, or null when none / disabled. */
export function pressTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest(PRESSABLE);
  if (!(el instanceof HTMLElement) || isDisabled(el)) return null;
  return el;
}

/** Scale that shrinks a box of this size by a constant number of pixels. */
export function pressScale(width: number, height: number): number {
  const side = Math.max(width, height);
  if (side <= PRESS_SHRINK_PX * 4) return 1;
  return Math.round((1 - (PRESS_SHRINK_PX * 2) / side) * 1000) / 1000;
}

/** Starts a ripple on `el` centred at client point (x, y). Returns the ripple. */
export function startRipple(el: HTMLElement, x: number, y: number): HTMLElement | null {
  const doc = el.ownerDocument;
  const rect = el.getBoundingClientRect();
  el.style.setProperty('--press-scale', String(pressScale(rect.width, rect.height)));
  if (motionReduced(doc) || rect.width === 0 || rect.height === 0) return null;
  const view = doc.defaultView!;
  // The ripple is absolutely positioned inside the control; static controls
  // become relative only while it plays.
  const position = view.getComputedStyle(el).position;
  if (position === 'static' || position === '') {
    el.style.position = 'relative';
    el.dataset.pressPositioned = 'true';
  }
  const localX = x - rect.left;
  const localY = y - rect.top;
  const reach = Math.hypot(Math.max(localX, rect.width - localX), Math.max(localY, rect.height - localY));
  const ripple = doc.createElement('span');
  ripple.className = 'press-ripple';
  ripple.setAttribute('aria-hidden', 'true');
  ripple.style.setProperty('--press-x', `${localX}px`);
  ripple.style.setProperty('--press-y', `${localY}px`);
  ripple.style.setProperty('--press-size', `${Math.ceil(reach * 2)}px`);
  let done = false;
  const remove = () => {
    if (done) return;
    done = true;
    view.clearTimeout(timer);
    ripple.remove();
    if (el.dataset.pressPositioned && !el.querySelector('.press-ripple')) {
      el.style.removeProperty('position');
      delete el.dataset.pressPositioned;
    }
  };
  const timer = view.setTimeout(remove, RIPPLE_CLEANUP_MS);
  ripple.addEventListener('animationend', remove);
  el.appendChild(ripple);
  return ripple;
}

/** Installs the global press feedback; returns an uninstaller. */
export function installPressFeedback(doc: Document = document): () => void {
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const el = pressTarget(event.target);
    if (el) startRipple(el, event.clientX, event.clientY);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
    const el = pressTarget(event.target);
    if (!el || el !== event.target) return;
    const rect = el.getBoundingClientRect();
    startRipple(el, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('keydown', onKeyDown, true);
  return () => {
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('keydown', onKeyDown, true);
  };
}
