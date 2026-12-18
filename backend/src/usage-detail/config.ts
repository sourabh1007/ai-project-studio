import { z } from 'zod';

/** Configuration for the per-turn usage drill-down (feature/repo pages). */
export const USAGE_DETAIL_NAMESPACE = 'usageDetail';

export const usageDetailConfigSchema = z.object({
  /** Rows returned when a feature/repo request omits `limit`. */
  defaultPageSize: z.number().int().min(1),
  /** Largest page a single request may read; larger limits are clamped. */
  maxPageSize: z.number().int().min(1),
});

export type UsageDetailConfig = z.infer<typeof usageDetailConfigSchema>;

export const usageDetailDefaults: UsageDetailConfig = {
  defaultPageSize: 1000,
  maxPageSize: 5000,
};
