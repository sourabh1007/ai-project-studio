import { z } from 'zod';

export const PROCESS_ADMISSION_NAMESPACE = 'processAdmission';
export const processAdmissionConfigSchema = z.object({
  maxProcesses: z.number().int().min(1).max(256),
  maxWarmProcesses: z.number().int().min(0).max(255),
  maxQueued: z.number().int().min(0).max(4096),
  /**
   * Free system memory (MB) kept in reserve for the whole app. Below it no new
   * headless CLI or worker isolate starts and warm metasessions are shed.
   * Optional so saved configs that predate it stay valid.
   */
  minFreeMemoryMb: z.number().int().min(0).max(65_536).optional(),
  /** How long a cold launch waits for memory before failing with a low-memory error. */
  memoryWaitMs: z.number().int().min(1_000).max(600_000).optional(),
}).refine((value) => value.maxWarmProcesses < value.maxProcesses, 'Reserve at least one process slot for cold launches');
export type ProcessAdmissionConfig = z.infer<typeof processAdmissionConfigSchema>;
export const DEFAULT_MIN_FREE_MEMORY_MB = 768;
export const DEFAULT_MEMORY_WAIT_MS = 60_000;
/** Shared ACP + SessionLauncher headless budget; interactive PTYs are a separate owner. */
export const processAdmissionDefaults: ProcessAdmissionConfig = {
  // Keep the warm ceiling aligned with meta.warmPool.maxSuggestedSize. The
  // previous 4-process ceiling was lower than the default 5-session pool, so a
  // clean install could never reach its own saved target.
  maxProcesses: 16, maxWarmProcesses: 12, maxQueued: 32,
  minFreeMemoryMb: DEFAULT_MIN_FREE_MEMORY_MB, memoryWaitMs: DEFAULT_MEMORY_WAIT_MS,
};
