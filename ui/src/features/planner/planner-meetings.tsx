import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useApi } from '../../app/api-context.js';
import { Button } from '../../components/ui.js';
import {
  ActivityIcon, AiIcon, CalendarIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, CommentIcon, InfoIcon, RefreshIcon, TagIcon,
} from '../../components/icons.js';
import { Kpi, TrendChart, UsageBarRow, UsageSection, UsageStackedColumns } from '../usage/usage-charts.js';
import { useVisibleInterval } from '../../hooks/use-visible-interval.js';
import { todayIso } from '../../lib/planner-dates.js';
import { formatMinutes, formatTalk, measureTitle, meetingTime, meetingWindow, type MeetingPeriod } from '../../lib/meetings.js';
import type { MeetingHighlight, MeetingMeasure, MeetingStats, MeetingView, MeetingsStatus } from '../../lib/types.js';
import './planner-meetings.css';
import { meetingSyncNotification } from '../notifications/notification-events.js';
import { useTransitionNotification } from '../notifications/use-transition-notification.js';

const PERIODS: { id: MeetingPeriod; label: string }[] = [{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'year', label: 'Year' }];
const PHASES: Record<MeetingsStatus['phase'], string> = {
  idle: 'Waiting for the next sync', identity: 'Checking your Microsoft account', listing: 'Reading your calendar',
  probing: 'Reading attendance reports and transcripts', asking: 'Asking M365 Copilot for estimates',
  summarizing: 'Summarizing your contributions', tasks: 'Updating Task Tracker tasks',
};
const HIGHLIGHT_SOURCE: Record<string, string> = {
  'transcript-summary': 'AI summary of your transcript lines', 'ai-insights': 'Teams AI insights', workiq: 'M365 Copilot (estimated)',
};

/** Teams meeting involvement: opt-in, sync status, period stats and the meeting list. */
export function PlannerMeetings({ onOpenTask }: { onOpenTask: (date: string) => void }) {
  const api = useApi();
  const [status, setStatus] = useState<MeetingsStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [period, setPeriod] = useState<MeetingPeriod>('week');
  const [offset, setOffset] = useState(0);
  const window = useMemo(() => meetingWindow(period, offset, todayIso()), [period, offset]);
  const [data, setData] = useState<{ key: string; stats?: MeetingStats; meetings?: MeetingView[]; error?: string }>({ key: '' });

  const refreshStatus = useCallback(() => api.meetingsStatus().then((next) => {
    setStatus(next);
    setStatusError(null);
  }, () => setStatusError('Meeting tracking status is unavailable.')), [api]);
  useTransitionNotification(status, meetingSyncNotification);
  useEffect(() => { void refreshStatus(); }, [refreshStatus]);
  const syncing = Boolean(status?.enabled && status.available && (status.running || status.importing || status.syncRequested));
  // Poll only while a pass or the import is in progress and the window is visible.
  useVisibleInterval(() => void refreshStatus(), syncing ? 5000 : null);

  const progress = status?.progress;
  // Every progress counter is part of the revision: finished probes add transcripts, talk time and topics
  // without changing the meeting or attended counts, and the list must refresh for them too.
  const revision = status ? [status.lastSyncAt, progress!.meetings, progress!.attended, progress!.probesPending, progress!.daysPending,
    progress!.summariesPending].join('|') : '';
  const key = JSON.stringify([window.from, window.to, window.granularity, revision]);
  const enabled = Boolean(status?.enabled && status.available);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    Promise.all([api.meetingStats(window.from, window.to, window.granularity), api.listMeetings(window.from, window.to)])
      .then(([stats, meetings]) => { if (current) setData({ key, stats, meetings }); },
        () => { if (current) setData((previous) => ({ ...previous, key, error: 'Meetings could not be loaded.' })); });
    return () => { current = false; };
  }, [api, enabled, key, window]);

  const run = async (action: () => Promise<MeetingsStatus>, failure: string) => {
    setBusy(true);
    try {
      setStatus(await action());
      setStatusError(null);
    } catch { setStatusError(failure); } finally { setBusy(false); }
  };

  if (!status) {
    return <section className="meetings" aria-label="Meetings">
      {statusError ? <p role="alert" className="error-text">{statusError}</p> : <p role="status" className="muted">Loading meetings…</p>}
    </section>;
  }
  if (!status.available) {
    return <section className="meetings" aria-label="Meetings">
      <div className="meetings-intro is-unavailable">
        <span className="meetings-intro-icon" aria-hidden="true"><InfoIcon size={22} /></span>
        <div>
          <h2>Meeting tracking is unavailable</h2>
          <p>{status.unavailableReason}</p>
          <p className="muted">It reads Teams meetings through the Agency CLI (Microsoft internal), signed in to your Microsoft 365 account.
            Copilot-only and Claude-only setups cannot read Teams meetings; your tasks are unaffected.</p>
        </div>
      </div>
    </section>;
  }
  if (!status.enabled) {
    return <section className="meetings" aria-label="Meetings">
      <div className="meetings-intro">
        <span className="meetings-intro-icon" aria-hidden="true"><CalendarIcon size={22} /></span>
        <div>
          <h2>Track your Teams meetings</h2>
          <p>Finds the Teams meetings you joined in the last {status.lookbackDays} days, then keeps up as new ones end. Each attended meeting
            becomes a completed task with your contributions and action items, and you get stats on hours attended, talk time and topics.</p>
          <ul className="meetings-intro-list">
            <li><strong>Measured</strong> values come from Teams attendance reports (meetings you organize) and transcripts you can open.</li>
            <li><strong>Estimated</strong> values come from M365 Copilot (WorkIQ) or the scheduled length, and are always labelled.</li>
            <li>Your edits to generated tasks are kept, and deleted meeting tasks are not recreated.</li>
          </ul>
          <p className="meetings-privacy"><AiIcon size={13} /> Reads your calendar, attendance reports, transcripts and M365 Copilot answers through Agency with
            your Microsoft sign-in, and stores results on this device. Your own transcript lines (other speakers anonymized) are summarized by your
            background AI provider and count toward IDE AI. Nothing is changed in Teams or Outlook.</p>
          {statusError && <p role="alert" className="error-text">{statusError}</p>}
          <Button loading={busy} onClick={() => void run(() => api.setMeetingsEnabled(true), 'Meeting tracking could not be turned on.')}>
            Turn on meeting tracking
          </Button>
        </div>
      </div>
    </section>;
  }

  const current = data.key === key ? data : { ...data, error: undefined };
  const { stats, meetings } = current;
  return (
    <section className="meetings" aria-label="Meetings" aria-busy={status.running}>
      <SyncStatus status={status} busy={busy} error={statusError}
        onSync={() => void run(() => api.syncMeetings(), 'Sync could not be started.')}
        onDisable={() => void run(() => api.setMeetingsEnabled(false), 'Meeting tracking could not be turned off.')} />
      <div className="meetings-controls">
        <div className="usage-granularity" role="group" aria-label="Meeting period">
          {PERIODS.map((item) => (
            <button key={item.id} type="button" aria-pressed={period === item.id}
              className={`usage-seg ${period === item.id ? 'is-active' : ''}`.trim()}
              onClick={() => { setPeriod(item.id); setOffset(0); }}>{item.label}</button>
          ))}
        </div>
        <div className="meetings-period-nav">
          <button type="button" className="icon-button planner-date-arrow" aria-label="Previous period" onClick={() => setOffset(offset - 1)}><ChevronLeftIcon size={14} /></button>
          <strong aria-live="polite">{window.label}</strong>
          <button type="button" className="icon-button planner-date-arrow" aria-label="Next period" disabled={offset >= 0} onClick={() => setOffset(offset + 1)}>
            <ChevronRightIcon size={14} />
          </button>
        </div>
      </div>
      {current.error && <p role="status" className="muted">{stats ? 'Showing the previous results. ' : ''}{current.error}</p>}
      {!stats && !current.error && <p role="status" className="muted">Loading meeting stats…</p>}
      {stats && meetings && <>
        <MeetingKpis stats={stats} />
        <div className="meetings-grid">
          <UsageSection icon={<ClockIcon size={16} />} title="Meeting hours" hint={`Per ${stats.granularity}; striped = estimated`}>
            <UsageStackedColumns label="Meeting hours by period"
              legend={[{ key: 'measured', label: 'Measured' }, { key: 'estimated', label: 'Estimated' }]}
              items={stats.buckets.map((bucket) => ({
                key: bucket.key, label: bucket.label,
                short: stats.granularity === 'month' ? bucket.label.slice(0, 3) : String(Number(bucket.key.slice(8))),
                display: `${formatMinutes(bucket.attendedMinutes.measured + bucket.attendedMinutes.estimated)} in ${bucket.meetings} meetings (${
                  formatMinutes(bucket.attendedMinutes.measured)} measured, ${formatMinutes(bucket.attendedMinutes.estimated)} estimated)`,
                segments: [{ key: 'measured', value: bucket.attendedMinutes.measured / 60 }, { key: 'estimated', value: bucket.attendedMinutes.estimated / 60 }],
              }))} />
          </UsageSection>
          <TrendChart title="Talk time" unit="min" zone="local" withTime={false}
            explain="Your speaking time per period: measured from transcripts plus M365 Copilot estimates. Periods without attended meetings are gaps."
            points={stats.buckets.map((bucket) => ({
              id: bucket.key, label: bucket.label, at: Date.parse(`${bucket.key}T00:00:00Z`),
              value: bucket.meetings ? Math.round((bucket.talkSeconds.measured + bucket.talkSeconds.estimated) / 6) / 10 : null,
            }))} />
        </div>
        <div className="meetings-grid">
          <UsageSection icon={<TagIcon size={16} />} title="Top topics" hint="Meetings mentioning each topic">
            {stats.topics.length ? <div className="usage-bars">
              {stats.topics.map((topic) => (
                <UsageBarRow key={topic.topic} label={topic.topic} title={topic.topic} value={topic.meetings}
                  max={stats.topics[0]!.meetings} display={`${topic.meetings} ${topic.meetings === 1 ? 'meeting' : 'meetings'}`} />
              ))}
            </div> : <p className="muted">No topics yet. Topics come from transcripts, Teams AI insights or M365 Copilot.</p>}
          </UsageSection>
          <EvidenceQuality meetings={meetings} />
        </div>
        <MeetingList meetings={meetings} onOpenTask={onOpenTask} />
      </>}
    </section>
  );
}

function SyncStatus({ status, busy, error, onSync, onDisable }: {
  status: MeetingsStatus; busy: boolean; error: string | null; onSync: () => void; onDisable: () => void;
}) {
  const { progress } = status;
  const pending = [
    progress.probesPending && `${progress.probesPending} meetings to check`,
    progress.daysPending && `${progress.daysPending} days awaiting estimates`,
    progress.summariesPending && `${progress.summariesPending} summaries pending`,
  ].filter(Boolean).join(' · ');
  const state = status.lastError ? 'error' : status.running || status.syncRequested ? 'running' : status.importing ? 'importing' : 'idle';
  return (
    <div className="meetings-sync" data-state={state} role="status">
      <span className="meetings-sync-icon" aria-hidden="true">{state === 'error' ? <InfoIcon size={16} /> : <RefreshIcon size={16} />}</span>
      <div className="meetings-sync-text">
        <strong>{status.running ? PHASES[status.phase] : status.syncRequested ? 'Sync starting…'
          : status.importing ? (status.lastSyncAt ? 'Importing in the background' : 'Preparing the first import') : 'Meetings are up to date'}</strong>
        <span>
          {progress.meetings} meetings found · {progress.attended} attended
          {pending && <> · {pending}</>}
          {status.lastSyncAt && <> · last synced <time dateTime={status.lastSyncAt}>{new Date(status.lastSyncAt).toLocaleString()}</time></>}
        </span>
        {status.lastError && <span className="meetings-sync-error">{status.lastError}{status.retryAt && <> Next retry after <time dateTime={status.retryAt}>
          {new Date(status.retryAt).toLocaleTimeString()}</time>.</>}</span>}
        {error && <span className="meetings-sync-error">{error}</span>}
      </div>
      <div className="meetings-sync-actions">
        <Button variant="secondary" loading={busy} disabled={status.running || status.syncRequested} onClick={onSync}>
          <RefreshIcon size={13} /> Sync now
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onDisable}>Turn off</Button>
      </div>
    </div>
  );
}

const total = (split: { measured: number; estimated: number }) => split.measured + split.estimated;
const splitDetail = (split: { measured: number; estimated: number }, format: (value: number) => string) =>
  split.measured + split.estimated ? `${format(split.measured)} measured · ${format(split.estimated)} est.` : 'No data yet';

function MeetingKpis({ stats }: { stats: MeetingStats }) {
  const { totals, buckets } = stats;
  const trend = (pick: (bucket: MeetingStats['buckets'][number]) => number) => buckets.length > 1 ? buckets.map(pick) : undefined;
  const hours = (value: number | null) => `${value!.toFixed(1)} h`;
  const count = (value: number | null) => String(Math.round(value!));
  return (
    <section className="dash-kpis usage-kpis meetings-kpis" aria-label="Meeting totals">
      <Kpi value={total(totals.attendedMinutes) / 60} format={hours} label="Hours attended" accent="var(--accent)"
        detail={splitDetail(totals.attendedMinutes, formatMinutes)} trend={trend((bucket) => total(bucket.attendedMinutes))} />
      <Kpi value={totals.meetingsAttended} format={count} label="Meetings attended" accent="var(--chart-5)"
        detail={`${totals.meetingsUnknown} invited, unconfirmed`} trend={trend((bucket) => bucket.meetings)} />
      <Kpi value={total(totals.talkSeconds)} format={(value) => formatTalk(value!)} label="Talk time" accent="var(--chart-3)"
        detail={splitDetail(totals.talkSeconds, formatTalk)} trend={trend((bucket) => total(bucket.talkSeconds))} />
      <Kpi value={totals.talkShare === null ? null : totals.talkShare * 100} format={(value) => value === null ? '—' : `${Math.round(value)}%`}
        label="Talk share" accent="var(--chart-2)"
        detail={totals.talkShareMeetings ? `Measured in ${totals.talkShareMeetings} transcripts` : 'Needs a transcript'} />
      <Kpi value={totals.meetingsOrganized} format={count} label="Meetings organized" accent="var(--chart-4)" detail="Attended, as organizer" />
    </section>
  );
}

function EvidenceQuality({ meetings }: { meetings: MeetingView[] }) {
  const attended = meetings.filter((meeting) => meeting.attendance === 'attended');
  const rows = [
    { label: 'Attendance measured', value: attended.filter((meeting) => meeting.attendanceConfidence === 'measured').length },
    { label: 'Attendance estimated', value: attended.filter((meeting) => meeting.attendanceConfidence === 'estimated').length },
    { label: 'Invited, unconfirmed', value: meetings.filter((meeting) => meeting.attendance === 'unknown').length },
    { label: 'Talk time measured', value: attended.filter((meeting) => meeting.talkSeconds?.confidence === 'measured').length },
    { label: 'Talk time estimated', value: attended.filter((meeting) => meeting.talkSeconds?.confidence === 'estimated').length },
  ];
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <UsageSection icon={<ActivityIcon size={16} />} title="Evidence quality" hint="How each number was obtained">
      <div className="usage-bars">
        {rows.map((row) => <UsageBarRow key={row.label} label={row.label} value={row.value} max={max} display={String(row.value)} />)}
      </div>
    </UsageSection>
  );
}

function Tag({ measure }: { measure: MeetingMeasure }) {
  return <span className={`meetings-tag is-${measure.confidence}`} title={measureTitle(measure)}>{measure.confidence}</span>;
}

function Highlights({ title, value }: { title: string; value: MeetingHighlight }) {
  if (!value.items.length) return null;
  return <div className="meetings-highlights">
    <span className="meetings-highlights-title">{title}<span className="muted"> · {HIGHLIGHT_SOURCE[value.source!]}</span></span>
    <ul>{value.items.map((item) => <li key={item}>{item}</li>)}</ul>
  </div>;
}

function MeetingList({ meetings, onOpenTask }: { meetings: MeetingView[]; onOpenTask: (date: string) => void }) {
  const [filter, setFilter] = useState<'attended' | 'all'>('attended');
  const shown = filter === 'all' ? meetings : meetings.filter((meeting) => meeting.attendance === 'attended');
  return (
    <UsageSection icon={<CommentIcon size={16} />} title="Meetings" className="meetings-list-card"
      hint={`${shown.length} of ${meetings.length} meetings in this period`}>
      <div className="usage-tabs meetings-filter" role="tablist" aria-label="Meeting filter">
        {(['attended', 'all'] as const).map((value) => (
          <button key={value} type="button" role="tab" aria-selected={filter === value}
            className={`usage-tab ${filter === value ? 'is-active' : ''}`.trim()} onClick={() => setFilter(value)}>
            {value === 'attended' ? 'Attended' : 'All invited'}
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p className="muted">{filter === 'attended'
        ? 'No attended meetings found in this period yet.' : 'No Teams meetings in this period.'}</p>
        : <ul className="meetings-list">{shown.map((meeting) => <MeetingRow key={meeting.id} meeting={meeting} onOpenTask={onOpenTask} />)}</ul>}
    </UsageSection>
  );
}

function MeetingRow({ meeting, onOpenTask }: { meeting: MeetingView; onOpenTask: (date: string) => void }) {
  const badges: ReactNode[] = [];
  if (meeting.attendance === 'attended') {
    badges.push(<span key="attended" className="meetings-badge is-attended">
      Attended{meeting.attendedMinutes && <> {formatMinutes(meeting.attendedMinutes.value)} <Tag measure={meeting.attendedMinutes} /></>}
    </span>);
  } else {
    badges.push(<span key="attended" className="meetings-badge">{meeting.attendance === 'not-attended'
      ? 'Not in the attendance report' : 'Invited · attendance unconfirmed'}</span>);
  }
  if (meeting.talkSeconds) {
    badges.push(<span key="talk" className="meetings-badge is-talk">
      Spoke {formatTalk(meeting.talkSeconds.value)}{meeting.talkShare && <> · {Math.round(meeting.talkShare.value * 100)}%</>}
      {meeting.turns && <> · {meeting.turns.value} turns</>} <Tag measure={meeting.talkSeconds} />
    </span>);
  } else if (meeting.speakerIdentified === false) {
    badges.push(<span key="talk" className="meetings-badge" title="No transcript speaker matched your name">Speaker not identified</span>);
  }
  if (meeting.detailsPending) {
    badges.push(<span key="pending" className="meetings-badge is-pending"
      title="Attendance, transcript and Teams insights for this meeting are checked in the background">Checking details…</span>);
  }
  const day = new Date(`${meeting.day}T00:00:00Z`);
  return (
    <li className="meetings-item" data-attendance={meeting.attendance}>
      <div className="meetings-item-when">
        <span>{day.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })}</span>
        <strong>{day.getUTCDate()}</strong>
        <span>{day.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })}</span>
      </div>
      <div className="meetings-item-body">
        <div className="meetings-item-title">
          <h4 title={meeting.subject}>{meeting.subject}</h4>
          {meeting.isOrganizer && <span className="meetings-badge is-organizer">Organizer</span>}
        </div>
        <span className="meetings-item-meta">
          {meetingTime(meeting.start)}–{meetingTime(meeting.end)} · {formatMinutes(meeting.scheduledMinutes)} scheduled
          {meeting.organizerName && !meeting.isOrganizer && <> · by {meeting.organizerName}</>}
        </span>
        <div className="meetings-item-badges">{badges}</div>
        <Highlights title="My contributions" value={meeting.contributions} />
        <Highlights title="Action items" value={meeting.actionItems} />
        {meeting.topics.items.length > 0 && <div className="meetings-topics" aria-label="Topics">
          {meeting.topics.items.map((topic) => <span key={topic} className="meetings-topic">{topic}</span>)}
        </div>}
      </div>
      {meeting.task && <Button variant="ghost" className="meetings-open-task" title="Open the generated task in the Task Tracker"
        onClick={() => onOpenTask(meeting.task!.date)}>Open task</Button>}
    </li>
  );
}
