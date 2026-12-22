/**
 * Teams meeting involvement for the Task Tracker. Meetings come from the
 * user's calendar through Agency's MCP servers; exact facts (attendance
 * reports, transcripts) are "measured", M365 Copilot (WorkIQ) answers and the
 * scheduled length are "estimated". Every derived number records its source.
 */

export type MeetingServer = 'calendar' | 'workiq' | 'm365-user';
export interface McpCallOutcome { ok: boolean; text: string }
export type McpToolCall = (tool: string, args: Record<string, unknown>, timeoutMs: number) => Promise<McpCallOutcome>;

export interface MeetingAvailability { available: boolean; reason: string | null }

/** Data source port; the Agency adapter keeps one server process per callback and always closes it. */
export interface MeetingSource {
  availability(): MeetingAvailability;
  session<T>(server: MeetingServer, signal: AbortSignal, run: (call: McpToolCall) => Promise<T>): Promise<T>;
}

export interface MeetingIdentity { id: string; displayName: string; mail: string | null; upn: string | null }

export interface CalendarMeeting {
  eventId: string;
  subject: string;
  /** UTC ISO instants. */
  start: string;
  end: string;
  isOrganizer: boolean;
  organizerName: string | null;
  joinUrl: string;
  response: string;
  cancelled: boolean;
}

export type Confidence = 'measured' | 'estimated';
export type EvidenceSource = 'attendance-report' | 'transcript' | 'ai-insights' | 'workiq' | 'calendar' | 'transcript-summary';
export type ProbeResult = 'ok' | 'forbidden' | 'not-found' | 'unavailable' | 'too-large' | 'error';

export interface AttendanceFacts { attended: boolean; seconds: number }
export interface ExcerptLine { me: boolean; text: string }
export interface TranscriptFacts {
  cues: number;
  speakers: number;
  totalSpeechSeconds: number;
  /** False when no transcript speaker matched the user; talk numbers are then unknown, never 0. */
  identified: boolean;
  mySeconds: number | null;
  myTurns: number | null;
  /** My lines plus brief preceding context, kept only until summarized. */
  excerpt: ExcerptLine[];
}
export interface HighlightFacts { topics: string[]; contributions: string[]; actionItems: string[] }
export interface WorkIqFacts extends HighlightFacts {
  attended: boolean | null;
  spoke: boolean | null;
  spokeMinutes: number | null;
}

export interface MeetingRecord {
  /** Stable hash of the calendar event id. */
  id: string;
  eventId: string;
  subject: string;
  start: string;
  end: string;
  isOrganizer: boolean;
  organizerName: string | null;
  /** Kept locally for probes; never returned by the API. */
  joinUrl: string;
  /** Cancelled or declined: excluded from stats and tasks. */
  excluded: boolean;
  probe: {
    attendance: ProbeResult | null; transcript: ProbeResult | null; insights: ProbeResult | null;
    count: number;
    /** Epoch ms of the next probe, or null when probing is finished. */
    nextAt: number | null;
    /** Probe logic version that produced these results; older records are probed again. */
    version?: number;
    /** Consecutive probes that hit transient errors (throttling, upstream 5xx, timeouts). */
    errors?: number;
  };
  attendance: AttendanceFacts | null;
  transcript: TranscriptFacts | null;
  insights: HighlightFacts | null;
  workiq: WorkIqFacts | null;
  summary: HighlightFacts | null;
  summaryState: 'pending' | 'done' | 'failed' | null;
  summaryAttempts: number;
  taskDirty: boolean;
  taskId: string | null;
  updatedAt: string;
}

export interface Measure { value: number; confidence: Confidence; source: EvidenceSource; note?: string }
export interface Highlight { items: string[]; source: EvidenceSource | null }

export interface MeetingView {
  id: string;
  subject: string;
  start: string;
  end: string;
  /** Local calendar day of the start. */
  day: string;
  scheduledMinutes: number;
  isOrganizer: boolean;
  organizerName: string | null;
  attendance: 'attended' | 'not-attended' | 'unknown';
  attendanceSource: EvidenceSource | null;
  attendanceConfidence: Confidence | null;
  attendedMinutes: Measure | null;
  talkSeconds: Measure | null;
  talkShare: Measure | null;
  turns: Measure | null;
  speakers: number | null;
  /** Total transcript speech of all speakers (measured). */
  meetingSpeechSeconds: number | null;
  speakerIdentified: boolean | null;
  /** Attendance, transcript and insights have not been checked yet (the import is still running). */
  detailsPending: boolean;
  topics: Highlight;
  contributions: Highlight;
  actionItems: Highlight;
  evidence: EvidenceSource[];
  task: { id: string; date: string } | null;
}

export type MeetingGranularity = 'day' | 'week' | 'month';
export interface Split { measured: number; estimated: number }
export interface MeetingBucket {
  key: string;
  label: string;
  start: string;
  end: string;
  meetings: number;
  attendedMinutes: Split;
  talkSeconds: Split;
}
export interface MeetingStats {
  from: string;
  to: string;
  granularity: MeetingGranularity;
  totals: {
    meetingsAttended: number;
    /** Invited, but attendance could not be confirmed; not counted as attended. */
    meetingsUnknown: number;
    meetingsOrganized: number;
    attendedMinutes: Split;
    talkSeconds: Split;
    /** Meetings contributing talk time, by confidence. */
    talkMeetings: Split;
    /** Measured share of transcript speech; null without transcripts. */
    talkShare: number | null;
    talkShareMeetings: number;
  };
  buckets: MeetingBucket[];
  topics: { topic: string; meetings: number }[];
}

export interface MeetingSyncState {
  identity: MeetingIdentity | null;
  lastSyncAt: number | null;
  lastAskAt: number | null;
  failures: number;
  retryAfter: number;
}
export interface WorkIqDay {
  day: string;
  fingerprint: string;
  status: 'done' | 'failed';
  askedAt: number;
  retryAfter: number;
  failures: number;
}

export interface MeetingsStore {
  enabled(): boolean;
  setEnabled(value: boolean): void;
  state(): MeetingSyncState;
  saveState(state: MeetingSyncState): void;
  get(id: string): MeetingRecord | null;
  save(record: MeetingRecord): void;
  /** Records whose start falls in [fromIso, toIso), oldest first. */
  between(fromIso: string, toIso: string): MeetingRecord[];
  pendingProbes(now: number, limit: number): MeetingRecord[];
  pendingSummaries(limit: number): MeetingRecord[];
  dirtyTasks(limit: number): MeetingRecord[];
  day(day: string): WorkIqDay | null;
  saveDay(day: WorkIqDay): void;
}

export type MeetingsPhase = 'idle' | 'identity' | 'listing' | 'probing' | 'asking' | 'summarizing' | 'tasks';
export interface MeetingsProgress {
  meetings: number;
  attended: number;
  probesPending: number;
  daysPending: number;
  summariesPending: number;
}
export interface MeetingsStatus {
  enabled: boolean;
  available: boolean;
  unavailableReason: string | null;
  running: boolean;
  phase: MeetingsPhase;
  syncRequested: boolean;
  lastSyncAt: string | null;
  nextSyncAt: string | null;
  retryAt: string | null;
  lastError: string | null;
  importing: boolean;
  progress: MeetingsProgress;
  lookbackDays: number;
  workiqEnabled: boolean;
  summaryEnabled: boolean;
}

export interface MeetingsTracker {
  status(): MeetingsStatus;
  setEnabled(enabled: boolean): MeetingsStatus;
  requestSync(): MeetingsStatus;
  tick(signal: AbortSignal): Promise<void>;
  stop(): void;
}
