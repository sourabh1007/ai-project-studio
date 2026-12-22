import type { MeetingBucket, MeetingGranularity, MeetingStats, MeetingView } from './meetings-contract.js';

const DAY_MS = 86_400_000;
const toTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);
export const addDays = (day: string, count: number) => toDay(toTime(day) + count * DAY_MS);

function bucketStart(day: string, granularity: MeetingGranularity): string {
  if (granularity === 'day') return day;
  if (granularity === 'month') return `${day.slice(0, 7)}-01`;
  return addDays(day, -((new Date(toTime(day)).getUTCDay() + 6) % 7));
}
function nextBucket(start: string, granularity: MeetingGranularity): string {
  if (granularity === 'day') return addDays(start, 1);
  if (granularity === 'week') return addDays(start, 7);
  const date = new Date(toTime(start));
  return toDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}
function bucketLabel(start: string, granularity: MeetingGranularity): string {
  const date = new Date(toTime(start));
  if (granularity === 'month') return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return granularity === 'week' ? `Week of ${day}` : day;
}

/** Totals and buckets over local days [from, to); unknown attendance is never counted as attended. */
export function meetingStats(views: MeetingView[], from: string, to: string, granularity: MeetingGranularity): MeetingStats {
  const buckets: MeetingBucket[] = [];
  const index = new Map<string, MeetingBucket>();
  for (let start = bucketStart(from, granularity); start < to; start = nextBucket(start, granularity)) {
    const bucket: MeetingBucket = {
      key: start, label: bucketLabel(start, granularity), start: start < from ? from : start,
      end: nextBucket(start, granularity) > to ? to : nextBucket(start, granularity),
      meetings: 0, attendedMinutes: { measured: 0, estimated: 0 }, talkSeconds: { measured: 0, estimated: 0 },
    };
    buckets.push(bucket);
    index.set(start, bucket);
  }
  const totals: MeetingStats['totals'] = {
    meetingsAttended: 0, meetingsUnknown: 0, meetingsOrganized: 0,
    attendedMinutes: { measured: 0, estimated: 0 }, talkSeconds: { measured: 0, estimated: 0 },
    talkMeetings: { measured: 0, estimated: 0 }, talkShare: null, talkShareMeetings: 0,
  };
  let mySpeech = 0;
  let allSpeech = 0;
  const topics = new Map<string, { topic: string; meetings: number }>();
  for (const view of views) {
    if (view.day < from || view.day >= to) continue;
    if (view.attendance === 'unknown') totals.meetingsUnknown++;
    if (view.attendance !== 'attended') continue;
    const bucket = index.get(bucketStart(view.day, granularity))!;
    totals.meetingsAttended++;
    bucket.meetings++;
    if (view.isOrganizer) totals.meetingsOrganized++;
    const minutes = view.attendedMinutes!;
    totals.attendedMinutes[minutes.confidence] += minutes.value;
    bucket.attendedMinutes[minutes.confidence] += minutes.value;
    if (view.talkSeconds) {
      totals.talkSeconds[view.talkSeconds.confidence] += view.talkSeconds.value;
      bucket.talkSeconds[view.talkSeconds.confidence] += view.talkSeconds.value;
      totals.talkMeetings[view.talkSeconds.confidence]++;
    }
    if (view.talkShare) {
      mySpeech += view.talkSeconds!.value;
      allSpeech += view.meetingSpeechSeconds!;
      totals.talkShareMeetings++;
    }
    for (const topic of new Set(view.topics.items.map((item) => item.toLowerCase()))) {
      const entry = topics.get(topic) ?? { topic: view.topics.items.find((item) => item.toLowerCase() === topic)!, meetings: 0 };
      entry.meetings++;
      topics.set(topic, entry);
    }
  }
  if (allSpeech > 0) totals.talkShare = Math.round((mySpeech / allSpeech) * 1000) / 1000;
  return {
    from, to, granularity, totals, buckets,
    topics: [...topics.values()].sort((a, b) => b.meetings - a.meetings || a.topic.localeCompare(b.topic)).slice(0, 10),
  };
}
