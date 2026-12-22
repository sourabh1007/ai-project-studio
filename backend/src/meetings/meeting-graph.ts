import { z } from 'zod';
import type {
  AttendanceFacts, CalendarMeeting, HighlightFacts, McpCallOutcome, McpToolCall, MeetingIdentity,
  MeetingRecord, ProbeResult, TranscriptFacts, WorkIqFacts,
} from './meetings-contract.js';
import {
  classifyFailure, clean, cleanList, extractJsonArray, extractJsonObject, isMe, similarity, zonedToUtc,
} from './meeting-support.js';
import { parseVtt, talkStats } from './vtt-talk-stats.js';

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(object).filter((item): item is Json => !!item) : [];
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;

export const CALENDAR_SELECT = 'id,subject,start,end,isOnlineMeeting,onlineMeeting,organizer,responseStatus,isCancelled,isOrganizer';

/** Reuses identical requests within one pass (recurring series share a join URL). */
export function memoizeCalls(call: McpToolCall): McpToolCall {
  const cache = new Map<string, Promise<McpCallOutcome>>();
  return (tool, args, timeoutMs) => {
    const key = JSON.stringify([tool, args]);
    if (!cache.has(key)) cache.set(key, call(tool, args, timeoutMs));
    return cache.get(key)!;
  };
}

export async function readIdentity(call: McpToolCall, timeoutMs: number): Promise<MeetingIdentity | null> {
  const reply = await call('GetMyDetails', { select: 'id,displayName,mail,userPrincipalName' }, timeoutMs);
  const body = reply.ok ? extractJsonObject(reply.text) : null;
  const id = text(body?.id);
  const displayName = text(body?.displayName);
  if (!id || !displayName) return null;
  return { id, displayName, mail: text(body?.mail), upn: text(body?.userPrincipalName) };
}

function instant(value: unknown): number | null {
  const slot = object(value);
  const dateTime = text(slot?.dateTime);
  return dateTime ? zonedToUtc(dateTime, text(slot?.timeZone)) : null;
}

/** Teams events from a calendar view reply; non-Teams and unparseable events are skipped. */
export function parseCalendarView(reply: string): { meetings: CalendarMeeting[]; truncated: boolean } | null {
  const body = extractJsonObject(reply);
  if (!body || !Array.isArray(body.value)) return null;
  const meetings: CalendarMeeting[] = [];
  for (const event of list(body.value)) {
    const eventId = text(event.id);
    const joinUrl = text(object(event.onlineMeeting)?.joinUrl);
    const start = instant(event.start);
    const end = instant(event.end);
    if (!eventId || !joinUrl || start === null || end === null || end < start) continue;
    const organizer = object(object(event.organizer)?.emailAddress);
    meetings.push({
      eventId, joinUrl, subject: clean(event.subject, 200) || '(No subject)',
      start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      isOrganizer: event.isOrganizer === true, organizerName: clean(organizer?.name, 200) || null,
      response: clean(object(event.responseStatus)?.response, 40) || 'none', cancelled: event.isCancelled === true,
    });
  }
  return { meetings, truncated: typeof body['@odata.nextLink'] === 'string' };
}

/** Lists a window, halving it while the page is truncated (bounded depth). Throws when the calendar is unreachable. */
export async function listCalendar(call: McpToolCall, from: number, to: number, timeoutMs: number, depth = 0): Promise<CalendarMeeting[]> {
  const reply = await call('ListCalendarView', {
    startDateTime: new Date(from).toISOString(), endDateTime: new Date(to).toISOString(),
    select: CALENDAR_SELECT, top: 200, timeZone: 'UTC',
  }, timeoutMs);
  const page = reply.ok ? parseCalendarView(reply.text) : null;
  if (!page) throw new Error('Calendar view unavailable');
  if (!page.truncated || depth >= 6 || to - from <= 3_600_000) return page.meetings;
  const middle = from + Math.floor((to - from) / 2);
  return [...await listCalendar(call, from, middle, timeoutMs, depth + 1), ...await listCalendar(call, middle, to, timeoutMs, depth + 1)];
}

/** The report/transcript/insight of this occurrence: nearest start within the meeting ±2 h. */
export function pickOccurrence(items: Json[], record: Pick<MeetingRecord, 'start' | 'end'>, startKeys: string[]): Json | null {
  const start = Date.parse(record.start);
  const end = Date.parse(record.end);
  let best: Json | null = null;
  let distance = Infinity;
  let timed = false;
  for (const item of items) {
    const at = startKeys.map((key) => text(item[key])).find(Boolean);
    const time = at ? zonedToUtc(at, 'UTC') : null;
    if (time === null) continue;
    timed = true;
    if (time < start - 7_200_000 || time > end + 7_200_000) continue;
    if (Math.abs(time - start) < distance) { distance = Math.abs(time - start); best = item; }
  }
  return best ?? (!timed && items.length === 1 ? items[0]! : null);
}

async function envelope(call: McpToolCall, tool: string, args: Json, timeoutMs: number): Promise<{ result: ProbeResult; body: Json | null }> {
  const reply = await call(tool, args, timeoutMs);
  if (!reply.ok) return { result: classifyFailure(reply.text), body: null };
  const body = extractJsonObject(reply.text);
  return body ? { result: 'ok', body } : { result: 'unavailable', body: null };
}

/**
 * Calls with the join URL alone (the server resolves the meeting for the signed-in
 * user); only for the user's own meetings, a refused or empty lookup is retried
 * with the organizer id. Follow-up calls reuse whichever arguments worked.
 */
async function firstEnvelope(call: McpToolCall, tool: string, record: MeetingRecord, identity: MeetingIdentity, timeoutMs: number):
  Promise<{ result: ProbeResult; body: Json | null; args: Json }> {
  const plain: Json = { joinWebUrl: record.joinUrl };
  const first = await envelope(call, tool, plain, timeoutMs);
  if (first.body || !record.isOrganizer || (first.result !== 'forbidden' && first.result !== 'not-found')) return { ...first, args: plain };
  const owned: Json = { ...plain, organizerUserId: identity.id };
  return { ...await envelope(call, tool, owned, timeoutMs), args: owned };
}

/** Exact attendance from the meeting's attendance report, when Graph lets the user read it (usually organizers). */
export async function probeAttendance(call: McpToolCall, record: MeetingRecord, identity: MeetingIdentity, timeoutMs: number):
  Promise<{ result: ProbeResult; facts: AttendanceFacts | null }> {
  const tool = 'GetOnlineMeetingAttendanceReports';
  const first = await firstEnvelope(call, tool, record, identity, timeoutMs);
  if (!first.body) return { result: first.result, facts: null };
  const chosen = pickOccurrence(list(first.body.allReports), record, ['meetingStartDateTime']);
  if (!chosen) return { result: 'not-found', facts: null };
  let report = object(first.body.selectedReport);
  if (text(report?.id) !== text(chosen.id)) {
    const second = await envelope(call, tool, { ...first.args, attendanceReportId: chosen.id }, timeoutMs);
    report = object(second.body?.selectedReport);
    if (!report) return { result: second.result === 'ok' ? 'unavailable' : second.result, facts: null };
  }
  const mine = list(report!.attendanceRecords).filter((entry) => entry.identityId === identity.id
    || isMe(identity, text(entry.displayName), text(entry.emailAddress)));
  if (!mine.length && report!.recordsTruncated === true) return { result: 'unavailable', facts: null };
  const seconds = mine.reduce((sum, entry) => sum + Math.max(0, Number(entry.totalAttendanceInSeconds) || 0), 0);
  return { result: 'ok', facts: { attended: seconds > 0, seconds: Math.round(seconds) } };
}

/** Exact talk time from the meeting transcript, when Graph lets the user read it. */
export async function probeTranscript(call: McpToolCall, record: MeetingRecord, identity: MeetingIdentity,
  limits: { timeoutMs: number; maxChars: number; excerptChars: number }): Promise<{ result: ProbeResult; facts: TranscriptFacts | null }> {
  const tool = 'GetOnlineMeetingTranscripts';
  const first = await firstEnvelope(call, tool, record, identity, limits.timeoutMs);
  if (!first.body) return { result: first.result, facts: null };
  const chosen = pickOccurrence(list(first.body.allTranscripts), record, ['createdDateTime', 'startDateTime']);
  if (!chosen) return { result: 'not-found', facts: null };
  let selected = object(first.body.selectedTranscript);
  if (text(selected?.id) !== text(chosen.id)) {
    const second = await envelope(call, tool, { ...first.args, transcriptId: chosen.id }, limits.timeoutMs);
    selected = object(second.body?.selectedTranscript);
    if (!selected) return { result: second.result === 'ok' ? 'unavailable' : second.result, facts: null };
  }
  const content = selected!.content;
  if (typeof content !== 'string' || !content.includes('-->')) return { result: 'unavailable', facts: null };
  if (content.length > limits.maxChars) return { result: 'too-large', facts: null };
  return { result: 'ok', facts: talkStats(parseVtt(content), identity, limits.excerptChars) };
}

function insightFacts(detail: Json, identity: MeetingIdentity): HighlightFacts {
  const actions = list(detail.actionItems).filter((item) => !text(item.ownerDisplayName)
    || isMe(identity, text(item.ownerDisplayName)));
  return {
    topics: cleanList(list(detail.meetingNotes).map((note) => note.title ?? note.text), 6),
    contributions: [], actionItems: cleanList(actions, 6),
  };
}

/** Copilot meeting notes and action items, when the meeting has AI insights the user can read. */
export async function probeInsights(call: McpToolCall, record: MeetingRecord, identity: MeetingIdentity, timeoutMs: number):
  Promise<{ result: ProbeResult; facts: HighlightFacts | null }> {
  const tool = 'GetOnlineMeetingAiInsights';
  const first = await firstEnvelope(call, tool, record, identity, timeoutMs);
  if (!first.body) return { result: first.result, facts: null };
  const chosen = pickOccurrence(list(first.body.allInsights), record, ['createdDateTime', 'startDateTime']);
  if (!chosen) return { result: 'not-found', facts: null };
  const detailed = (value: Json | null) => value && (Array.isArray(value.meetingNotes) || Array.isArray(value.actionItems)) ? value : null;
  let detail = detailed(chosen) ?? detailed(object(first.body.selectedInsight));
  if (!detail && text(chosen.id)) {
    const second = await envelope(call, tool, { ...first.args, aiInsightId: chosen.id }, timeoutMs);
    detail = detailed(object(second.body?.selectedInsight)) ?? detailed(object(second.body?.insight));
  }
  if (!detail) return { result: 'unavailable', facts: null };
  return { result: 'ok', facts: insightFacts(detail, identity) };
}

export function workIqQuestion(day: string, timeZone: string): string {
  return [
    `List the Microsoft Teams meetings I actually joined on ${day} (${timeZone} time), not meetings I was only invited to.`,
    'For each give: subject, start time (ISO 8601 with offset), whether I attended, whether I spoke, roughly how many minutes I spoke,',
    'the main topics, and my contributions or action items assigned to me.',
    'Answer only as a JSON array with keys subject,start,attended,spoke,spokeMinutes,topics,myContributions,actionItems. Use [] if none.',
  ].join(' ');
}

const flag = z.preprocess((value) => typeof value === 'string' ? /^(yes|true)$/i.test(value) ? true : /^(no|false)$/i.test(value) ? false : null : value,
  z.boolean().nullable()).catch(null);
const answerSchema = z.object({
  subject: z.string().min(1).max(500),
  start: z.string().max(100).nullable().catch(null),
  attended: flag,
  spoke: flag,
  spokeMinutes: z.coerce.number().finite().nullable().catch(null),
  topics: z.unknown(),
  myContributions: z.unknown(),
  actionItems: z.unknown(),
}).partial({ start: true, attended: true, spoke: true, spokeMinutes: true, topics: true, myContributions: true, actionItems: true });

/**
 * Untrusted, AI-estimated answers matched to the day's calendar meetings by
 * start time (±20 min) and subject similarity; unmatched answers are dropped.
 */
export function parseWorkIqAnswer(reply: string, meetings: MeetingRecord[], timeZone: string): Map<string, WorkIqFacts> {
  const matched = new Map<string, WorkIqFacts>();
  for (const raw of extractJsonArray(reply) ?? []) {
    const parsed = answerSchema.safeParse(raw);
    if (!parsed.success) continue;
    const answer = parsed.data;
    const at = answer.start ? zonedToUtc(answer.start, timeZone) : null;
    const subject = clean(answer.subject, 500);
    const near = (meeting: MeetingRecord, window: number) => at !== null && Math.abs(at - Date.parse(meeting.start)) <= window;
    // An exact start time identifies the meeting even when the subject is paraphrased.
    const exact = meetings.filter((meeting) => !matched.has(meeting.id) && near(meeting, 300_000));
    let best: MeetingRecord | null = exact.length === 1 ? exact[0]! : null;
    let score = 0;
    for (const meeting of best ? [] : meetings) {
      if (matched.has(meeting.id)) continue;
      const close = near(meeting, 1_200_000);
      const alike = similarity(subject, meeting.subject);
      const candidate = close ? alike + 1 : alike;
      if ((close ? alike >= 0.3 : alike >= 0.8) && candidate > score) { best = meeting; score = candidate; }
    }
    if (!best) continue;
    const scheduled = Math.max(0, (Date.parse(best.end) - Date.parse(best.start)) / 60000);
    matched.set(best.id, {
      attended: answer.attended ?? null, spoke: answer.spoke ?? null,
      spokeMinutes: answer.spokeMinutes == null ? null : Math.round(Math.min(scheduled, Math.max(0, answer.spokeMinutes)) * 10) / 10,
      topics: cleanList(answer.topics, 6), contributions: cleanList(answer.myContributions, 6), actionItems: cleanList(answer.actionItems, 6),
    });
  }
  return matched;
}
