import { z } from 'zod';

export const PLANNER_TRACKING_NAMESPACE = 'planner-tracking';
export const plannerTrackingConfigSchema = z.object({
  enabled: z.boolean(),
  pollMs: z.number().int().min(5000).max(300000),
  retryMs: z.number().int().min(10000).max(3600000),
  timeoutMs: z.number().int().min(5000).max(300000),
  lookbackHours: z.number().int().min(1).max(168),
  /**
   * Shortest gap between two analyses of the same workspace. Evidence changes
   * with every console message, so without this an active workspace was
   * re-analysed every poll. Optional so saved configs stay valid.
   */
  minRefreshMs: z.number().int().min(0).max(86400000).optional(),
  /** Cap for the doubling retry delay after consecutive failures. */
  maxRetryMs: z.number().int().min(10000).max(86400000).optional(),
});
export type PlannerTrackingConfig = z.infer<typeof plannerTrackingConfigSchema>;
export const plannerTrackingDefaults: PlannerTrackingConfig = {
  // 180s: real analyses take 25-60s; a 60s budget cancelled a third of them
  // mid-turn, and every cancelled warm turn retired a metasession.
  enabled: true, pollMs: 15000, retryMs: 60000, timeoutMs: 180000, lookbackHours: 24,
  minRefreshMs: 300000, maxRetryMs: 1800000,
};
