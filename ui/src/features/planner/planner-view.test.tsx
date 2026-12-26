import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { useUiPreferences } from '../../hooks/use-ui-preferences.js';
import type { UiPreferences } from '../../lib/ui-preferences.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import type { Session } from '../../lib/types.js';
import type { PlannerTask, Repository } from '../../lib/types.js';
import { addDays, todayIso } from '../../lib/planner-dates.js';
import { actionsForTask, PlannerView } from './planner-view.js';
import { AutomationReadinessProvider } from '../../app/automation-readiness.js';
import { PROVIDER_CHANGED } from '../../lib/provider-selection.js';
import { launchRegistryFor, MAX_RETAINED_LAUNCHES } from '../../lib/planner-launch.js';
import { requestViewSection } from '../../hooks/use-view-section.js';

function task(overrides: Partial<PlannerTask> = {}): PlannerTask {
  return {
    id: 't1',
    title: 'Fix the login bug',
    notes: '',
    priority: 'p2',
    status: 'open',
    kind: 'task',
    prUrl: '',
    date: todayIso(),
    repoId: null,
    launchKind: null,
    featureId: null,
    sessionId: null,
    launchLabel: null,
    backloggedAt: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('actionsForTask', () => {
  it('leads with Review and offers the rest for a PR task', () => {
    expect(
      actionsForTask(task({ kind: 'pr', prUrl: 'https://x/pull/9', title: 'Review 9' })),
    ).toEqual(['review', 'agent', 'session']);
  });

  it('leads with the agent for actionable work and hides Review', () => {
    expect(actionsForTask(task({ title: 'Fix the login bug' }))).toEqual([
      'agent',
      'session',
    ]);
  });

  it('defaults to a session for freeform notes', () => {
    expect(actionsForTask(task({ title: 'thoughts on auth' }))).toEqual([
      'session',
      'agent',
    ]);
  });
});

function client(overrides: Partial<ApiClient> = {}, tasks: PlannerTask[] = []): ApiClient {
  const repos: Repository[] = [{ id: 'r1', name: 'acme/app' } as Repository];
  return {
    listPlannerTasks: vi.fn().mockResolvedValue(tasks),
    listRepos: vi.fn().mockResolvedValue(repos),
    createPlannerTask: vi.fn().mockResolvedValue(task()),
    updatePlannerTask: vi.fn().mockResolvedValue(task()),
    removePlannerTask: vi.fn().mockResolvedValue({ id: 't1' }),
    generatePlannerSummary: vi.fn().mockResolvedValue({
      scope: 'day',
      date: '2025-01-01',
      range: '2025-01-01',
      content: 'A calm day.',
      taskCount: 1,
      createdAt: '2025-01-01T00:00:00.000Z',
    }),
    getPlannerSummaryGuidance: vi.fn().mockResolvedValue({ day: 'Day guide', month: 'Month guide', year: 'Year guide' }),
    ...overrides,
  } as unknown as ApiClient;
}

function renderView(api: ApiClient) {
  return render(
    <ApiProvider value={api}>
      <PlannerView onLaunch={vi.fn()} />
    </ApiProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('PlannerView', () => {
  it('switches between tasks and meetings and opens a meeting task on its day', async () => {
    const day = addDays(todayIso(), -3);
    const meetingsApi = {
      meetingsStatus: vi.fn().mockResolvedValue({
        enabled: true, available: true, unavailableReason: null, running: false, phase: 'idle', syncRequested: false,
        lastSyncAt: null, nextSyncAt: null, retryAt: null, lastError: null, importing: false,
        progress: { meetings: 1, attended: 1, probesPending: 0, daysPending: 0, summariesPending: 0 }, lookbackDays: 30, workiqEnabled: true, summaryEnabled: true,
      }),
      meetingStats: vi.fn().mockResolvedValue({ from: day, to: day, granularity: 'day', buckets: [], topics: [], totals: {
        meetingsAttended: 1, meetingsUnknown: 0, meetingsOrganized: 0, attendedMinutes: { measured: 0, estimated: 30 },
        talkSeconds: { measured: 0, estimated: 0 }, talkMeetings: { measured: 0, estimated: 0 }, talkShare: null, talkShareMeetings: 0 } }),
      listMeetings: vi.fn().mockResolvedValue([{ id: 'm', subject: 'Design sync', start: `${day}T09:00:00.000Z`, end: `${day}T09:30:00.000Z`, day,
        scheduledMinutes: 30, isOrganizer: false, organizerName: null, attendance: 'attended', attendanceSource: 'workiq', attendanceConfidence: 'estimated',
        attendedMinutes: { value: 30, confidence: 'estimated', source: 'calendar' }, talkSeconds: null, talkShare: null, turns: null, speakers: null,
        meetingSpeechSeconds: null, speakerIdentified: null, topics: { items: [], source: null }, contributions: { items: [], source: null },
        actionItems: { items: [], source: null }, evidence: ['calendar'], task: { id: 't1', date: day } }]),
    };
    const api = client(meetingsApi as unknown as Partial<ApiClient>);
    renderView(api);
    expect(await screen.findByText('Today')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Meetings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open task' }));
    expect(await screen.findByRole('tab', { name: 'Tasks', selected: true })).toBeVisible();
    expect(screen.getByDisplayValue(day)).toBeInTheDocument();
    expect(api.listPlannerTasks).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('tab', { name: 'Meetings' }));
    expect(await screen.findByText('Design sync')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Meetings' }));
    expect(screen.getByRole('tab', { name: 'Meetings' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(await screen.findByRole('combobox', { name: 'New task' })).toBeVisible();
    act(() => requestViewSection('planner', 'unknown'));
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true');
    act(() => requestViewSection('planner', 'meetings'));
    expect(await screen.findByText('Design sync')).toBeVisible();
  });

  it('hides unavailable AI planning and review while keeping task editing and sessions usable', async () => {
    const api = client({
      getProviderBootstrap: vi.fn().mockResolvedValue({
        defaultProvider: 'interactive-cli', providers: [{ id: 'interactive-cli', installed: true,
          automation: { supported: false, reason: 'Automation policy cannot be verified.' } }],
      }),
    }, [task({ kind: 'pr', prUrl: 'https://github.com/acme/app/pull/42' })]);
    render(<ApiProvider value={api}><AutomationReadinessProvider><PlannerView onLaunch={vi.fn()} /></AutomationReadinessProvider></ApiProvider>);
    await screen.findByText(/Automation policy cannot be verified/);
    expect(screen.queryByRole('button', { name: 'AI summary' })).toBeNull();
    expect(screen.queryByTitle('Plan with the New Task agent')).toBeNull();
    expect(screen.queryByTitle('Review the pull request')).toBeNull();
    expect(screen.getByTitle('Start a working session')).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'New task' })).toBeEnabled();
    expect(api.createPlannerTask).not.toHaveBeenCalled();
  });
  it('does not mistake a failed list read for an empty day or block safe creates', async () => {
    renderView(client({ listPlannerTasks: vi.fn().mockRejectedValue(new Error('503 tasks unavailable')) }));
    await screen.findByText(/The list is unknown, not empty/);
    expect(screen.queryByText('Nothing planned for this day')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'New task' })).toBeEnabled();
  });
  it('shows the day heading and empty state with no tasks', async () => {
    renderView(client());
    expect(await screen.findByText('Today')).toBeTruthy();
    expect(screen.getByText('Nothing planned for this day')).toBeTruthy();
  });

  it('marks day changes with direction-aware slide classes', async () => {
    const { container } = renderView(client());
    expect(await screen.findByText('Today')).toBeTruthy();

    fireEvent.click(screen.getByTitle('Next day'));
    expect(
      container.querySelector('.planner-day-content')?.classList.contains('slide-forward'),
    ).toBe(true);

    fireEvent.click(screen.getByTitle('Previous day'));
    expect(
      container.querySelector('.planner-day-content')?.classList.contains('slide-back'),
    ).toBe(true);
  });

  it('lists a task for today with its detected actions', async () => {
    renderView(client({}, [task()]));
    expect(await screen.findByText('Fix the login bug')).toBeTruthy();
    expect(screen.getByTitle('Plan with the New Task agent')).toBeTruthy();
    expect(screen.getByTitle('Start a working session')).toBeTruthy();
  });

  it('previews the detected action as you type and adds the task', async () => {
    const api = client();
    renderView(api);
    const input = await screen.findByLabelText('New task');
    fireEvent.change(input, { target: { value: 'Review PR #42' } });
    expect(screen.getByText('Review the pull request')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(api.createPlannerTask).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Review PR #42',
          kind: 'pr',
          prUrl: 'Review PR #42',
          repoId: 'r1',
        }),
      ),
    );
  });

  it('offers to open a launched task', async () => {
    renderView(
      client({}, [
        task({ launchKind: 'session', sessionId: 's1', launchLabel: 'Login fix' }),
      ]),
    );
    expect(await screen.findByText('Login fix')).toBeTruthy();
  });

  it('defers a task to the backlog with today as the stamp', async () => {
    const api = client({}, [task()]);
    renderView(api);
    const defer = await screen.findByLabelText('Defer "Fix the login bug" to backlog');
    fireEvent.click(defer);
    await waitFor(() =>
      expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', {
        backloggedAt: todayIso(),
      }),
    );
  });

  it('edits a task title and notes inline', async () => {
    const api = client({}, [task()]);
    renderView(api);
    fireEvent.click(await screen.findByLabelText('Edit "Fix the login bug"'));
    const titleInput = screen.getByLabelText('Edit task title');
    fireEvent.change(titleInput, { target: { value: 'Fix the logout bug' } });
    fireEvent.change(screen.getByLabelText('Edit task notes'), {
      target: { value: 'affects SSO' },
    });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() =>
      expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', {
        title: 'Fix the logout bug',
        notes: 'affects SSO',
      }),
    );
  });

  it('hides backlogged tasks from the day and restores them from the backlog', async () => {
    const api = client({}, [task({ backloggedAt: '2025-01-02' })]);
    renderView(api);
    // Backlogged task is excluded from the day view.
    expect(await screen.findByText('Nothing planned for this day')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Backlog/ }));
    expect(await screen.findByText('Fix the login bug')).toBeTruthy();
    expect(screen.getByText('Backlogged 2025-01-02')).toBeTruthy();

    fireEvent.click(screen.getByTitle('Restore to the chosen day'));
    await waitFor(() =>
      expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', {
        backloggedAt: null,
        date: todayIso(),
      }),
    );
  });

  it('moves every unfinished task to the next day', async () => {
    const api = client({}, [task(), task({ id: 't2', status: 'done' })]);
    renderView(api);
    const move = await screen.findByTitle('Move every unfinished task to tomorrow');
    fireEvent.click(move);
    await waitFor(() =>
      expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', {
        date: addDays(todayIso(), 1),
      }),
    );
    // The completed task is left where it is.
    expect(api.updatePlannerTask).not.toHaveBeenCalledWith('t2', expect.anything());
  });

  it('exports the day when a task is present', async () => {
    const createUrl = vi.fn(() => 'blob:x');
    const revokeUrl = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: createUrl, revokeObjectURL: revokeUrl });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    try {
      renderView(client({}, [task()]));
      fireEvent.click(await screen.findByTitle('Export work'));
      const md = await screen.findByTitle('Export this day as Markdown');
      fireEvent.click(md);
      expect(createUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('downloads tracked work for a whole week or year even when the visible day has no tasks', async () => {
    const blobs: Blob[] = [];
    const filenames: string[] = [];
    vi.stubGlobal('URL', { createObjectURL: vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:tracked'; }), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function(this: HTMLAnchorElement) {
      filenames.push(this.download);
    });
    const read = (blob: Blob) => new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    const api = client({}, [
      task({ id: 'monday', date: '2023-12-25', automaticallyTracked: true }),
      task({ id: 'sunday', date: '2023-12-31', automaticallyTracked: true, status: 'done', notes: 'Implemented and checked.' }),
      task({ id: 'year', date: '2023-01-01', automaticallyTracked: true, repoId: 'another-repo' }),
      task({ id: 'manual', date: '2023-12-31' }),
      task({ id: 'backlog', date: '2023-12-31', automaticallyTracked: true, backloggedAt: '2023-12-31' }),
      task({ id: 'next-year', date: '2024-01-01', automaticallyTracked: true }),
    ]);
    try {
      renderView(api);
      const trigger = await screen.findByTitle('Export work');
      await waitFor(() => expect(trigger).toBeEnabled());
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Tracked work by period...' }));
      const dialog = screen.getByRole('dialog', { name: 'Export tracked work' });
      fireEvent.change(within(dialog).getByLabelText('Reference date'), { target: { value: '2023-12-31' } });
      expect(within(dialog).getByRole('status')).toHaveTextContent('2023-12-31 · 1 tracked task.');
      fireEvent.change(within(dialog).getByLabelText('Export period'), { target: { value: 'week' } });
      expect(within(dialog).getByRole('status')).toHaveTextContent('2023-12-25 through 2023-12-31 · 2 tracked tasks.');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Download JSON' }));
      expect(JSON.parse(await read(blobs[0])).map((entry: PlannerTask) => entry.id)).toEqual(['monday', 'sunday']);
      expect(filenames[0]).toBe('task-tracker-tracked-work-2023-12-25-to-2023-12-31.json');
      fireEvent.change(within(dialog).getByLabelText('Export period'), { target: { value: 'year' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Download Markdown' }));
      expect(await read(blobs[1])).toContain('  Implemented and checked.');
      expect(filenames[1]).toBe('task-tracker-tracked-work-2023.md');
      fireEvent.change(within(dialog).getByLabelText('Reference date'), { target: { value: '1999-01-01' } });
      expect(within(dialog).getByText(/No tracked work in this period/)).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Download CSV' })).toBeDisabled();
      fireEvent.change(within(dialog).getByLabelText('Reference date'), { target: { value: '' } });
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a valid reference date.');
      expect(api.generatePlannerSummary).not.toHaveBeenCalled();
    } finally { click.mockRestore(); vi.unstubAllGlobals(); }
  });

  it('generates and renders an AI summary for the selected scope', async () => {
    const api = client({}, [task()]);
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    const monthTab = await screen.findByRole('tab', { name: 'Month' });
    fireEvent.click(monthTab);
    fireEvent.change(screen.getByLabelText('Summary guidance'), {
      target: { value: 'focus on blockers' },
    });
    fireEvent.click(screen.getByText('Generate summary'));
    await waitFor(() =>
      expect(api.generatePlannerSummary).toHaveBeenCalledWith({
        scope: 'month',
        date: todayIso(),
        prompt: 'focus on blockers',
      }),
    );
    expect(await screen.findByText('A calm day.')).toBeTruthy();
  });

  it('pre-fills an editable recommended prompt per scope', async () => {
    const api = client({}, [task()]);
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    const box = screen.getByLabelText('Summary guidance');
    await waitFor(() => expect(box).toHaveValue('Day guide'));
    expect(screen.queryByText('Reset to the recommended prompt')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Year' }));
    expect(box).toHaveValue('Year guide');
    fireEvent.change(box, { target: { value: 'Year guide, plus risks' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Month' }));
    expect(box).toHaveValue('Year guide, plus risks');
    fireEvent.click(screen.getByText('Reset to the recommended prompt'));
    expect(box).toHaveValue('Month guide');
    fireEvent.click(screen.getByText('Generate summary'));
    await waitFor(() => expect(api.generatePlannerSummary).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'month', prompt: 'Month guide' })));
  });

  it('surfaces an error when summary generation fails', async () => {
    const api = client({ generatePlannerSummary: vi.fn().mockRejectedValue(new Error('boom')) }, [
      task(),
    ]);
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    fireEvent.click(await screen.findByText('Generate summary'));
    expect(await screen.findByText('boom')).toBeTruthy();
  });
});

const feature = { id: 'f1', name: 'Fix the login bug', repoId: 'r1' };
const startedSession = { id: 's1', featureId: 'f1', name: null } as unknown as Session;

function launchApi(overrides: Partial<ApiClient> = {}, tasks: PlannerTask[] = [task()]) {
  return client(
    {
      listFeatures: vi.fn().mockResolvedValue([]),
      listSessions: vi.fn().mockResolvedValue([]),
      listFeatureAgents: vi.fn().mockResolvedValue([]),
      createFeature: vi.fn().mockResolvedValue(feature),
      createTerminalSession: vi.fn().mockResolvedValue(startedSession),
      renameSession: vi.fn().mockResolvedValue({ ...startedSession, name: 'Fix the login bug' }),
      ...overrides,
    },
    tasks,
  );
}

describe('PlannerView quick add', () => {
  it('ignores Enter while an IME is composing and adds once on a fast double Enter', async () => {
    let release: (value: PlannerTask) => void = () => {};
    const createPlannerTask = vi.fn(() => new Promise<PlannerTask>((resolve) => { release = resolve; }));
    renderView(client({ createPlannerTask }));
    const input = await screen.findByLabelText('New task');
    fireEvent.change(input, { target: { value: 'Write docs' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Process', keyCode: 229 });
    expect(createPlannerTask).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(createPlannerTask).toHaveBeenCalledTimes(1);
    release(task());
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
  });

  it('keeps the draft after a failed add, restores it on remount, and keeps newer typing', async () => {
    const createPlannerTask = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const api = client({ createPlannerTask });
    const first = renderView(api);
    const input = await screen.findByLabelText('New task');
    fireEvent.change(input, { target: { value: 'Write docs' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('offline')).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe('Write docs');
    first.unmount();
    renderView(api);
    expect(((await screen.findByLabelText('New task')) as HTMLTextAreaElement).value).toBe('Write docs');
  });

  it('does not discard text typed while the add request was in flight', async () => {
    let release: (value: PlannerTask) => void = () => {};
    const createPlannerTask = vi.fn(() => new Promise<PlannerTask>((resolve) => { release = resolve; }));
    renderView(client({ createPlannerTask }));
    const input = await screen.findByLabelText('New task');
    fireEvent.change(input, { target: { value: 'Write docs' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'Write docs now' } });
    release(task());
    await waitFor(() => expect(createPlannerTask).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe('Write docs now'));
  });

  it('navigates suggestions with the keyboard, exposing the active option', async () => {
    const api = client({}, [
      task({ id: 'a', title: 'Fix login bug' }),
      task({ id: 'b', title: 'Fix logout bug', date: '2000-01-01' }),
    ]);
    renderView(api);
    const input = await screen.findByLabelText('New task');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'fix' } });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((input as HTMLTextAreaElement).value).toBe('Fix login bug');
    expect(api.createPlannerTask).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.change(input, { target: { value: 'fix' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('PlannerView task mutations', () => {
  it('keeps the editor and edits open when saving fails', async () => {
    const updatePlannerTask = vi.fn().mockRejectedValueOnce(new Error('disk full'));
    renderView(client({ updatePlannerTask }, [task()]));
    fireEvent.click(await screen.findByLabelText('Edit "Fix the login bug"'));
    const titleInput = screen.getByLabelText('Edit task title');
    fireEvent.change(titleInput, { target: { value: 'Fix the logout bug' } });
    fireEvent.keyDown(titleInput, { key: 'Enter', isComposing: true });
    expect(updatePlannerTask).not.toHaveBeenCalled();
    fireEvent.keyDown(titleInput, { key: 'Enter' });
    expect(await screen.findByText('disk full')).toBeTruthy();
    expect((screen.getByLabelText('Edit task title') as HTMLInputElement).value).toBe('Fix the logout bug');
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(screen.queryByLabelText('Edit task title')).toBeNull());
    expect(updatePlannerTask).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(screen.getByLabelText('Edit "Fix the login bug"'));
  });

  it('surfaces a failed defer instead of rejecting silently', async () => {
    const updatePlannerTask = vi.fn().mockRejectedValue(new Error('nope'));
    renderView(client({ updatePlannerTask }, [task()]));
    fireEvent.click(await screen.findByLabelText('Defer "Fix the login bug" to backlog'));
    expect(await screen.findByText('nope')).toBeTruthy();
  });

  it('confirms before deleting and keeps the dialog open on failure', async () => {
    const removePlannerTask = vi
      .fn()
      .mockRejectedValueOnce(new Error('locked'))
      .mockResolvedValue({ id: 't1' });
    renderView(client({ removePlannerTask }, [task()]));
    fireEvent.click(await screen.findByLabelText('Delete "Fix the login bug"'));
    expect(removePlannerTask).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('locked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(removePlannerTask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not delete when the confirmation is cancelled', async () => {
    const api = client({}, [task()]);
    renderView(api);
    fireEvent.click(await screen.findByLabelText('Delete "Fix the login bug"'));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.removePlannerTask).not.toHaveBeenCalled();
  });

  it('commits a rename once for Enter followed by blur and ignores Escape', async () => {
    const renameSession = vi.fn().mockResolvedValue({});
    const updatePlannerTask = vi.fn().mockResolvedValue(task());
    renderView(
      client({ renameSession, updatePlannerTask }, [
        task({ launchKind: 'session', sessionId: 's1', launchLabel: 'Login fix' }),
      ]),
    );
    fireEvent.click(await screen.findByLabelText('Rename'));
    const input = screen.getByLabelText('Rename');
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Rename' })).toBeNull());
    expect(renameSession).toHaveBeenCalledTimes(1);
    expect(updatePlannerTask).toHaveBeenCalledWith('t1', { launchLabel: 'Renamed' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename' }));

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const again = screen.getByRole('textbox', { name: 'Rename' });
    fireEvent.change(again, { target: { value: 'Discarded' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    fireEvent.blur(again);
    expect(renameSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the rename open with an error when the rename fails for a non-missing reason', async () => {
    const renameSession = vi.fn().mockRejectedValue(new ApiError(500, 'server down'));
    renderView(
      client({ renameSession }, [
        task({ launchKind: 'session', sessionId: 's1', launchLabel: 'Login fix' }),
      ]),
    );
    fireEvent.click(await screen.findByLabelText('Rename'));
    const input = screen.getByLabelText('Rename');
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('server down')).toBeTruthy();
    expect((screen.getByLabelText('Rename') as HTMLInputElement).value).toBe('Renamed');
  });

  it('still syncs the task label when the renamed target no longer exists', async () => {
    const renameSession = vi.fn().mockRejectedValue(new ApiError(404, 'gone'));
    const updatePlannerTask = vi.fn().mockResolvedValue(task());
    renderView(
      client({ renameSession, updatePlannerTask }, [
        task({ launchKind: 'session', sessionId: 's1', launchLabel: 'Login fix' }),
      ]),
    );
    fireEvent.click(await screen.findByLabelText('Rename'));
    const input = screen.getByLabelText('Rename');
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(updatePlannerTask).toHaveBeenCalledWith('t1', { launchLabel: 'Renamed' }));
  });
});

describe('PlannerView launches', () => {
  const launched = () => task({ launchKind: 'session', sessionId: 's1', featureId: 'f9', launchLabel: 'Login fix' });

  it('does not recreate a session when reopening fails for a non-missing reason', async () => {
    const api = launchApi({ getSession: vi.fn().mockRejectedValue(new ApiError(500, 'boom')) }, [launched()]);
    renderView(api);
    fireEvent.click(await screen.findByTitle('Open Session'));
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(api.createFeature).not.toHaveBeenCalled();
  });

  it('recreates a launched session only when the target is proven missing', async () => {
    const onLaunch = vi.fn();
    const api = launchApi({ getSession: vi.fn().mockRejectedValue(new ApiError(404, 'missing')) }, [launched()]);
    render(
      <ApiProvider value={api}>
        <PlannerView onLaunch={onLaunch} />
      </ApiProvider>,
    );
    fireEvent.click(await screen.findByTitle('Open Session'));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledTimes(1));
    expect(api.createTerminalSession).toHaveBeenCalledTimes(1);
  });

  it('reuses the feature created by a failed launch when the user retries', async () => {
    const createTerminalSession = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(422, 'spawn failed'))
      .mockResolvedValue(startedSession);
    const api = launchApi({ createTerminalSession });
    renderView(api);
    fireEvent.click(await screen.findByTitle('Plan with the New Task agent').then(() => screen.getByTitle('Start a working session')));
    expect(await screen.findByText(/spawn failed/)).toBeTruthy();
    expect(screen.getByText(/Retrying continues/)).toBeTruthy();
    const featureCalls = vi.mocked(api.createFeature).mock.calls.length;
    fireEvent.click(await screen.findByTitle('Start a working session'));
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.createFeature).mock.calls.length).toBe(featureCalls);
  });

  it('admits only one launch at a time', async () => {
    let release: (value: unknown) => void = () => {};
    const createTerminalSession = vi.fn(() => new Promise<Session>((resolve) => { release = resolve as (value: unknown) => void; }));
    const api = launchApi({ createTerminalSession });
    renderView(api);
    const button = await screen.findByTitle('Start a working session');
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(1));
    release(startedSession);
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalled());
    expect(createTerminalSession).toHaveBeenCalledTimes(1);
  });
});

describe('PlannerView AI summary dialog', () => {
  it('closes on Escape and returns focus to the opener', async () => {
    renderView(client({}, [task()]));
    const opener = await screen.findByRole('button', { name: 'AI summary' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'AI task summary' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('generates with Ctrl/Cmd+Enter but not while composing', async () => {
    const api = client({}, [task()]);
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    const prompt = await screen.findByLabelText('Summary guidance');
    fireEvent.keyDown(prompt, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(api.generatePlannerSummary).not.toHaveBeenCalled();
    fireEvent.keyDown(prompt, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(api.generatePlannerSummary).toHaveBeenCalledTimes(1));
  });
});

describe('PlannerView draft backup warning', () => {
  it('warns only while a dirty draft cannot be backed up and keeps the text', async () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    try {
      renderView(client());
      const input = await screen.findByLabelText('New task');
      expect(screen.queryByText(/Draft backup is unavailable/)).toBeNull();
      fireEvent.change(input, { target: { value: 'Write docs' } });
      expect((await screen.findByRole('alert')).textContent).toMatch(/save or copy/);
      expect((input as HTMLTextAreaElement).value).toBe('Write docs');
      write.mockRestore();
      fireEvent.change(input, { target: { value: 'Write docs 2' } });
      await waitFor(() => expect(screen.queryByText(/Draft backup is unavailable/)).toBeNull());
    } finally {
      write.mockRestore();
    }
  });
});

describe('PlannerView launch ownership across remounts', () => {
  const mountWith = (api: ApiClient, onLaunch = vi.fn()) =>
    render(
      <ApiProvider value={api}>
        <PlannerView onLaunch={onLaunch} />
      </ApiProvider>,
    );

  it('keeps a pending launch blocked after remount and never navigates from the old view', async () => {
    let release: (value: Session) => void = () => {};
    const createTerminalSession = vi.fn(
      () => new Promise<Session>((resolve) => { release = resolve; }),
    );
    const api = launchApi({ createTerminalSession });
    const oldLaunch = vi.fn();
    const first = mountWith(api, oldLaunch);
    fireEvent.click(await screen.findByTitle('Start a working session'));
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(1));
    first.unmount();

    const newLaunch = vi.fn();
    mountWith(api, newLaunch);
    expect(await screen.findByText(/Starting session/i)).toBeTruthy();
    expect(screen.queryByTitle('Start a working session')).toBeNull();
    expect(createTerminalSession).toHaveBeenCalledTimes(1);

    const loads = vi.mocked(api.listPlannerTasks).mock.calls.length;
    release(startedSession);
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalled());
    await waitFor(() => expect(vi.mocked(api.listPlannerTasks).mock.calls.length).toBeGreaterThan(loads));
    expect(oldLaunch).not.toHaveBeenCalled();
    expect(newLaunch).not.toHaveBeenCalled();
    expect(await screen.findByTitle('Start a working session')).toBeTruthy();
  });

  it('retries an unknown create after remount with the same durable key', async () => {
    const createTerminalSession = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(startedSession);
    const api = launchApi({ createTerminalSession });
    const first = mountWith(api);
    fireEvent.click(await screen.findByTitle('Start a working session'));
    expect(await screen.findByText(/Failed to fetch/)).toBeTruthy();
    first.unmount();

    const onLaunch = vi.fn();
    mountWith(api, onLaunch);
    expect(await screen.findByText(/Failed to fetch/)).toBeTruthy();
    fireEvent.click(await screen.findByTitle('Start a working session'));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledTimes(1));
    expect(createTerminalSession).toHaveBeenCalledTimes(2);
    const keys = createTerminalSession.mock.calls.map((call) => (call as unknown[])[2]);
    expect(keys[0]).toEqual({ operationKey: expect.stringMatching(/^op-/) });
    expect(keys[1]).toEqual(keys[0]);
  });

  it('keeps the durable key when the backend reports the operation pending', async () => {
    const pending = new ApiError(409, 'Operation is still pending', 'operation_pending');
    const createTerminalSession = vi.fn().mockRejectedValue(pending);
    const api = launchApi({ createTerminalSession });
    mountWith(api);
    fireEvent.click(await screen.findByTitle('Start a working session'));
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByTitle('Start a working session'));
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(2));
    const keys = createTerminalSession.mock.calls.map((call) => (call as unknown[])[2]);
    expect(keys[1]).toEqual(keys[0]);
  });});

describe('PlannerView summaries, exports and editing', () => {
  const readBlob = (blob: unknown) => new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob as Blob);
  });
  function stubDownloads() {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:x');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    return { createObjectURL, click };
  }

  it('downloads a summary with its dated task list as Markdown and HTML', async () => {
    const { createObjectURL, click } = stubDownloads();
    const today = todayIso();
    const tasks = [task({ id: 'a', title: 'Ship', status: 'done' }), task({ id: 'b', title: 'Alpha' }),
      task({ id: 'c', title: 'Parked', backloggedAt: today })];
    const api = client({
      generatePlannerSummary: vi.fn()
        .mockRejectedValueOnce('nope')
        .mockResolvedValueOnce({ scope: 'month', date: today, range: today.slice(0, 7), content: 'Month', taskCount: 1, createdAt: '' })
        .mockResolvedValueOnce({ scope: 'year', date: today, range: today.slice(0, 4), content: 'Year', taskCount: 2, createdAt: '' })
        .mockResolvedValueOnce({ scope: 'day', date: '1999-01-01', range: '1999-01-01', content: 'Empty', taskCount: 0, createdAt: '' }),
    }, tasks);
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary' }));
    expect(await screen.findByText('Could not generate the summary.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary' }));
    expect(await screen.findByText(/1 task$/)).toBeInTheDocument();
    expect(within(screen.getByRole('dialog', { name: 'AI task summary' })).getByText('Ship').closest('li')).toHaveClass('is-done');
    fireEvent.click(screen.getByTitle('Download the summary as Markdown'));
    const markdown = await readBlob(createObjectURL.mock.calls[0]![0]);
    expect(markdown).toContain('## Tasks (2)');
    expect(markdown).toContain(`- [x] \`${today}\` — Ship`);
    expect(markdown).toContain(`- [ ] \`${today}\` — Alpha`);
    expect(markdown).not.toContain('Parked');
    fireEvent.click(screen.getByTitle('Download the summary as HTML'));
    const html = await readBlob(createObjectURL.mock.calls[1]![0]);
    expect(html).toContain('<!doctype html>');
    fireEvent.click(screen.getByRole('tab', { name: 'Year' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary' }));
    expect(await screen.findByText(/2 tasks/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary' }));
    await screen.findByText('Empty');
    fireEvent.click(screen.getByTitle('Download the summary as Markdown'));
    const empty = await readBlob(createObjectURL.mock.calls[2]![0]);
    expect(empty).not.toContain('## Tasks');
    expect(click).toHaveBeenCalledTimes(3);
    click.mockRestore();
  });

  it('closes the export menu on outside clicks and validates tracked-work export dates', async () => {
    const { click } = stubDownloads();
    renderView(client({}, [task()]));
    fireEvent.click(await screen.findByTitle('Export work'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByTitle('Export work'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tracked work by period...' }));
    const dialog = screen.getByRole('dialog', { name: 'Export tracked work' });
    fireEvent.change(within(dialog).getByLabelText('Reference date'), { target: { value: '' } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a valid reference date.');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export tracked work' })).toBeNull());
    click.mockRestore();
  });

  it('navigates days, ignores invalid dates and toggles task details', async () => {
    renderView(client({}, [task()]));
    await screen.findByText('Fix the login bug');
    fireEvent.change(screen.getByLabelText('Jump to date'), { target: { value: '' } });
    expect(screen.getByText('Today')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByText('Fix the login bug')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ Add details' }));
    fireEvent.change(screen.getByLabelText('Task details'), { target: { value: 'More context' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hide details' }));
    expect(screen.queryByLabelText('Task details')).toBeNull();
    fireEvent.change(screen.getByLabelText('Repository for launches'), { target: { value: '' } });
    expect(screen.getByLabelText('Repository for launches')).toHaveValue('r1');
  });

  it('edits with the keyboard, discards blank edits, toggles done and unlinks a launch', async () => {
    const tasks = [task({ notes: 'Initial notes' }), task({ id: 't2', title: 'Launched', launchKind: 'session', sessionId: 's1', launchLabel: 'Deck' })];
    const api = client({}, tasks);
    renderView(api);
    expect(await screen.findByText('Initial notes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fix the login bug' }));
    const notes = screen.getByLabelText('Edit task notes');
    fireEvent.keyDown(notes, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', { title: 'Fix the login bug', notes: 'Initial notes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit "Fix the login bug"' }));
    fireEvent.keyDown(screen.getByLabelText('Edit task notes'), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(screen.getByLabelText('Edit task notes'), { key: 'Escape' });
    expect(screen.queryByLabelText('Edit task notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit "Fix the login bug"' }));
    fireEvent.keyDown(screen.getByLabelText('Edit task title'), { key: 'a', isComposing: true });
    fireEvent.keyDown(screen.getByLabelText('Edit task title'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit "Fix the login bug"' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit "Fix the login bug"' }));
    fireEvent.change(screen.getByLabelText('Edit task title'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByLabelText('Edit task title')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark "Fix the login bug" done' }));
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', { status: 'done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledWith('t2', { launchKind: null, featureId: null, sessionId: null, launchLabel: null }));
  });

  it('marks a finished task open again and deletes from the backlog', async () => {
    const today = todayIso();
    const api = client({}, [task({ status: 'done' }), task({ id: 'b1', title: 'Parked', backloggedAt: today })]);
    renderView(api);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mark "Fix the login bug" done' }));
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', { status: 'open' }));
    fireEvent.click(screen.getByTitle('Open the backlog'));
    fireEvent.change(screen.getByLabelText('Restore date for "Parked"'), { target: { value: 'not-a-date' } });
    fireEvent.change(screen.getByLabelText('Restore date for "Parked"'), { target: { value: '2030-01-02' } });
    expect(screen.getByLabelText('Restore date for "Parked"')).toHaveValue('2030-01-02');
    fireEvent.click(screen.getByRole('button', { name: 'Delete "Parked"' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.removePlannerTask).toHaveBeenCalledWith('b1'));
  });

  it('opens and closes the import dialog from the hero', async () => {
    renderView(client({ listPlannerImportSources: vi.fn().mockResolvedValue([]) } as Partial<ApiClient>));
    await screen.findByText('Nothing planned for this day');
    fireEvent.click(screen.getAllByTitle('Import tasks from Azure DevOps or GitHub')[1]!);
    fireEvent.click(await screen.findByRole('button', { name: 'Close import' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close import' })).toBeNull());
  });
});

describe('PlannerView quick add and launch details', () => {
  function Prefs({ values }: { values: Partial<UiPreferences> }) {
    const { setPrefs } = useUiPreferences();
    useEffect(() => { setPrefs(values); }, []);
    return null;
  }

  it('autocorrects as words complete, requires a title and reports unexpected add failures', async () => {
    const api = client({ createPlannerTask: vi.fn().mockRejectedValue('offline') });
    renderView(api);
    const input = await screen.findByLabelText('New task');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('Type a task to get started.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'fix teh ' } });
    expect(input).toHaveValue('fix the ');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Could not add the task.')).toBeInTheDocument();
  });

  it('keeps titles as typed when autoformat and suggestions are off', async () => {
    const api = client({}, [task({ title: 'write docs' })]);
    render(<ApiProvider value={api}><Prefs values={{ plannerAutoformat: false, plannerAutosuggest: false, plannerAutocorrect: false }} /><PlannerView onLaunch={vi.fn()} /></ApiProvider>);
    const input = await screen.findByLabelText('New task');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'write teh ' } });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.createPlannerTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'write teh' })));
    fireEvent.click(screen.getByRole('button', { name: 'write docs' }));
    fireEvent.change(screen.getByLabelText('Edit task title'), { target: { value: 'lower case' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', { title: 'lower case', notes: '' }));
    render(<Prefs values={{ plannerAutoformat: true, plannerAutosuggest: true, plannerAutocorrect: true }} />);
  });

  it('picks a suggestion with the mouse and closes suggestions on blur', async () => {
    renderView(client({}, [task({ title: 'Deploy the release' })]));
    const input = await screen.findByLabelText('New task');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Depl' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: 'Deploy the release' }));
    expect(input).toHaveValue('Deploy the release');
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('launches a pull-request review and reports a failed New Task launch', async () => {
    const onLaunch = vi.fn();
    const pr = task({ kind: 'pr', prUrl: 'https://github.com/acme/app/pull/9', title: 'Review PR 9' });
    const api = launchApi({ createPrFeature: vi.fn().mockResolvedValue({ id: 'f-pr', name: 'PR 9' }) } as Partial<ApiClient>, [pr]);
    const view = render(<ApiProvider value={api}><PlannerView onLaunch={onLaunch} /></ApiProvider>);
    fireEvent.click(await screen.findByTitle('Review the pull request'));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith({ kind: 'review-board', feature: { id: 'f-pr', name: 'PR 9' } }));
    view.unmount();
    const failing = launchApi({ createFeature: vi.fn().mockRejectedValue(new ApiError(500, 'feature store down')) }, [task({ id: 'agent-task' })]);
    render(<ApiProvider value={failing}><PlannerView onLaunch={onLaunch} /></ApiProvider>);
    fireEvent.click(await screen.findByTitle('Plan with the New Task agent'));
    expect(await screen.findByText(/feature store down/)).toBeInTheDocument();
  });
  it('ignores a second change to a task while one is saving and warns that linked work is kept on delete', async () => {
    let finish!: () => void;
    const updatePlannerTask = vi.fn(() => new Promise<PlannerTask>((resolve) => { finish = () => resolve(task()); }));
    const api = client({ updatePlannerTask }, [task({ launchKind: 'agent', featureId: 'f1', launchLabel: 'Agent run' })]);
    renderView(api);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mark "Fix the login bug" done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Defer "Fix the login bug" to backlog' }));
    expect(updatePlannerTask).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Delete "Fix the login bug"' }));
    expect(screen.getByText(/Its linked workspace feature and sessions are not deleted/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(api.removePlannerTask).not.toHaveBeenCalled();
    await act(async () => { finish(); });
  });

  it('renames launched features, skips unchanged names and keeps labels for missing targets', async () => {
    const renameFeature = vi.fn().mockRejectedValueOnce(new ApiError(404, 'gone')).mockResolvedValue({});
    const updatePlannerTask = vi.fn().mockResolvedValue(task());
    renderView(client({ renameFeature, updatePlannerTask } as Partial<ApiClient>, [
      task({ launchKind: 'agent', featureId: 'f1', launchLabel: null, title: 'Agent work' }),
      task({ id: 't2', title: 'Orphan', launchKind: 'session', sessionId: null, featureId: null, launchLabel: 'Orphaned' }),
    ]));
    const renameButtons = await screen.findAllByRole('button', { name: 'Rename' });
    fireEvent.click(renameButtons[0]!);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'a', isComposing: true });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Rename' })).toBeNull());
    expect(renameFeature).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]!);
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'New name' } });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Rename' }));
    await waitFor(() => expect(updatePlannerTask).toHaveBeenCalledWith('t1', { launchLabel: 'New name' }));
    expect(renameFeature).toHaveBeenCalledWith('f1', 'New name');
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[1]!);
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Label only' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    await waitFor(() => expect(updatePlannerTask).toHaveBeenCalledWith('t2', { launchLabel: 'Label only' }));
  });

  it('jumps to a picked date and shows an empty backlog', async () => {
    renderView(client());
    await screen.findByText('Nothing planned for this day');
    fireEvent.change(screen.getByLabelText('Jump to date'), { target: { value: '2030-05-06' } });
    expect(screen.getByRole('button', { name: 'Today' })).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Open the backlog'));
    expect(screen.getByText('The backlog is empty')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to planner' }));
    expect(screen.getByLabelText('New task')).toBeInTheDocument();
  });
});

describe('PlannerView remaining interactions', () => {
  it('keeps typed guidance and ignores guidance that arrives after closing', async () => {
    let guide!: (value: { day: string; month: string; year: string }) => void;
    const getPlannerSummaryGuidance = vi.fn(() => new Promise<{ day: string; month: string; year: string }>((resolve) => { guide = resolve; }));
    renderView(client({ getPlannerSummaryGuidance } as Partial<ApiClient>));
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    fireEvent.change(screen.getByLabelText('Summary guidance'), { target: { value: 'My own prompt' } });
    await act(async () => { guide({ day: 'Day guide', month: 'Month guide', year: 'Year guide' }); });
    expect(screen.getByLabelText('Summary guidance')).toHaveValue('My own prompt');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('drops guidance that resolves after the dialog closed', async () => {
    let guide!: (value: { day: string; month: string; year: string }) => void;
    const getPlannerSummaryGuidance = vi.fn(() => new Promise<{ day: string; month: string; year: string }>((resolve) => { guide = resolve; }));
    renderView(client({ getPlannerSummaryGuidance } as Partial<ApiClient>));
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => { guide({ day: 'Day guide', month: 'Month guide', year: 'Year guide' }); });
    fireEvent.click(screen.getByRole('button', { name: 'AI summary' }));
    await waitFor(() => expect(getPlannerSummaryGuidance).toHaveBeenCalledTimes(2));
  });

  it('starts keyboard suggestion navigation from the last item with ArrowUp', async () => {
    renderView(client({}, [task({ title: 'Deploy alpha' }), task({ id: 't2', title: 'Deploy beta' })]));
    const input = await screen.findByLabelText('New task');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Deploy' } });
    await screen.findByRole('listbox');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const options = screen.getAllByRole('option');
    expect(options.at(-1)).toHaveAttribute('aria-selected', 'true');
  });

  it('uses generic messages for unexpected save and delete failures', async () => {
    const api = client({ updatePlannerTask: vi.fn().mockRejectedValue('nope'), removePlannerTask: vi.fn().mockRejectedValue(new Error('')) }, [task()]);
    renderView(api);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mark "Fix the login bug" done' }));
    expect(await screen.findByText('That change could not be saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete "Fix the login bug"' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Could not delete the task.')).toBeInTheDocument();
  });

  it('opens import from the toolbar', async () => {
    renderView(client({ listPlannerImportSources: vi.fn().mockResolvedValue([]) } as Partial<ApiClient>));
    await screen.findByText('Nothing planned for this day');
    fireEvent.click(screen.getAllByTitle('Import tasks from Azure DevOps or GitHub')[0]!);
    expect(await screen.findByRole('button', { name: 'Close import' })).toBeInTheDocument();
  });
});

describe('PlannerView launch and import edge cases', () => {
  const ready = {
    defaultProvider: 'cli',
    providers: [{ id: 'cli', installed: true, automation: { supported: true, reason: null } }],
  };
  const blocked = {
    ...ready,
    providers: [{ id: 'cli', installed: true, automation: { supported: false, reason: 'Automation is now blocked.' } }],
  };

  it('re-checks readiness before generating a summary or rebuilding an automated launch', async () => {
    const api = launchApi({
      getProviderBootstrap: vi.fn().mockResolvedValue(ready),
      getFeature: vi.fn().mockRejectedValue(new ApiError(404, 'gone')),
    } as Partial<ApiClient>, [task({ launchKind: 'agent', featureId: 'f9', launchLabel: 'Agent run' })]);
    render(<ApiProvider value={api}><AutomationReadinessProvider><PlannerView onLaunch={vi.fn()} /></AutomationReadinessProvider></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'AI summary' }));
    await screen.findByLabelText('Summary guidance');
    act(() => { window.dispatchEvent(new CustomEvent(PROVIDER_CHANGED, { detail: blocked })); });
    fireEvent.click(screen.getByText('Generate summary'));
    expect(api.generatePlannerSummary).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByTitle('Open New Task'));
    await waitFor(() => expect(api.getFeature).toHaveBeenCalledWith('f9'));
    await act(async () => {});
    expect(api.createFeature).not.toHaveBeenCalled();
  });

  it('reopens a launched session that still exists', async () => {
    const onLaunch = vi.fn();
    const api = launchApi({ getSession: vi.fn().mockResolvedValue(startedSession) } as Partial<ApiClient>, [
      task({ launchKind: 'session', sessionId: 's1', featureId: 'f1', launchLabel: 'Login fix' }),
    ]);
    render(<ApiProvider value={api}><PlannerView onLaunch={onLaunch} /></ApiProvider>);
    fireEvent.click(await screen.findByTitle('Open Session'));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith({ kind: 'session', session: startedSession, label: 'Login fix' }));
    expect(api.createTerminalSession).not.toHaveBeenCalled();
  });

  it('starts over instead of reusing a launch target that disappeared mid-launch', async () => {
    const createTerminalSession = vi.fn()
      .mockRejectedValueOnce(new ApiError(404, 'feature vanished'))
      .mockResolvedValue(startedSession);
    const api = launchApi({ createTerminalSession });
    renderView(api);
    fireEvent.click(await screen.findByTitle('Start a working session'));
    expect(await screen.findByText(/feature vanished|no longer exists/i)).toBeInTheDocument();
    const featuresBefore = vi.mocked(api.createFeature).mock.calls.length;
    fireEvent.click(await screen.findByTitle('Start a working session'));
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.createFeature).mock.calls.length).toBe(featuresBefore * 2);
  });

  it('refuses a new launch while earlier launches have unconfirmed results', async () => {
    const api = launchApi();
    const registry = launchRegistryFor(api);
    for (let index = 0; index < MAX_RETAINED_LAUNCHES; index += 1) {
      registry.retained.set(`other-${index}`, { attempt: { op: 'session', answered: false } });
    }
    renderView(api);
    fireEvent.click(await screen.findByTitle('Start a working session'));
    expect(await screen.findByText(/Too many earlier launches have an unconfirmed result/)).toBeInTheDocument();
    expect(api.createFeature).not.toHaveBeenCalled();
  });

  it('admits only the first of two launches requested in the same tick', async () => {
    let release: (value: Session) => void = () => {};
    const createTerminalSession = vi.fn(() => new Promise<Session>((resolve) => { release = resolve; }));
    const api = launchApi({ createTerminalSession }, [task(), task({ id: 't2', title: 'Write the docs' })]);
    renderView(api);
    await screen.findByText('Write the docs');
    const [first, second] = screen.getAllByTitle('Start a working session');
    act(() => {
      fireEvent.click(first!);
      fireEvent.click(second!);
    });
    await waitFor(() => expect(createTerminalSession).toHaveBeenCalledTimes(1));
    release(startedSession);
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledTimes(1));
    expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', expect.anything());
    expect(createTerminalSession).toHaveBeenCalledTimes(1);
  });

  it('renames a launched feature that still exists', async () => {
    const renameFeature = vi.fn().mockResolvedValue({});
    const api = client({ renameFeature } as Partial<ApiClient>, [
      task({ launchKind: 'agent', featureId: 'f1', launchLabel: 'Agent run' }),
    ]);
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: 'Better name' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' });
    await waitFor(() => expect(api.updatePlannerTask).toHaveBeenCalledWith('t1', { launchLabel: 'Better name' }));
    expect(renameFeature).toHaveBeenCalledWith('f1', 'Better name');
  });

  it('refreshes tasks while importing and closes the dialog once the import completes', async () => {
    const api = client({
      listRepos: vi.fn().mockResolvedValue([{ id: 'g1', provider: 'github', name: 'gh/app' }]),
      listRepoIssues: vi.fn().mockResolvedValue([{
        provider: 'github', number: 7, title: 'Imported issue', url: 'https://gh/issues/7', state: 'open',
        author: 'bob', assignees: [], labels: [], createdAt: null,
      }]),
    } as Partial<ApiClient>);
    renderView(api);
    await screen.findByText('Nothing planned for this day');
    fireEvent.click(screen.getAllByTitle('Import tasks from Azure DevOps or GitHub')[0]!);
    fireEvent.click(await screen.findByRole('tab', { name: 'GitHub Issues' }));
    fireEvent.click(await screen.findByText('Imported issue'));
    const loads = vi.mocked(api.listPlannerTasks).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 to Task Tracker' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Import tasks' })).toBeNull());
    expect(api.createPlannerTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Imported issue' }));
    await waitFor(() => expect(vi.mocked(api.listPlannerTasks).mock.calls.length).toBeGreaterThan(loads));
  });

  it('offers tracked-work evidence for automatically tracked backlog tasks', async () => {
    renderView(client({}, [task({ id: 'b1', title: 'Parked', backloggedAt: todayIso(), automaticallyTracked: true })]));
    await screen.findByText('Nothing planned for this day');
    fireEvent.click(screen.getByTitle('Open the backlog'));
    expect(screen.getByRole('button', { name: 'Show tracked work evidence' })).toBeInTheDocument();
  });
});