/** The CLI's refusal when something (e.g. a remote Agency/Copilot config) applies a reasoning effort to the `auto` model. */
const AUTO_EFFORT_REJECTED = /reasoning effort is not supported when using the "?auto"? model/i;

/**
 * Remembers that warm sessions must start with an explicit
 * `--reasoning-effort none` once the CLI rejected `auto` because a reasoning
 * effort was applied from outside the IDE. The explicit flag overrides it, so
 * later boots succeed instead of failing the same way forever.
 */
export function createAutoEffortFallback() {
  let active = false;
  return {
    /** Feeds a boot failure message; returns true when this turned the fallback on. */
    observe(message: string): boolean {
      if (active || !AUTO_EFFORT_REJECTED.test(message)) return false;
      active = true;
      return true;
    },
    /** Extra CLI args for a warm boot with `model`. */
    args(model: string): string[] {
      return active && model === 'auto' ? ['--reasoning-effort', 'none'] : [];
    },
    get active(): boolean {
      return active;
    },
  };
}