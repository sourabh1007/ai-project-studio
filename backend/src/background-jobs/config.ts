import { z } from 'zod';

export const BACKGROUND_JOBS_NAMESPACE = 'backgroundJobs';
export const backgroundJobsConfigSchema = z.object({
  maintenanceIntervalMs: z.number().int().min(5000).max(60000),
  idleWorkerMs: z.number().int().min(60000).max(3600000),
  maxJobs: z.number().int().min(32).max(1024),
});
export type BackgroundJobsConfig = z.infer<typeof backgroundJobsConfigSchema>;
export const backgroundJobsDefaults: BackgroundJobsConfig = {
  maintenanceIntervalMs: 30000, idleWorkerMs: 300000, maxJobs: 512,
};
