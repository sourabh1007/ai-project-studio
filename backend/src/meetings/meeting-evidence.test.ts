import { describe, expect, it } from 'vitest';
import type { MeetingRecord, MeetingView, TranscriptFacts } from './meetings-contract.js';
import { deriveMeeting, involvementLine, meetingNotes, sourceLabel } from './meeting-evidence.js';
import { addDays, meetingStats } from './meeting-stats.js';

const record = (patch: Partial<MeetingRecord> = {}): MeetingRecord => ({
  id: 'm1', eventId: 'e1', subject: 'Weekly sync', start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T10:00:00.000Z',
  isOrganizer: false, organizerName: 'Alex', joinUrl: 'https://teams/join/1', excluded: false,
  probe: { attendance: null, transcript: null, insights: null, count: 0, nextAt: null },
  attendance: null, transcript: null, insights: null, workiq: null, summary: null, summaryState: null, summaryAttempts: 0,
  taskDirty: false, taskId: null, updatedAt: '', ...patch,
});
const transcript = (patch: Partial<TranscriptFacts> = {}): TranscriptFacts => ({
  cues: 10, speakers: 4, totalSpeechSeconds: 3000, identified: true, mySeconds: 150, myTurns: 3, excerpt: [], ...patch,
});
const workiq = { attended: true, spoke: true, spokeMinutes: 12, topics: ['Budget'], contributions: ['Shared numbers'], actionItems: [] };

describe('meeting evidence precedence', () => {
  it('prefers attendance reports and transcripts as measured evidence', () => {
    const view = deriveMeeting(record({
      isOrganizer: true, attendance: { attended: true, seconds: 1500 }, transcript: transcript(), workiq,
      insights: { topics: ['Retries'], contributions: [], actionItems: ['Ship it'] },
      summary: { topics: [], contributions: ['Explained the retry design'], actionItems: [] },
    }), 'UTC', { id: 't1', date: '2026-12-18' });
    expect(view).toMatchObject({
      attendance: 'attended', attendanceSource: 'attendance-report', attendanceConfidence: 'measured',
      attendedMinutes: { value: 25, confidence: 'measured', source: 'attendance-report' },
      talkSeconds: { value: 150, confidence: 'measured', source: 'transcript' },
      talkShare: { value: 0.05, confidence: 'measured' }, turns: { value: 3 }, speakers: 4, meetingSpeechSeconds: 3000, speakerIdentified: true,
      topics: { items: ['Retries'], source: 'ai-insights' }, contributions: { items: ['Explained the retry design'], source: 'transcript-summary' },
      actionItems: { items: ['Ship it'], source: 'ai-insights' }, task: { id: 't1', date: '2026-12-18' }, day: '2026-12-18', scheduledMinutes: 60,
    });
    expect(view.evidence).toEqual(['calendar', 'attendance-report', 'transcript', 'ai-insights', 'workiq', 'transcript-summary']);
    expect(involvementLine(view)).toBe('Attended 25 min (measured) · spoke 2.5 min (5%, measured) · organizer');
  });

  it('falls back to transcript attendance, then WorkIQ estimates and the scheduled length', () => {
    const spoke = deriveMeeting(record({ transcript: transcript({ totalSpeechSeconds: 0 }) }), 'UTC');
    expect(spoke).toMatchObject({ attendance: 'attended', attendanceSource: 'transcript', talkShare: null,
      attendedMinutes: { value: 60, confidence: 'estimated', source: 'calendar', note: 'scheduled length' } });
    const estimated = deriveMeeting(record({ workiq, transcript: transcript({ identified: false, mySeconds: null, myTurns: null }) }), 'UTC');
    expect(estimated).toMatchObject({ attendance: 'attended', attendanceSource: 'workiq', attendanceConfidence: 'estimated',
      talkSeconds: { value: 720, confidence: 'estimated', source: 'workiq' }, turns: null, speakerIdentified: false,
      topics: { items: ['Budget'], source: 'workiq' } });
    expect(involvementLine(estimated)).toBe('Attended 1 h (estimated, scheduled length) · spoke 12 min (estimated)');
    const silent = deriveMeeting(record({ workiq: { ...workiq, spoke: false, spokeMinutes: null } }), 'UTC');
    expect(silent.talkSeconds).toEqual({ value: 0, confidence: 'estimated', source: 'workiq' });
    const unknownTalk = deriveMeeting(record({ workiq: { ...workiq, spoke: null, spokeMinutes: null } }), 'UTC');
    expect(unknownTalk.talkSeconds).toBeNull();
    const silentInvitee = deriveMeeting(record({ workiq: { ...workiq, attended: null, spoke: false, spokeMinutes: null } }), 'UTC');
    expect(silentInvitee).toMatchObject({ attendance: 'unknown', talkSeconds: null, attendedMinutes: null });
  });

  it('keeps unknown and absent attendance out of attended time', () => {
    const absent = deriveMeeting(record({ attendance: { attended: false, seconds: 0 } }), 'UTC');
    expect(absent).toMatchObject({ attendance: 'not-attended', attendedMinutes: null, attendanceConfidence: 'measured' });
    const invited = deriveMeeting(record({ transcript: transcript({ identified: false, mySeconds: null }) }), 'UTC');
    expect(invited).toMatchObject({ attendance: 'unknown', attendanceSource: null, attendanceConfidence: null, task: null });
    expect(involvementLine(invited)).toBe('speaker not identified in the transcript');
    expect(deriveMeeting(record({ transcript: transcript({ mySeconds: 0 }) }), 'UTC').attendance).toBe('unknown');
  });

  it('formats task notes with sources and estimates', () => {
    const view = deriveMeeting(record({ start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T10:30:00.000Z', workiq: {
      ...workiq, spokeMinutes: 0.5, actionItems: ['Send deck'] } }), 'UTC');
    expect(meetingNotes(view)).toBe([
      'Attended 1 h 30 min (estimated, scheduled length) · spoke 0.5 min (estimated)',
      'My contributions (M365 Copilot (WorkIQ), estimated):', '- Shared numbers',
      'Action items (M365 Copilot (WorkIQ), estimated):', '- Send deck',
      'Topics (M365 Copilot (WorkIQ), estimated):', '- Budget',
    ].join('\n'));
    const summarized = deriveMeeting(record({ transcript: transcript(), summary: { topics: ['Retries'], contributions: [], actionItems: [] } }), 'UTC');
    expect(meetingNotes(summarized)).toContain('Topics (AI summary of my transcript lines):');
    expect(sourceLabel('calendar')).toBe('Calendar');
  });
});

describe('meeting stats', () => {
  const view = (patch: Partial<MeetingView>): MeetingView => ({
    ...deriveMeeting(record(), 'UTC'), attendance: 'attended',
    attendedMinutes: { value: 60, confidence: 'estimated', source: 'calendar' }, ...patch,
  });

  it('splits measured and estimated totals by bucket and ranks topics', () => {
    const views = [
      view({ day: '2026-12-14', isOrganizer: true, attendedMinutes: { value: 30, confidence: 'measured', source: 'attendance-report' },
        talkSeconds: { value: 120, confidence: 'measured', source: 'transcript' }, talkShare: { value: 0.1, confidence: 'measured', source: 'transcript' },
        meetingSpeechSeconds: 1200, topics: { items: ['Retries', 'Budget'], source: 'ai-insights' } }),
      view({ day: '2026-12-16', talkSeconds: { value: 600, confidence: 'estimated', source: 'workiq' },
        topics: { items: ['retries', 'Retries'], source: 'workiq' } }),
      view({ day: '2026-12-22', topics: { items: ['Alpha'], source: 'workiq' } }),
      view({ day: '2026-12-17', attendance: 'unknown', attendedMinutes: null }),
      view({ day: '2026-12-17', attendance: 'not-attended', attendedMinutes: null }),
      view({ day: '2026-11-30' }),
    ];
    const stats = meetingStats(views, '2026-12-14', '2026-12-28', 'week');
    expect(stats.totals).toEqual({
      meetingsAttended: 3, meetingsUnknown: 1, meetingsOrganized: 1,
      attendedMinutes: { measured: 30, estimated: 120 }, talkSeconds: { measured: 120, estimated: 600 },
      talkMeetings: { measured: 1, estimated: 1 }, talkShare: 0.1, talkShareMeetings: 1,
    });
    expect(stats.buckets.map((bucket) => [bucket.key, bucket.label, bucket.start, bucket.end, bucket.meetings])).toEqual([
      ['2026-12-14', 'Week of Dec 14', '2026-12-14', '2026-12-21', 2], ['2026-12-21', 'Week of Dec 21', '2026-12-21', '2026-12-28', 1],
    ]);
    expect(stats.topics).toEqual([{ topic: 'Retries', meetings: 2 }, { topic: 'Alpha', meetings: 1 }, { topic: 'Budget', meetings: 1 }]);
  });

  it('builds clipped day and month buckets', () => {
    const days = meetingStats([], '2026-12-30', '2027-01-02', 'day');
    expect(days.buckets.map((bucket) => bucket.label)).toEqual(['Dec 30', 'Dec 31', 'Jan 1']);
    expect(days.totals.talkShare).toBeNull();
    const months = meetingStats([view({ day: '2026-02-10' })], '2026-01-15', '2026-03-10', 'month');
    expect(months.buckets.map((bucket) => [bucket.label, bucket.start, bucket.end, bucket.meetings])).toEqual([
      ['Jan 2026', '2026-01-15', '2026-02-01', 0], ['Feb 2026', '2026-02-01', '2026-03-01', 1], ['Mar 2026', '2026-03-01', '2026-03-10', 0],
    ]);
    const weeks = meetingStats([], '2026-12-16', '2026-12-18', 'week');
    expect(weeks.buckets).toHaveLength(1);
    expect(weeks.buckets[0]).toMatchObject({ key: '2026-12-14', start: '2026-12-16', end: '2026-12-18' });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
