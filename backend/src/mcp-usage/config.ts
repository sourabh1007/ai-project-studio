import { z } from 'zod';

export const MCP_USAGE_NAMESPACE = 'mcpUsage';
export const mcpUsageConfigSchema = z.object({
  pollIntervalMs: z.number().int().min(1000).max(60000),
  /** Live sources read per tick; the pending (ended, not yet drained) backlog gets the same budget. */
  sourcesPerTick: z.number().int().min(1).max(16),
  bytesPerSource: z.number().int().min(4096).max(1048576),
  /** How often completed sources are `stat`-checked for growth or replacement. */
  completedSweepIntervalMs: z.number().int().min(60000).max(86400000),
  /** Completed sources `stat`-checked per tick while a sweep is in progress. */
  completedSweepPerTick: z.number().int().min(1).max(1000),
});
export type McpUsageConfig = z.infer<typeof mcpUsageConfigSchema>;
export const mcpUsageDefaults: McpUsageConfig = {
  pollIntervalMs: 1500,
  sourcesPerTick: 8,
  bytesPerSource: 262144,
  completedSweepIntervalMs: 600000,
  completedSweepPerTick: 64,
};