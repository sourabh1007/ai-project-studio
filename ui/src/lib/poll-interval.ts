/** No backend poll runs more often than this, whatever a server or config says. */
export const MIN_POLL_MS = 1_000;

/**
 * Normalizes a server-provided or configured poll interval. A missing,
 * non-numeric or non-finite value uses `fallback`; the result is never below
 * {@link MIN_POLL_MS} (a missing `pollMs` once produced a 0 ms timer loop) and
 * never above `max`.
 */
export function clampPollMs(value: unknown, fallback: number, max = Number.POSITIVE_INFINITY): number {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(MIN_POLL_MS, Number.isFinite(ms) ? ms : MIN_POLL_MS));
}
