import { useLayoutEffect, useRef, useState } from 'react';

/** Matches the tree reveal animation (--motion-3) plus a frame of slack. */
const REVEAL_MS = 200;

/**
 * True for a moment after `expanded` turns on, so newly revealed children can
 * play a short opacity/transform reveal. Never true for content that mounts
 * already expanded, and set before paint so the reveal never flashes.
 */
export function useJustExpanded(expanded: boolean): boolean {
  const [revealing, setRevealing] = useState(false);
  const previous = useRef(expanded);
  useLayoutEffect(() => {
    const opened = expanded && !previous.current;
    previous.current = expanded;
    if (!opened) {
      setRevealing(false);
      return undefined;
    }
    setRevealing(true);
    const timer = window.setTimeout(() => setRevealing(false), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [expanded]);
  return revealing;
}
