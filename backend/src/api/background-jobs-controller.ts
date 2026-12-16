import { z } from 'zod';
import type { BackgroundJobs } from '../background-jobs/background-jobs-service.js';
import type { Route } from './http-contract.js';

export function createBackgroundJobsRoutes(jobs?: BackgroundJobs): Route[] {
  if (!jobs) return [];
  const actionSchema = z.object({ action: z.enum(['run', 'pause', 'resume']) }).strict();
  return [
    { method: 'get', path: '/background-jobs', handler: () => ({ status: 200, body: jobs.snapshot() }) },
    { method: 'post', path: '/background-jobs/:jobId', handler: ({ params, body }) => {
      const parsed = actionSchema.safeParse(body);
      if (!parsed.success) return { status: 400, body: { error: 'Expected a supported background job action.' } };
      jobs.action(params.jobId!, parsed.data.action);
      return { status: 202, body: jobs.snapshot() };
    } },
  ];
}
