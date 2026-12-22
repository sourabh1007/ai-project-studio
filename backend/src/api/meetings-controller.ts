import { z } from 'zod';
import type { MeetingsTracker } from '../meetings/meetings-contract.js';
import type { MeetingsQuery } from '../meetings/meetings-query.js';
import type { Route } from './http-contract.js';
import { parseInput } from './request-validation.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => Number.isFinite(Date.parse(`${value}T00:00:00Z`)));
const rangeSchema = z.object({ from: day, to: day }).refine(({ from, to }) => {
  const span = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return span > 0 && span <= 366 * 86_400_000;
}, 'Choose a range of 1-366 days');
const granularitySchema = z.object({ granularity: z.enum(['day', 'week', 'month']).optional() });

export interface MeetingsRoutesDeps {
  tracker: MeetingsTracker;
  query: MeetingsQuery;
  /** Starts a background pass now (the job registry prevents overlapping passes). */
  runNow: () => void;
}

/** Status/opt-in, Sync now, and read-only meeting lists and stats over local days [from, to). */
export function createMeetingsRoutes(deps: MeetingsRoutesDeps): Route[] {
  return [
    { method: 'get', path: '/meetings/status', handler: () => ({ status: 200, body: deps.tracker.status() }) },
    {
      method: 'put', path: '/meetings/status', handler: (req) => {
        const { enabled } = parseInput(z.object({ enabled: z.boolean() }), req.body);
        const status = deps.tracker.setEnabled(enabled);
        if (enabled) deps.runNow();
        return { status: 200, body: status };
      },
    },
    {
      method: 'post', path: '/meetings/sync', handler: () => {
        const status = deps.tracker.requestSync();
        if (status.enabled) deps.runNow();
        return { status: 202, body: status };
      },
    },
    {
      method: 'get', path: '/meetings', handler: (req) => {
        const { from, to } = parseInput(rangeSchema, req.query);
        return { status: 200, body: deps.query.list(from, to) };
      },
    },
    {
      method: 'get', path: '/meetings/stats', handler: (req) => {
        const { from, to } = parseInput(rangeSchema, req.query);
        const { granularity } = parseInput(granularitySchema, req.query);
        return { status: 200, body: deps.query.stats(from, to, granularity ?? 'day') };
      },
    },
  ];
}
