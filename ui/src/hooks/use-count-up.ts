import { useEffect, useRef, useState } from 'react';
import { easeOutCubic } from '../lib/usage-chart.js';
import { useMotion } from './use-motion.js';

/**
 * Eases a displayed number toward `value` with requestAnimationFrame,
 * retargeting from wherever it is. Without full motion, or when either end is
 * unknown (null), it shows `value` immediately — unknown is never animated as 0.
 */
export function useCountUp(value: number | null, durationMs = 400): number | null {
  const motion = useMotion();
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  useEffect(() => {
    if (motion !== 'full' || value === null || current.current === null) {
      current.current = value;
      setShown(value);
      return;
    }
    const from = current.current;
    if (from === value) return;
    const start = performance.now();
    let frame: number;
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / durationMs));
      const next = progress === 1 ? value : from + (value - from) * easeOutCubic(progress);
      current.current = next;
      setShown(next);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, motion, durationMs]);
  return value === null || shown === null || motion !== 'full' ? value : shown;
}
