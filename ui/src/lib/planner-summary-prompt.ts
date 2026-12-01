import type { PlannerSummaryScope } from './types.js';

export type PlannerSummaryGuidance = Record<PlannerSummaryScope, string>;

/**
 * The prompt to show after switching summary scope: the new scope's default
 * when the box is empty or still holds the old scope's untouched default,
 * otherwise the user's own text, kept as is.
 */
export function promptForScope(
  current: string,
  guidance: PlannerSummaryGuidance | null,
  from: PlannerSummaryScope,
  to: PlannerSummaryScope,
): string {
  if (!guidance) return current;
  return current.trim() === '' || current === guidance[from] ? guidance[to] : current;
}