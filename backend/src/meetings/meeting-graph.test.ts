import { describe, expect, it, vi } from 'vitest';
import type { McpCallOutcome, MeetingRecord } from './meetings-contract.js';
import {
  CALENDAR_SELECT, listCalendar, memoizeCalls, parseCalendarView, parseWorkIqAnswer, pickOccurrence, probeAttendance,
  probeInsights, probeTranscript, readIdentity, workIqQuestion,
} from './meeting-graph.js';

const me = { id: 'u1', displayName: 'Sourabh Jain', mail: 'me@contoso.com', upn: null };
const wrap = (body: unknown) => `Retrieved successfully.\n${JSON.stringify(body)}\nCorrelationId: c, TimeStamp: t`;
const ok = (body: unknown): McpCallOutcome => ({ ok: true, text: wrap(body) });
const fail = (text: string): McpCallOutcome => ({ ok: false, text });
const fake = (handler: (tool: string, args: Record<string, unknown>) => McpCallOutcome) =>
  vi.fn(async (tool: string, args: Record<string, unknown>) => handler(tool, args));
const record = (patch: Partial<MeetingRecord> = {}): MeetingRecord => ({
  id: 'm1', eventId: 'e1', subject: 'Weekly sync', start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T10:00:00.000Z',
  isOrganizer: false, organizerName: 'Alex', joinUrl: 'https://teams/join/1', excluded: false,
  probe: { attendance: null, transcript: null, insights: null, count: 0, nextAt: null },
  attendance: null, transcript: null, insights: null, workiq: null, summary: null, summaryState: null, summaryAttempts: 0,
  taskDirty: false, taskId: null, updatedAt: '', ...patch,
});
const event = (patch: Record<string, unknown> = {}) => ({
  id: 'e1', subject: 'Weekly sync', isOrganizer: true, isCancelled: false,
  start: { dateTime: '2026-12-18T09:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-18T10:00:00.0000000', timeZone: 'UTC' },
  onlineMeeting: { joinUrl: 'https://teams/join/1' }, organizer: { emailAddress: { name: 'Sourabh Jain', address: 'me@contoso.com' } },
  responseStatus: { response: 'organizer' }, ...patch,
});

describe('meeting graph calls', () => {
  it('memoizes identical requests within a pass', async () => {
    const call = fake(() => ({ ok: true, text: 'x' }));
    const memo = memoizeCalls(call);
    await memo('t', { a: 1 }, 1);
    await memo('t', { a: 1 }, 1);
    await memo('t', { a: 2 }, 1);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('reads the signed-in identity', async () => {
    expect(await readIdentity(fake(() => ok({ id: 'u1', displayName: 'Sourabh Jain', mail: 'me@contoso.com', userPrincipalName: 'upn@contoso.com' })), 1))
      .toEqual({ id: 'u1', displayName: 'Sourabh Jain', mail: 'me@contoso.com', upn: 'upn@contoso.com' });
    expect(await readIdentity(fake(() => ok({ id: 'u1', displayName: 'Sourabh Jain', mail: '' })), 1))
      .toEqual({ id: 'u1', displayName: 'Sourabh Jain', mail: null, upn: null });
    expect(await readIdentity(fake(() => ok({ displayName: 'x' })), 1)).toBeNull();
    expect(await readIdentity(fake(() => ok({ id: 'u1' })), 1)).toBeNull();
    expect(await readIdentity(fake(() => fail('Forbidden')), 1)).toBeNull();
  });

  it('parses Teams events from a calendar view and skips the rest', () => {
    const page = parseCalendarView(wrap({ '@odata.nextLink': 'next', value: [
      event(),
      event({ id: 'e2', subject: '', isOrganizer: undefined, isCancelled: true, organizer: null, responseStatus: null,
        start: { dateTime: '2026-12-18T09:00:00', timeZone: 'Asia/Kolkata' }, end: { dateTime: '2026-12-18T10:00:00', timeZone: 'Asia/Kolkata' } }),
      event({ id: 'e3', onlineMeeting: null }),
      event({ id: 'e4', start: { dateTime: 'bad' } }),
      event({ id: 'e5', end: { dateTime: '2026-12-18T08:00:00' } }),
      event({ id: null }),
      event({ id: 'e6', start: null }),
      'not an event',
    ] }));
    expect(page!.truncated).toBe(true);
    expect(page!.meetings).toEqual([
      { eventId: 'e1', joinUrl: 'https://teams/join/1', subject: 'Weekly sync', start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T10:00:00.000Z',
        isOrganizer: true, organizerName: 'Sourabh Jain', response: 'organizer', cancelled: false },
      { eventId: 'e2', joinUrl: 'https://teams/join/1', subject: '(No subject)', start: '2026-12-18T03:30:00.000Z', end: '2026-12-18T04:30:00.000Z',
        isOrganizer: false, organizerName: null, response: 'none', cancelled: true },
    ]);
    expect(parseCalendarView(wrap({ value: [] }))).toEqual({ meetings: [], truncated: false });
    expect(parseCalendarView(wrap({ error: 'x' }))).toBeNull();
  });

  it('lists windows in UTC, halving truncated pages and failing when the calendar is unreachable', async () => {
    const day = 86_400_000;
    const from = Date.parse('2026-12-01T00:00:00Z');
    const whole = (args: Record<string, unknown>) => args.startDateTime === new Date(from).toISOString() && args.endDateTime === new Date(from + 7 * day).toISOString();
    const call = fake((_tool, args) => ok({ value: [event({ id: String(args.startDateTime) })], ...(whole(args) ? { '@odata.nextLink': 'more' } : {}) }));
    const meetings = await listCalendar(call, from, from + 7 * day, 5);
    expect(call.mock.calls[0]).toEqual(['ListCalendarView', expect.objectContaining({ select: CALENDAR_SELECT, top: 200, timeZone: 'UTC' }), 5]);
    expect(meetings.map((meeting) => meeting.eventId)).toEqual([new Date(from).toISOString(), new Date(from + 3.5 * day).toISOString()]);
    const always = fake(() => ok({ value: [], '@odata.nextLink': 'more' }));
    expect(await listCalendar(always, from, from + 7 * day, 5)).toEqual([]);
    expect(always).toHaveBeenCalledTimes(127);
    const small = fake(() => ok({ value: [], '@odata.nextLink': 'more' }));
    await listCalendar(small, from, from + 7_200_000, 5);
    expect(small).toHaveBeenCalledTimes(3);
    await expect(listCalendar(fake(() => fail('down')), from, from + day, 5)).rejects.toThrow('Calendar view unavailable');
    await expect(listCalendar(fake(() => ok({ nope: 1 })), from, from + day, 5)).rejects.toThrow('Calendar view unavailable');
  });

  it('picks the occurrence nearest the meeting start', () => {
    const meeting = record();
    const items = [
      { id: 'far', meetingStartDateTime: '2026-12-11T09:00:00Z' },
      { id: 'late', meetingStartDateTime: '2026-12-18T09:20:00Z' },
      { id: 'near', meetingStartDateTime: '2026-12-18T09:02:00Z' },
      { id: 'untimed' },
    ];
    expect(pickOccurrence(items, meeting, ['meetingStartDateTime'])!.id).toBe('near');
    expect(pickOccurrence([{ id: 'b', startDateTime: '2026-12-18T09:00:00' }], meeting, ['createdDateTime', 'startDateTime'])!.id).toBe('b');
    expect(pickOccurrence([items[0]!], meeting, ['meetingStartDateTime'])).toBeNull();
    expect(pickOccurrence([{ id: 'only' }], meeting, ['x'])!.id).toBe('only');
    expect(pickOccurrence([{ id: 'a' }, { id: 'b' }], meeting, ['x'])).toBeNull();
  });
});

describe('attendance probes', () => {
  const report = (id: string, records: unknown[], extra = {}) => ({ id, attendanceRecords: records, ...extra });
  const reports = [{ id: 'r1', meetingStartDateTime: '2026-12-11T09:00:00Z' }, { id: 'r2', meetingStartDateTime: '2026-12-18T09:01:00Z' }];

  it('asks for every meeting with the join URL alone and never retries with an organizer id for others\' meetings', async () => {
    const call = fake(() => fail('(Forbidden)'));
    expect(await probeAttendance(call, record(), me, 1)).toEqual({ result: 'forbidden', facts: null });
    expect(call.mock.calls.map((entry) => entry[1])).toEqual([{ joinWebUrl: 'https://teams/join/1' }]);
  });

  it('retries the user\'s own meeting with the organizer id and keeps those arguments for follow-ups', async () => {
    const call = fake((_tool, args) => !args.organizerUserId ? fail('(Forbidden)')
      : args.attendanceReportId === 'r2' ? ok({ selectedReport: report('r2', [{ identityId: 'u1', totalAttendanceInSeconds: 60 }]) })
        : ok({ allReports: reports, selectedReport: report('r1', []) }));
    expect(await probeAttendance(call, record({ isOrganizer: true }), me, 1)).toEqual({ result: 'ok', facts: { attended: true, seconds: 60 } });
    expect(call.mock.calls.map((entry) => entry[1])).toEqual([
      { joinWebUrl: 'https://teams/join/1' },
      { joinWebUrl: 'https://teams/join/1', organizerUserId: 'u1' },
      { joinWebUrl: 'https://teams/join/1', organizerUserId: 'u1', attendanceReportId: 'r2' },
    ]);
    const timeout = fake(() => fail('timeout'));
    expect(await probeAttendance(timeout, record({ isOrganizer: true }), me, 1)).toEqual({ result: 'error', facts: null });
    expect(timeout).toHaveBeenCalledOnce();
  });

  it('measures attendance from the matching report, re-reading it when another one is selected', async () => {
    const call = fake((_tool, args) => args.attendanceReportId === 'r2'
      ? ok({ selectedReport: report('r2', [
        { identityId: 'u1', totalAttendanceInSeconds: 1500 }, { displayName: 'Jain, Sourabh', totalAttendanceInSeconds: 'x' },
        { emailAddress: 'other@contoso.com', totalAttendanceInSeconds: 900 },
      ]) })
      : ok({ allReports: reports, selectedReport: report('r1', []) }));
    expect(await probeAttendance(call, record({ isOrganizer: true }), me, 1)).toEqual({ result: 'ok', facts: { attended: true, seconds: 1500 } });
    expect(call.mock.calls[0]![1]).toEqual({ joinWebUrl: 'https://teams/join/1' });
  });

  it('records absence, truncation and unavailable reports', async () => {
    const organizer = record({ isOrganizer: true });
    const selected = (selectedReport: unknown) => fake(() => ok({ allReports: [reports[1]], selectedReport }));
    expect(await probeAttendance(selected(report('r2', [{ emailAddress: 'other@contoso.com', totalAttendanceInSeconds: 60 }])), organizer, me, 1))
      .toEqual({ result: 'ok', facts: { attended: false, seconds: 0 } });
    expect(await probeAttendance(selected(report('r2', [], { recordsTruncated: true })), organizer, me, 1)).toEqual({ result: 'unavailable', facts: null });
    expect(await probeAttendance(fake(() => fail('(Forbidden)')), organizer, me, 1)).toEqual({ result: 'forbidden', facts: null });
    expect(await probeAttendance(fake(() => ({ ok: true, text: 'no json' })), organizer, me, 1)).toEqual({ result: 'unavailable', facts: null });
    expect(await probeAttendance(fake(() => ok({ allReports: [] })), organizer, me, 1)).toEqual({ result: 'not-found', facts: null });
    const second = (reply: McpCallOutcome) => fake((_tool, args) => args.attendanceReportId ? reply : ok({ allReports: reports }));
    expect(await probeAttendance(second(fail('NotFound')), organizer, me, 1)).toEqual({ result: 'not-found', facts: null });
    expect(await probeAttendance(second(ok({ other: 1 })), organizer, me, 1)).toEqual({ result: 'unavailable', facts: null });
  });
});

describe('transcript probes', () => {
  const limits = { timeoutMs: 1, maxChars: 10_000, excerptChars: 1000 };
  const vtt = 'WEBVTT\r\n\r\n00:00:00.000 --> 00:00:30.000\r\n<v Alex>Hi\r\n\r\n00:00:30.000 --> 00:00:40.000\r\n<v Sourabh Jain>Done';

  it('measures talk time from the occurrence transcript', async () => {
    const call = fake((_tool, args) => args.transcriptId === 't2'
      ? ok({ selectedTranscript: { id: 't2', content: vtt } })
      : ok({ allTranscripts: [{ id: 't1', createdDateTime: '2026-12-11T09:00:00Z' }, { id: 't2', createdDateTime: '2026-12-18T09:00:30Z' }],
        selectedTranscript: { id: 't1', content: 'old' } }));
    const result = await probeTranscript(call, record({ isOrganizer: true }), me, limits);
    expect(result.result).toBe('ok');
    expect(result.facts).toMatchObject({ identified: true, mySeconds: 10, totalSpeechSeconds: 40, myTurns: 1 });
    expect(call.mock.calls[1]![1]).toEqual({ joinWebUrl: 'https://teams/join/1', transcriptId: 't2' });
  });

  it('treats permission, missing and unusable transcripts as unavailable', async () => {
    const meeting = record();
    const selected = (content: unknown) => fake(() => ok({ allTranscripts: [{ id: 't' }], selectedTranscript: { id: 't', content } }));
    expect(await probeTranscript(fake(() => fail('Forbidden')), meeting, me, limits)).toEqual({ result: 'forbidden', facts: null });
    expect(await probeTranscript(fake(() => ok({ allTranscripts: [] })), meeting, me, limits)).toEqual({ result: 'not-found', facts: null });
    expect(await probeTranscript(selected(42), meeting, me, limits)).toEqual({ result: 'unavailable', facts: null });
    expect(await probeTranscript(selected('no cues'), meeting, me, limits)).toEqual({ result: 'unavailable', facts: null });
    expect(await probeTranscript(selected(`${vtt}${'x'.repeat(10_000)}`), meeting, me, limits)).toEqual({ result: 'too-large', facts: null });
    const second = (reply: McpCallOutcome) => fake((_tool, args) => args.transcriptId ? reply : ok({ allTranscripts: [{ id: 't' }] }));
    expect(await probeTranscript(second(fail('timeout')), meeting, me, limits)).toEqual({ result: 'error', facts: null });
    expect(await probeTranscript(second(ok({})), meeting, me, limits)).toEqual({ result: 'unavailable', facts: null });
  });
});

describe('insight probes', () => {
  const detail = {
    meetingNotes: [{ title: 'Retry design', text: 'x' }, { text: 'Release plan' }],
    actionItems: [{ text: 'Ship retries', ownerDisplayName: 'Sourabh Jain' }, { text: 'Review docs', ownerDisplayName: 'Alex' }, { title: 'Book room' }],
  };
  const expected = { topics: ['Retry design', 'Release plan'], contributions: [], actionItems: ['Ship retries', 'Book room'] };

  it('reads notes and my action items from inline, selected or follow-up insights', async () => {
    const meeting = record();
    expect(await probeInsights(fake(() => ok({ allInsights: [{ id: 'i', ...detail }] })), meeting, me, 1)).toEqual({ result: 'ok', facts: expected });
    expect(await probeInsights(fake(() => ok({ allInsights: [{ id: 'i' }], selectedInsight: detail })), meeting, me, 1)).toEqual({ result: 'ok', facts: expected });
    const follow = (body: unknown) => fake((_tool, args) => args.aiInsightId === 'i' ? ok(body) : ok({ allInsights: [{ id: 'i' }] }));
    expect(await probeInsights(follow({ selectedInsight: detail }), meeting, me, 1)).toEqual({ result: 'ok', facts: expected });
    expect(await probeInsights(follow({ insight: { actionItems: [] } }), meeting, me, 1))
      .toEqual({ result: 'ok', facts: { topics: [], contributions: [], actionItems: [] } });
    expect(await probeInsights(follow({}), meeting, me, 1)).toEqual({ result: 'unavailable', facts: null });
  });

  it('treats permission and missing insights as unavailable', async () => {
    const meeting = record();
    expect(await probeInsights(fake(() => fail('Forbidden')), meeting, me, 1)).toEqual({ result: 'forbidden', facts: null });
    expect(await probeInsights(fake(() => ok({ allInsights: [] })), meeting, me, 1)).toEqual({ result: 'not-found', facts: null });
    expect(await probeInsights(fake(() => ok({ allInsights: [{ createdDateTime: 'bad' }] })), meeting, me, 1))
      .toEqual({ result: 'unavailable', facts: null });
  });
});

describe('WorkIQ estimates', () => {
  const meetings = [
    record({ id: 'a', subject: 'Weekly sync', start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T10:00:00.000Z' }),
    record({ id: 'b', subject: 'Design review for retries', start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T09:30:00.000Z' }),
    record({ id: 'c', subject: 'Planning', start: '2026-12-18T12:00:00.000Z', end: '2026-12-18T12:30:00.000Z' }),
    record({ id: 'd', subject: 'Customer escalation bridge', start: '2026-12-18T15:00:00.000Z', end: '2026-12-18T15:30:00.000Z' }),
  ];

  it('asks for one local day as JSON', () => {
    expect(workIqQuestion('2026-12-18', 'Asia/Kolkata')).toContain('joined on 2026-12-18 (Asia/Kolkata time)');
  });

  it('matches untrusted answers to calendar meetings and clamps estimates', () => {
    const reply = `Sure!\n\`\`\`json\n${JSON.stringify([
      { subject: '[Design review](https://x) – retries', start: '2026-12-18T14:31:00+05:30', attended: 'yes', spoke: 'no', spokeMinutes: 99,
        topics: ['Retry [policy](https://y)', { title: 'Rollout' }], myContributions: ['Proposed backoff'], actionItems: [{ text: 'Write doc' }] },
      { subject: 'Weekly team sync', start: '2026-12-18T14:35:00+05:30', attended: true, spoke: true, spokeMinutes: -4 },
      { subject: 'Plan', start: '2026-12-18T17:30:00+05:30', attended: 'maybe', spokeMinutes: 'abc' },
      { subject: 'customer escalation bridge' },
      { subject: 'Unknown meeting', start: '2026-12-18T23:00:00Z' },
      { subject: 'Customer escalation bridge', start: 'garbage' },
      { start: '2026-12-18T09:00:00Z' },
    ])}\n\`\`\``;
    const matches = parseWorkIqAnswer(reply, meetings, 'Asia/Kolkata');
    expect([...matches.keys()].sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(matches.get('b')).toEqual({ attended: true, spoke: false, spokeMinutes: 30, topics: ['Retry policy', 'Rollout'],
      contributions: ['Proposed backoff'], actionItems: ['Write doc'] });
    expect(matches.get('a')).toMatchObject({ attended: true, spoke: true, spokeMinutes: 0, topics: [] });
    expect(matches.get('c')).toMatchObject({ attended: null, spoke: null, spokeMinutes: null });
    expect(matches.get('d')).toMatchObject({ attended: null });
    expect(parseWorkIqAnswer('I could not find meetings.', meetings, 'UTC').size).toBe(0);
  });
});
