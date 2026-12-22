import type { PlannerRepo } from '../planner/planner-repo-port.js';
import type { MeetingGranularity, MeetingStats, MeetingsStore, MeetingView } from './meetings-contract.js';
import { deriveMeeting } from './meeting-evidence.js';
import { meetingStats } from './meeting-stats.js';
import { dayStart } from './meeting-support.js';

export interface MeetingsQuery {
  list(from: string, to: string): MeetingView[];
  stats(from: string, to: string, granularity: MeetingGranularity): MeetingStats;
}

/** Read-only views over local days [from, to); DB reads only, no MCP or AI. */
export function createMeetingsQuery(deps: {
  store: Pick<MeetingsStore, 'between'>;
  planner: Pick<PlannerRepo, 'get'>;
  timeZone: string;
}): MeetingsQuery {
  const views = (from: string, to: string) => deps.store
    .between(new Date(dayStart(from, deps.timeZone)).toISOString(), new Date(dayStart(to, deps.timeZone)).toISOString())
    .filter((record) => !record.excluded)
    .map((record) => {
      const task = record.taskId ? deps.planner.get(record.taskId) : null;
      return deriveMeeting(record, deps.timeZone, task ? { id: task.id, date: task.date } : null);
    });
  return {
    list: (from, to) => views(from, to).reverse(),
    stats: (from, to, granularity) => meetingStats(views(from, to), from, to, granularity),
  };
}
