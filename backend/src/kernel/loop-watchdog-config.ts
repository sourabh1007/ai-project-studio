import { z } from 'zod';

export const LOOP_WATCHDOG_NAMESPACE = 'loopWatchdog';
export const loopWatchdogConfigSchema = z.object({
  enabled: z.boolean(),
  /** Blocked this long, log the main thread's stack and recent activity. */
  reportAfterMs: z.number().int().min(1_000),
  /** Blocked this long, end the backend so the desktop restarts it; 0 never does. */
  terminateAfterMs: z.number().int().nonnegative(),
}).refine((config) => config.terminateAfterMs === 0 || config.terminateAfterMs > config.reportAfterMs, {
  message: 'terminateAfterMs must be 0 or greater than reportAfterMs',
  path: ['terminateAfterMs'],
});
export type LoopWatchdogConfig = z.infer<typeof loopWatchdogConfigSchema>;
export const loopWatchdogDefaults: LoopWatchdogConfig = {
  enabled: true,
  reportAfterMs: 10_000,
  // Longest stall seen in the field that recovered on its own was ~52 s.
  terminateAfterMs: 120_000,
};
