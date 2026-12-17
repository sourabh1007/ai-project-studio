import { useEffect, useRef, useState, type ReactNode } from 'react';

/** How long a top-of-app notice stays before it leaves on its own. */
export const NOTICE_VISIBLE_MS = 10_000;
/** Fallback for the exit when animations are disabled (no animationend fires). */
const NOTICE_EXIT_MS = 400;

type Phase = 'shown' | 'leaving' | 'hidden';

/**
 * Floats a notice over the app and retires it after {@link NOTICE_VISIBLE_MS},
 * so notices never take layout space or linger. Hovering or focusing it pauses
 * the timer. A changed `signature` (a meaningful state change, not progress
 * ticks) brings the notice back; `durationMs={null}` keeps a blocking state.
 */
export function TransientNotice({ signature, durationMs = NOTICE_VISIBLE_MS, onExpire, children }: {
  signature: string;
  durationMs?: number | null;
  onExpire?: () => void;
  children: ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>('shown');
  const [shownFor, setShownFor] = useState(signature);
  const [paused, setPaused] = useState(false);
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;
  if (shownFor !== signature) {
    setShownFor(signature);
    setPhase('shown');
  }
  useEffect(() => {
    if (phase !== 'shown' || paused || durationMs === null) return;
    const timer = window.setTimeout(() => setPhase('leaving'), durationMs);
    return () => window.clearTimeout(timer);
  }, [phase, paused, durationMs, shownFor]);
  useEffect(() => {
    if (phase !== 'leaving') return;
    const timer = window.setTimeout(() => setPhase('hidden'), NOTICE_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (phase === 'hidden') expireRef.current?.();
  }, [phase]);
  if (phase === 'hidden') return null;
  return (
    <div
      className={`transient-notice${phase === 'leaving' ? ' is-leaving' : ''}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false); }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && phase === 'leaving') setPhase('hidden');
      }}
    >
      {children}
    </div>
  );
}
