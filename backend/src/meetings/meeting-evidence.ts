import type {
  EvidenceSource, Highlight, HighlightFacts, Measure, MeetingRecord, MeetingView,
} from './meetings-contract.js';
import { localDay } from './meeting-support.js';

const minutesBetween = (start: string, end: string) => Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60000));

function highlight(record: MeetingRecord, field: keyof HighlightFacts): Highlight {
  const sources: [EvidenceSource, HighlightFacts | null][] = [
    ['transcript-summary', record.summary], ['ai-insights', record.insights], ['workiq', record.workiq],
  ];
  for (const [source, facts] of sources) if (facts?.[field].length) return { items: facts[field], source };
  return { items: [], source: null };
}

/**
 * Applies evidence precedence: attendance report > transcript > WorkIQ for
 * attendance; report > scheduled length for minutes; transcript > WorkIQ for
 * talk time; summary > insights > WorkIQ for highlights.
 */
export function deriveMeeting(record: MeetingRecord, timeZone: string, task: { id: string; date: string } | null = null): MeetingView {
  const scheduledMinutes = minutesBetween(record.start, record.end);
  const transcript = record.transcript?.identified ? record.transcript : null;
  let attendance: MeetingView['attendance'] = 'unknown';
  let attendanceSource: EvidenceSource | null = null;
  if (record.attendance) {
    attendance = record.attendance.attended ? 'attended' : 'not-attended';
    attendanceSource = 'attendance-report';
  } else if (transcript && transcript.mySeconds! > 0) {
    attendance = 'attended';
    attendanceSource = 'transcript';
  } else if (record.workiq?.attended) {
    attendance = 'attended';
    attendanceSource = 'workiq';
  }
  const attended = attendance === 'attended';
  let attendedMinutes: Measure | null = null;
  if (record.attendance?.attended) {
    attendedMinutes = { value: Math.round(record.attendance.seconds / 6) / 10, confidence: 'measured', source: 'attendance-report' };
  } else if (attended) {
    attendedMinutes = { value: scheduledMinutes, confidence: 'estimated', source: 'calendar', note: 'scheduled length' };
  }
  let talkSeconds: Measure | null = null;
  if (transcript) talkSeconds = { value: transcript.mySeconds!, confidence: 'measured', source: 'transcript' };
  else if (record.workiq?.spokeMinutes != null) {
    talkSeconds = { value: Math.round(record.workiq.spokeMinutes * 60), confidence: 'estimated', source: 'workiq' };
  } else if (record.workiq?.spoke === false && record.workiq.attended) {
    talkSeconds = { value: 0, confidence: 'estimated', source: 'workiq' };
  }
  const evidence = new Set<EvidenceSource>(['calendar']);
  if (record.attendance) evidence.add('attendance-report');
  if (record.transcript) evidence.add('transcript');
  if (record.insights) evidence.add('ai-insights');
  if (record.workiq) evidence.add('workiq');
  if (record.summary) evidence.add('transcript-summary');
  return {
    id: record.id, subject: record.subject, start: record.start, end: record.end,
    day: localDay(record.start, timeZone), scheduledMinutes,
    isOrganizer: record.isOrganizer, organizerName: record.organizerName,
    attendance, attendanceSource,
    attendanceConfidence: attendanceSource ? attendanceSource === 'workiq' ? 'estimated' : 'measured' : null,
    attendedMinutes, talkSeconds,
    talkShare: transcript && transcript.totalSpeechSeconds > 0
      ? { value: Math.round((transcript.mySeconds! / transcript.totalSpeechSeconds) * 1000) / 1000, confidence: 'measured', source: 'transcript' }
      : null,
    turns: transcript ? { value: transcript.myTurns!, confidence: 'measured', source: 'transcript' } : null,
    speakers: record.transcript?.speakers ?? null,
    meetingSpeechSeconds: record.transcript?.totalSpeechSeconds ?? null,
    speakerIdentified: record.transcript ? record.transcript.identified : null,
    detailsPending: !record.excluded && record.probe.count === 0,
    topics: highlight(record, 'topics'), contributions: highlight(record, 'contributions'), actionItems: highlight(record, 'actionItems'),
    evidence: [...evidence], task,
  };
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes * 10) / 10} min`;
  const rounded = Math.round(minutes);
  return `${Math.floor(rounded / 60)} h${rounded % 60 ? ` ${rounded % 60} min` : ''}`;
}
const label = (measure: Measure) => measure.confidence === 'measured' ? 'measured'
  : measure.note ? `estimated, ${measure.note}` : 'estimated';

/** "Attended 60 min (estimated, scheduled length) · spoke 2.5 min (5%, measured)". */
export function involvementLine(view: MeetingView): string {
  const parts: string[] = [];
  if (view.attendedMinutes) parts.push(`Attended ${formatMinutes(view.attendedMinutes.value)} (${label(view.attendedMinutes)})`);
  if (view.talkSeconds) {
    const share = view.talkShare ? `${Math.round(view.talkShare.value * 100)}%, ` : '';
    parts.push(`spoke ${formatMinutes(view.talkSeconds.value / 60)} (${share}${label(view.talkSeconds)})`);
  } else if (view.speakerIdentified === false) parts.push('speaker not identified in the transcript');
  if (view.isOrganizer) parts.push('organizer');
  return parts.join(' · ');
}

const SOURCE_LABEL: Record<EvidenceSource, string> = {
  'attendance-report': 'Teams attendance report', transcript: 'Teams transcript', 'ai-insights': 'Teams AI insights',
  workiq: 'M365 Copilot (WorkIQ)', calendar: 'Calendar', 'transcript-summary': 'AI summary of my transcript lines',
};
export const sourceLabel = (source: EvidenceSource) => SOURCE_LABEL[source];

/** Task notes: involvement plus contributions, action items and topics with their sources. */
export function meetingNotes(view: MeetingView): string {
  const section = (title: string, value: Highlight) => value.items.length
    ? [`${title} (${sourceLabel(value.source!)}${value.source === 'workiq' ? ', estimated' : ''}):`, ...value.items.map((item) => `- ${item}`)]
    : [];
  return [
    involvementLine(view),
    ...section('My contributions', view.contributions),
    ...section('Action items', view.actionItems),
    ...section('Topics', view.topics),
  ].join('\n').slice(0, 2000);
}
