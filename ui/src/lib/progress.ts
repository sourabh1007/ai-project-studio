import type { CSSProperties } from 'react';

/**
 * Inline style for a progress/meter fill. Fills span the full track and are
 * scaled with `transform: scaleX()` (transform-origin left in CSS), so value
 * changes animate on the compositor instead of re-laying out with `width`.
 * Out-of-range and non-finite values clamp to 0–100%.
 */
export function progressFill(percent: number): CSSProperties {
  const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  return { transform: `scaleX(${Math.round(clamped * 10) / 1000})` };
}
