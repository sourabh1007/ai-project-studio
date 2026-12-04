/** The CLI's refusal when something (e.g. a managed GitHub model policy) applies a reasoning effort to the `auto` model. */
const AUTO_EFFORT_REJECTED = /reasoning effort is not supported when using the "?auto"? model/i;
/** Errors this soon after a step come from sessions started before it, so they do not escalate further. */
const SETTLE_MS = 30_000;

/**
 * Works around a CLI that refuses the `auto` model because a reasoning effort
 * is applied from outside the IDE (such as a managed model policy). Step 1
 * starts warm sessions with `--reasoning-effort none`; if `auto` is still
 * refused after sessions restarted that way, step 2 starts them without a
 * model, so the CLI uses its own (policy) model.
 */
export function createAutoEffortFallback(now: () => number = Date.now) {
  let step = 0;
  let changedAt = 0;
  return {
    /** Feeds a failure message; returns true when this moved to the next step. */
    observe(message: string): boolean {
      if (step >= 2 || !AUTO_EFFORT_REJECTED.test(message)) return false;
      if (step === 1 && now() - changedAt < SETTLE_MS) return false;
      step += 1;
      changedAt = now();
      return true;
    },
    /** Extra CLI args for a warm boot with `model`. */
    args(model: string): string[] {
      return step === 1 && model === 'auto' ? ['--reasoning-effort', 'none'] : [];
    },
    /** The model to start warm sessions with: empty leaves the choice to the CLI. */
    model(requested: string): string {
      return step === 2 && requested === 'auto' ? '' : requested;
    },
    get step(): number {
      return step;
    },
  };
}