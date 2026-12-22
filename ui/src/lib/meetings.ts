/** Pure period and formatting helpers for the Task Tracker Meetings view. */
import type { MeetingGranularity, MeetingMeasure } from './types.js';

export type MeetingPeriod = 'week' | 'month' | 'year';

const toTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const short = (day: string, withYear = false) => new Date(toTime(day)).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
});

/** Local-day window [from, to) for a period offset from the one containing `today` (YYYY-MM-DD). */
export function meetingWindow(period: MeetingPeriod, offset: number, today: string): {
  from: string; to: string; granularity: MeetingGranularity; label: string;
} {
  const date = new Date(toTime(today));
  if (period === 'week') {
    const monday = toTime(today) - ((date.getUTCDay() + 6) % 7) * 86_400_000 + offset * 7 * 86_400_000;
    const from = toDay(monday);
    const to = toDay(monday + 7 * 86_400_000);
    return { from, to, granularity: 'day', label: `${short(from)} – ${short(toDay(monday + 6 * 86_400_000), true)}` };
  }
  if (period === 'month') {
    const from = toDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
    const to = toDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset + 1, 1));
    return { from, to, granularity: 'day', label: new Date(toTime(from)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  }
  const year = date.getUTCFullYear() + offset;
  return { from: `${year}-01-01`, to: `${year + 1}-01-01`, granularity: 'month', label: String(year) };
}

/** "2 h 15 m", "45 m", "0 m". */
export function formatMinutes(minutes: number): string {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (!hours) return `${rest} m`;
  return rest ? `${hours} h ${rest} m` : `${hours} h`;
}

/** Talk time: "45 s", "2.5 min", "1 h 5 m". */
export function formatTalk(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 6) / 10} min`;
  return formatMinutes(seconds / 60);
}

/** Accessible description of where a number came from. */
export function measureTitle(measure: MeetingMeasure): string {
  const sources: Record<MeetingMeasure['source'], string> = {
    'attendance-report': 'Teams attendance report', transcript: 'Teams transcript', 'ai-insights': 'Teams AI insights',
    workiq: 'M365 Copilot (WorkIQ)', calendar: 'Calendar', 'transcript-summary': 'AI summary of transcript',
  };
  return `${measure.confidence === 'measured' ? 'Measured' : 'Estimated'} from ${sources[measure.source]}${measure.note ? ` (${measure.note})` : ''}`;
}

/** Compact local time of an ISO instant ("09:30"). */
export function meetingTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
