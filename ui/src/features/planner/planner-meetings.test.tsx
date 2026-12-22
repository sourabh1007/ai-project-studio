import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { MeetingStats, MeetingView, MeetingsStatus } from '../../lib/types.js';
import { PlannerMeetings } from './planner-meetings.js';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const status = (patch: Partial<MeetingsStatus> = {}): MeetingsStatus => ({
  enabled: true, available: true, unavailableReason: null, running: false, phase: 'idle', syncRequested: false,
  lastSyncAt: '2026-12-21T10:00:00.000Z', nextSyncAt: null, retryAt: null, lastError: null, importing: false,
  progress: { meetings: 3, attended: 2, probesPending: 0, daysPending: 0, summariesPending: 0 },
  lookbackDays: 30, workiqEnabled: true, summaryEnabled: true, ...patch,
});
const split = (measured: number, estimated: number) => ({ measured, estimated });
const stats = (patch: Partial<MeetingStats> = {}): MeetingStats => ({
  from: '2026-12-21', to: '2026-12-28', granularity: 'day',
  totals: { meetingsAttended: 2, meetingsUnknown: 1, meetingsOrganized: 1, attendedMinutes: split(25, 30), talkSeconds: split(150, 300),
    talkMeetings: split(1, 1), talkShare: 0.05, talkShareMeetings: 1 },
  buckets: [
    { key: '2026-12-21', label: 'Dec 21', start: '2026-12-21', end: '2026-12-22', meetings: 2, attendedMinutes: split(25, 30), talkSeconds: split(150, 300) },
    { key: '2026-12-22', label: 'Dec 22', start: '2026-12-22', end: '2026-12-23', meetings: 0, attendedMinutes: split(0, 0), talkSeconds: split(0, 0) },
  ],
  topics: [{ topic: 'Retries', meetings: 2 }, { topic: 'Budget', meetings: 1 }], ...patch,
});
const none = { items: [], source: null };
const meeting = (patch: Partial<MeetingView> = {}): MeetingView => ({
  id: 'm1', subject: 'Retry design review', start: '2026-12-21T09:00:00.000Z', end: '2026-12-21T10:00:00.000Z', day: '2026-12-21',
  scheduledMinutes: 60, isOrganizer: true, organizerName: 'Sourabh Jain', attendance: 'attended', attendanceSource: 'attendance-report',
  attendanceConfidence: 'measured', attendedMinutes: { value: 25, confidence: 'measured', source: 'attendance-report' },
  talkSeconds: { value: 150, confidence: 'measured', source: 'transcript' }, talkShare: { value: 0.05, confidence: 'measured', source: 'transcript' },
  turns: { value: 3, confidence: 'measured', source: 'transcript' }, speakers: 4, meetingSpeechSeconds: 3000, speakerIdentified: true, detailsPending: false,
  topics: { items: ['Retries'], source: 'transcript-summary' }, contributions: { items: ['Explained backoff'], source: 'transcript-summary' },
  actionItems: { items: ['Send the doc'], source: 'ai-insights' }, evidence: ['calendar'], task: { id: 't1', date: '2026-12-21' }, ...patch,
});
const meetings = [
  meeting(),
  meeting({ id: 'm2', subject: 'Weekly sync', isOrganizer: false, organizerName: 'Alex', attendanceSource: 'workiq', attendanceConfidence: 'estimated',
    attendedMinutes: { value: 30, confidence: 'estimated', source: 'calendar', note: 'scheduled length' },
    talkSeconds: { value: 300, confidence: 'estimated', source: 'workiq' }, talkShare: null, turns: null, speakerIdentified: null,
    topics: { items: ['Budget'], source: 'workiq' }, contributions: none, actionItems: none, task: null }),
  meeting({ id: 'm3', subject: 'Planning', isOrganizer: false, organizerName: null, attendance: 'unknown', attendanceSource: null, attendanceConfidence: null,
    attendedMinutes: null, talkSeconds: null, talkShare: null, turns: null, speakerIdentified: false, topics: none, contributions: none, actionItems: none, task: null }),
  meeting({ id: 'm4', subject: 'Absent', isOrganizer: false, attendance: 'not-attended', attendedMinutes: null, talkSeconds: null, talkShare: null,
    turns: null, speakerIdentified: null, topics: none, contributions: none, actionItems: none, task: null }),
  meeting({ id: 'm5', subject: 'No minutes', isOrganizer: false, attendedMinutes: null, talkSeconds: null, talkShare: null, turns: null,
    speakerIdentified: null, topics: none, contributions: none, actionItems: none, task: null }),
];

function api(initial: MeetingsStatus = status()) {
  return {
    meetingsStatus: vi.fn(async () => initial),
    setMeetingsEnabled: vi.fn(async (enabled: boolean) => status({ enabled })),
    syncMeetings: vi.fn(async () => status({ syncRequested: true })),
    meetingStats: vi.fn(async () => stats()),
    listMeetings: vi.fn(async () => meetings),
  };
}
function renderMeetings(client: ReturnType<typeof api>, onOpenTask = vi.fn()) {
  const view = render(<ApiProvider value={client as unknown as ApiClient}><PlannerMeetings onOpenTask={onOpenTask} /></ApiProvider>);
  return { ...view, onOpenTask };
}

describe('Task Tracker meetings', () => {
  it('reports loading and unreadable status', async () => {
    const client = api();
    client.meetingsStatus.mockRejectedValueOnce(new Error('down'));
    renderMeetings(client);
    expect(screen.getByRole('status')).toHaveTextContent('Loading meetings');
    expect(await screen.findByRole('alert')).toHaveTextContent('Meeting tracking status is unavailable.');
  });

  it('explains when Agency is unavailable without offering the opt-in', async () => {
    renderMeetings(api(status({ available: false, unavailableReason: 'Install and sign in to the Agency CLI.' })));
    expect(await screen.findByText('Meeting tracking is unavailable')).toBeVisible();
    expect(screen.getByText('Install and sign in to the Agency CLI.')).toBeVisible();
    expect(screen.getByText(/Copilot-only and Claude-only setups/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Turn on/ })).toBeNull();
  });

  it('opts in with a privacy note, reporting failures', async () => {
    const client = api(status({ enabled: false }));
    client.setMeetingsEnabled.mockRejectedValueOnce(new Error('nope'));
    renderMeetings(client);
    expect(await screen.findByText('Track your Teams meetings')).toBeVisible();
    expect(screen.getByText(/last 30 days/)).toBeVisible();
    expect(screen.getByText(/count toward IDE AI/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on meeting tracking' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Meeting tracking could not be turned on.');
    fireEvent.click(screen.getByRole('button', { name: 'Turn on meeting tracking' }));
    expect(await screen.findByRole('group', { name: 'Meetings attended: 2' })).toBeVisible();
    expect(client.setMeetingsEnabled).toHaveBeenLastCalledWith(true);
  });

  it('shows totals, charts, topics, evidence quality and the meeting list', async () => {
    const { onOpenTask } = renderMeetings(api());
    const totals = await screen.findByRole('region', { name: 'Meeting totals' });
    expect(within(totals).getByRole('group', { name: 'Hours attended: 0.9 h' })).toHaveTextContent('25 m measured · 30 m est.');
    expect(within(totals).getByRole('group', { name: 'Meetings attended: 2' })).toHaveTextContent('1 invited, unconfirmed');
    expect(within(totals).getByRole('group', { name: 'Talk time: 7.5 min' })).toHaveTextContent('2.5 min measured · 5 min est.');
    expect(within(totals).getByRole('group', { name: 'Talk share: 5%' })).toHaveTextContent('Measured in 1 transcripts');
    expect(within(totals).getByRole('group', { name: 'Meetings organized: 1' })).toBeVisible();
    expect(screen.getByLabelText('Meeting hours by period')).toBeVisible();
    expect(screen.getByText(/Dec 21: 55 m in 2 meetings \(25 m measured, 30 m estimated\)/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Talk time' })).toBeVisible();
    expect(screen.getByText('2 meetings')).toBeVisible();
    expect(screen.getByText('Attendance measured')).toBeVisible();
    expect(screen.getByText('Meetings are up to date')).toBeVisible();

    const list = document.querySelector<HTMLElement>('.meetings-list')!;
    expect(list.querySelectorAll(':scope > li')).toHaveLength(3);
    const review = within(list).getByText('Retry design review').closest('li')!;
    expect(within(review).getByText('Organizer')).toBeVisible();
    expect(review).toHaveTextContent('Attended 25 m');
    expect(review).toHaveTextContent('Spoke 2.5 min · 5% · 3 turns');
    expect(within(review).getAllByText('measured')[0]).toHaveAttribute('title', 'Measured from Teams attendance report');
    expect(review).toHaveTextContent('My contributions · AI summary of your transcript lines');
    expect(review).toHaveTextContent('Action items · Teams AI insights');
    expect(within(review).getByLabelText('Topics')).toHaveTextContent('Retries');
    fireEvent.click(within(review).getByRole('button', { name: 'Open task' }));
    expect(onOpenTask).toHaveBeenCalledWith('2026-12-21');
    const weekly = within(list).getByText('Weekly sync').closest('li')!;
    expect(weekly).toHaveTextContent('by Alex');
    expect(within(weekly).getAllByText('estimated')[0]).toHaveAttribute('title', 'Estimated from Calendar (scheduled length)');
    expect(within(weekly).queryByRole('button', { name: 'Open task' })).toBeNull();
    expect(within(list).getByText('No minutes').closest('li')!.querySelector('.meetings-badge.is-attended')).toHaveTextContent(/^Attended$/);

    fireEvent.click(screen.getByRole('tab', { name: 'All invited' }));
    expect(document.querySelectorAll('.meetings-list > li')).toHaveLength(5);
    expect(screen.getByText('Planning').closest('li')).toHaveTextContent('Invited · attendance unconfirmed');
    expect(screen.getByText('Planning').closest('li')).toHaveTextContent('Speaker not identified');
    expect(screen.getByText('Absent').closest('li')).toHaveTextContent('Not in the attendance report');
  });

  it('switches periods, navigates back and keeps previous results on refresh errors', async () => {
    const client = api();
    renderMeetings(client);
    await screen.findByRole('region', { name: 'Meeting totals' });
    expect(screen.getByRole('button', { name: 'Next period' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous period' }));
    await waitFor(() => expect(client.meetingStats).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Next period' }));
    client.meetingStats.mockResolvedValueOnce(stats({ granularity: 'month', topics: [], totals: { ...stats().totals, talkShare: null, talkShareMeetings: 0,
      attendedMinutes: split(0, 0) }, buckets: [{ ...stats().buckets[0]!, key: '2026-01-01', label: 'Jan 2026' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Year' }));
    await waitFor(() => expect(client.meetingStats).toHaveBeenLastCalledWith(expect.stringMatching(/-01-01$/), expect.stringMatching(/-01-01$/), 'month'));
    expect(await screen.findByText(/No topics yet/)).toBeVisible();
    expect(screen.getByRole('group', { name: 'Talk share: —' })).toHaveTextContent('Needs a transcript');
    expect(screen.getByRole('group', { name: 'Hours attended: 0.0 h' })).toHaveTextContent('No data yet');
    expect(screen.getByText('Jan')).toBeInTheDocument();
    client.meetingStats.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    expect(await screen.findByText('Showing the previous results. Meetings could not be loaded.')).toBeVisible();
  });

  it('explains empty periods for attended and invited filters', async () => {
    const client = api();
    client.listMeetings.mockResolvedValue([]);
    renderMeetings(client);
    expect(await screen.findByText('No attended meetings found in this period yet.')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'All invited' }));
    expect(screen.getByText('No Teams meetings in this period.')).toBeVisible();
  });

  it('reports a first load failure without stale data', async () => {
    const client = api();
    client.listMeetings.mockRejectedValueOnce(new Error('offline'));
    renderMeetings(client);
    expect(await screen.findByText('Meetings could not be loaded.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Meeting totals' })).toBeNull();
  });

  it('ignores results that arrive after unmount', async () => {
    let resolve!: (value: MeetingView[]) => void;
    let reject!: (error: Error) => void;
    const client = api();
    client.listMeetings.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const first = renderMeetings(client);
    await waitFor(() => expect(client.listMeetings).toHaveBeenCalled());
    first.unmount();
    await act(async () => { resolve([]); });
    client.listMeetings.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    const second = renderMeetings(client);
    await waitFor(() => expect(client.listMeetings).toHaveBeenCalledTimes(2));
    second.unmount();
    await act(async () => { reject(new Error('late')); });
  });

  it('syncs now, turns off and reports action failures', async () => {
    const client = api();
    renderMeetings(client);
    await screen.findByRole('region', { name: 'Meeting totals' });
    client.syncMeetings.mockRejectedValueOnce(new Error('busy'));
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('Sync could not be started.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('Sync starting…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled();
    client.setMeetingsEnabled.mockRejectedValueOnce(new Error('nope'));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText('Meeting tracking could not be turned off.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText('Track your Teams meetings')).toBeVisible();
  });

  it('marks meetings whose details are still being checked and reloads as probes finish', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = api(status({ importing: true, progress: { meetings: 2, attended: 1, probesPending: 1, daysPending: 0, summariesPending: 0 } }));
    client.listMeetings.mockResolvedValue([meeting({ id: 'p', subject: 'Pending sync', detailsPending: true, attendance: 'unknown',
      attendedMinutes: null, talkSeconds: null, talkShare: null, turns: null, speakerIdentified: null, task: null })]);
    renderMeetings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'All invited' }));
    expect((await screen.findByText('Pending sync')).closest('li')).toHaveTextContent('Checking details…');
    const loads = client.listMeetings.mock.calls.length;
    client.listMeetings.mockResolvedValue([meeting({ id: 'p', subject: 'Pending sync' })]);
    client.meetingsStatus.mockResolvedValue(status({ importing: true, progress: { meetings: 2, attended: 1, probesPending: 0, daysPending: 1, summariesPending: 0 } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await waitFor(() => expect(client.listMeetings.mock.calls.length).toBeGreaterThan(loads));
    expect((await screen.findByText('Pending sync')).closest('li')).not.toHaveTextContent('Checking details…');
  });

  it('describes running, importing and failed passes and polls only while syncing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = api(status({ running: true, phase: 'probing', importing: true, lastSyncAt: null,
      progress: { meetings: 4, attended: 1, probesPending: 2, daysPending: 3, summariesPending: 1 } }));
    renderMeetings(client);
    expect(await screen.findByText('Reading attendance reports and transcripts')).toBeVisible();
    expect(screen.getByText(/2 meetings to check · 3 days awaiting estimates · 1 summaries pending/)).toBeVisible();
    client.meetingsStatus.mockResolvedValue(status({ importing: true, lastSyncAt: null }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(await screen.findByText('Preparing the first import')).toBeVisible();
    client.meetingsStatus.mockResolvedValue(status({ importing: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(await screen.findByText('Importing in the background')).toBeVisible();
    client.meetingsStatus.mockResolvedValue(status({ lastError: 'Meeting sync could not read your calendar.', retryAt: '2026-12-21T11:00:00.000Z' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(await screen.findByText(/Meeting sync could not read your calendar\. Next retry after/)).toBeVisible();
    const calls = client.meetingsStatus.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(client.meetingsStatus).toHaveBeenCalledTimes(calls);
  });
});
