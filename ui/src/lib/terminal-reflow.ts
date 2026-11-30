import type { Terminal } from '@xterm/xterm';

/**
 * Keeps console rows exactly as the CLI drew them across width changes.
 *
 * xterm re-wraps the normal buffer on resize ("reflow"). That suits plain
 * text, but AI CLI TUIs draw fixed-width rows: right-aligned timestamps, a
 * right-edge bar, and rows that fill the last column. Re-wrapping such rows
 * at another width splits them mid-row (the bar lands in the middle of the
 * console) or joins full-width rows into their neighbours, and the damage is
 * permanent in scrollback. So reflow is turned off for every resize:
 * - Scrollback keeps its original cells. A narrower console clips it, and it
 *   reappears intact when the console widens again.
 * - Visible rows are trimmed to a narrower width. The CLI (and ConPTY)
 *   repaint them after the resize, and erase-in-line only clears up to the
 *   new width, so untrimmed tails would resurface as stale fragments later.
 *
 * xterm exposes no public switch for this; the internals used here are
 * feature-detected (pinned @xterm/xterm 5.5) and the resize still runs
 * normally, with default reflow, if they are missing.
 */

interface BufferLineInternals {
  readonly length: number;
  resize(cols: number, fillCell: unknown): boolean;
}

interface BufferInternals {
  ybase: number;
  lines: { readonly length: number; get(index: number): BufferLineInternals | undefined };
  getNullCell(): unknown;
}

interface BufferServiceInternals {
  cols: number;
  rows: number;
  buffers: { normal: BufferInternals; alt: BufferInternals };
}

function bufferService(term: Terminal): BufferServiceInternals | null {
  const service = (term as unknown as { _core?: { _bufferService?: Partial<BufferServiceInternals> } })
    ._core?._bufferService;
  const buffers = service?.buffers;
  if (!service || !buffers?.normal?.lines || !buffers.alt?.lines || typeof buffers.normal.getNullCell !== 'function') {
    return null;
  }
  return service as BufferServiceInternals;
}

function disableReflow(buffer: BufferInternals): void {
  // An own getter shadows xterm's prototype getter. Re-applied on every resize
  // because a terminal reset replaces the buffer objects.
  Object.defineProperty(buffer, '_isReflowEnabled', { configurable: true, get: () => false });
}

function trimViewport(buffer: BufferInternals, cols: number, rows: number): void {
  const fill = buffer.getNullCell();
  const end = Math.min(buffer.lines.length, buffer.ybase + rows);
  for (let y = buffer.ybase; y < end; y += 1) {
    const line = buffer.lines.get(y);
    if (line && line.length > cols) line.resize(cols, fill);
  }
}

/** Runs `resize` (a fit or an explicit resize) without reflowing drawn rows. */
export function resizeWithoutReflow(term: Terminal, resize: () => void): void {
  const service = bufferService(term);
  if (!service) {
    resize();
    return;
  }
  const { normal, alt } = service.buffers;
  disableReflow(normal);
  disableReflow(alt);
  const before = service.cols;
  resize();
  if (service.cols < before) {
    trimViewport(normal, service.cols, service.rows);
    trimViewport(alt, service.cols, service.rows);
  }
}
