/**
 * Detects event-loop stalls after the fact. A blocked loop cannot log while it
 * is blocked, so each tick measures how late it ran; a large delay means the
 * main thread was busy (CPU work, synchronous IO) for that long. The caller
 * logs the stall with whatever was in flight, so a freeze names its cause.
 */
export interface StallDetectorDeps {
  now: () => number;
  /** Expected milliseconds between ticks. */
  intervalMs: number;
  /** Lateness, in milliseconds, that counts as a stall. */
  thresholdMs: number;
  onStall: (stall: { blockedMs: number; endedAt: number }) => void;
}

export interface StallDetector {
  /** Call every `intervalMs`; reports a stall when this tick ran late. */
  tick(): void;
}

export function createStallDetector(deps: StallDetectorDeps): StallDetector {
  let last = deps.now();
  return {
    tick() {
      const at = deps.now();
      const blockedMs = at - last - deps.intervalMs;
      last = at;
      if (blockedMs >= deps.thresholdMs) deps.onStall({ blockedMs, endedAt: at });
    },
  };
}
