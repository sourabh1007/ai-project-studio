/**
 * Like `setInterval`, but skips ticks while the window is hidden (minimized or
 * in the background) and runs once when it becomes visible again if a tick was
 * missed. Background polling otherwise kept the local backend busy and held
 * browser connections for views nobody could see. Returns a stop function.
 */
export function startVisibleInterval(
  tick: () => void,
  intervalMs: number,
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document,
): () => void {
  let lastRun = Date.now();
  const run = () => {
    lastRun = Date.now();
    tick();
  };
  const timer = setInterval(() => {
    if (doc.visibilityState !== 'hidden') run();
  }, intervalMs);
  const resume = () => {
    if (doc.visibilityState !== 'hidden' && Date.now() - lastRun >= intervalMs) run();
  };
  doc.addEventListener('visibilitychange', resume);
  return () => {
    clearInterval(timer);
    doc.removeEventListener('visibilitychange', resume);
  };
}
