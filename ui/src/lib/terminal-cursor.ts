/**
 * Stable terminal caret for TUIs repainted through Windows ConPTY.
 *
 * ConPTY wraps every repaint in "hide cursor … move … show cursor" (DECTCEM
 * `?25l` / `?25h`). When a CLI redraws an animated spinner, one ConPTY frame
 * can end mid-update with the caret parked on the spinner; the next frame,
 * milliseconds later, moves it back to the input line. Painting both makes the
 * caret flicker between the two places.
 *
 * Hides always apply immediately. A show on the row where the caret last
 * settled (normally the input line) applies immediately too, so a complete
 * hide→repaint→show frame never leaves a visible gap and typing stays steady.
 * A show on any other row is deferred until repaints pause, so a caret parked
 * on a spinner is never drawn. Cursor positioning itself is never altered.
 */

/** Deferred show sequence; the duplicated mode marks it as ours, not the CLI's. */
export const CURSOR_SETTLED_SHOW = '\x1b[?25;25h';

/** Long enough to cover a split repaint, short enough to feel immediate. */
export const CURSOR_SETTLE_MS = 60;

/**
 * Longest the caret stays hidden while the CLI keeps asking to show it on a
 * new row. Without a cap each repaint would postpone the caret forever.
 */
export const CURSOR_MAX_HIDDEN_MS = 300;

const CURSOR_MODE = 25;

export interface CursorSettleDeps {
  settleMs?: number;
  maxHiddenMs?: number;
  now?: () => number;
  /** Viewport-relative caret row; anything but a number disables the fast path. */
  row?: () => number | undefined;
  schedule(callback: () => void, delayMs: number): number;
  cancel(id: number | undefined): void;
  /** Make the caret visible, typically by writing CURSOR_SETTLED_SHOW. */
  show(): void;
}

export interface CursorSettleGate {
  /**
   * Handle a private-mode DECSET (`set`) / DECRST sequence. Returns true when
   * the sequence was consumed and xterm's default handler must not run.
   */
  mode(params: ReadonlyArray<number | number[]>, set: boolean): boolean;
  dispose(): void;
}

export function createCursorSettleGate(deps: CursorSettleDeps): CursorSettleGate {
  const settleMs = deps.settleMs ?? CURSOR_SETTLE_MS;
  const maxHiddenMs = deps.maxHiddenMs ?? CURSOR_MAX_HIDDEN_MS;
  const now = deps.now ?? Date.now;
  let pending: number | undefined;
  /** When the CLI first asked to show the caret without it being shown yet. */
  let waitingSince: number | undefined;
  /** Row the caret was last shown on and allowed to rest. */
  let settledRow: number | undefined;
  const currentRow = () => {
    const row = deps.row?.();
    return typeof row === 'number' && Number.isFinite(row) ? row : undefined;
  };
  const cancelPending = () => {
    deps.cancel(pending);
    pending = undefined;
  };
  return {
    mode(params, set) {
      const modes = params.flat();
      if (!modes.includes(CURSOR_MODE)) return false;
      // Ours, or a compound sequence we must not partially drop: run normally.
      if (modes.length !== 1) {
        if (!(set && modes.every((mode) => mode === CURSOR_MODE))) cancelPending();
        else waitingSince = undefined;
        return false;
      }
      cancelPending();
      if (!set) return false;
      const row = currentRow();
      if (row !== undefined && row === settledRow) {
        // Back where the caret rests: show now, within the same parsed frame.
        waitingSince = undefined;
        return false;
      }
      const at = now();
      // A wait far older than the cap belongs to an earlier, finished burst.
      if (waitingSince === undefined || at - waitingSince > maxHiddenMs * 4) waitingSince = at;
      const delay = Math.max(0, Math.min(settleMs, waitingSince + maxHiddenMs - at));
      pending = deps.schedule(() => {
        pending = undefined;
        waitingSince = undefined;
        settledRow = currentRow();
        deps.show();
      }, delay);
      return true;
    },
    dispose: cancelPending,
  };
}
