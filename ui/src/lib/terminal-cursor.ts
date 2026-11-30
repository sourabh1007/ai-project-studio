/**
 * Stable terminal caret for TUIs repainted through Windows ConPTY.
 *
 * ConPTY wraps every repaint in "hide cursor … move … show cursor" (DECTCEM
 * `?25l` / `?25h`). When a CLI redraws an animated spinner, one ConPTY frame
 * can end mid-update with the caret parked on the spinner; the next frame,
 * milliseconds later, moves it back to the input line. Painting both makes the
 * caret flicker between the two places. This gate applies hides immediately
 * but defers the CLI's "show" until repaints pause, so only the position the
 * CLI settles on is ever drawn. Cursor positioning itself is never altered.
 */

/** Deferred show sequence; the duplicated mode marks it as ours, not the CLI's. */
export const CURSOR_SETTLED_SHOW = '\x1b[?25;25h';

/** Long enough to cover a split repaint, short enough to feel immediate. */
export const CURSOR_SETTLE_MS = 60;

/**
 * Longest the caret stays hidden while the CLI keeps asking to show it. Fast
 * typing or a busy animation can repaint more often than the settle window;
 * without a cap each repaint would postpone the caret forever.
 */
export const CURSOR_MAX_HIDDEN_MS = 300;

const CURSOR_MODE = 25;

export interface CursorSettleDeps {
  settleMs?: number;
  maxHiddenMs?: number;
  now?: () => number;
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
      const at = now();
      // A wait far older than the cap belongs to an earlier, finished burst.
      if (waitingSince === undefined || at - waitingSince > maxHiddenMs * 4) waitingSince = at;
      const delay = Math.max(0, Math.min(settleMs, waitingSince + maxHiddenMs - at));
      pending = deps.schedule(() => {
        pending = undefined;
        waitingSince = undefined;
        deps.show();
      }, delay);
      return true;
    },
    dispose: cancelPending,
  };
}
