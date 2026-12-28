import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { initialLiveState } from '../../lib/stream.js';
import type { Automation, AutomationRun, Subagent } from '../../lib/types.js';
import {
  resetMicrosoftSignedIn,
  setMicrosoftSignedIn,
} from '../../lib/microsoft-identity.js';
import { AutomationsView } from './automations-view.js';
import { AutomationReadinessProvider } from '../../app/automation-readiness.js';
import { CliSection } from '../settings/cli-section.js';

function automation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'a1',
    name: 'Watch CI',
    mode: 'long',
    status: 'active',
    origin: { sessionId: null, featureId: 'f1' },
    check: { type: 'ci-pipeline', repo: 'o/r' },
    condition: { type: 'ai-verdict' },
    action: { type: 'report', prompt: 'go' },
    intervalMs: 300_000,
    maxRuns: null,
    runCount: 0,
    progress: null,
    plannedSteps: [],
    lastOccurrenceKey: null,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    lastCheckedAt: null,
    nextRunAt: null,
    failure: null,
    ...overrides,
  };
}

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'r1',
    automationId: 'a1',
    source: 'scheduled',
    phase: 'finished',
    scheduledForAt: null,
    occurrenceKey: null,
    dedupeKey: 'scheduled:a1:r1',
    startedAt: '2024-01-01T00:00:00.000Z',
    dispatchedAt: '2024-01-01T00:00:00.000Z',
    endedAt: '2024-01-01T00:00:01.000Z',
    triggered: true,
    status: 'ok',
    detail: 'went green',
    sessionId: null,
    report: null,
    ...overrides,
  };
}

function client(
  automations: Automation[],
  overrides: Partial<ApiClient> = {},
  subagents: Subagent[] = [],
): ApiClient {
  return {
    listAutomations: vi.fn().mockResolvedValue({ automations, subagents }),
    getAutomation: vi.fn().mockResolvedValue({
      automation: automations[0] ?? null,
      runs: [run()],
      subagents: [],
    }),
    pauseAutomation: vi.fn().mockResolvedValue(automation()),
    resumeAutomation: vi.fn().mockResolvedValue(automation()),
    cancelAutomation: vi.fn().mockResolvedValue(automation()),
    runAutomation: vi.fn().mockResolvedValue(automation()),
    deleteAutomation: vi.fn().mockResolvedValue({ id: 'a1' }),
    updateAutomationInterval: vi.fn().mockResolvedValue(automation()),
    githubSignInStart: vi.fn().mockResolvedValue({
      userCode: 'ABCD-1234',
      verificationUri: 'https://github.com/login/device',
      deviceCode: 'dev-code',
      interval: 5,
      expiresIn: 900,
    }),
    githubSignInPoll: vi.fn().mockResolvedValue({ status: 'pending' }),
    azureSignIn: vi
      .fn()
      .mockResolvedValue({ authenticated: true, account: 'alice', message: null }),
    ...overrides,
  } as unknown as ApiClient;
}

function renderView(api: ApiClient, live = initialLiveState) {
  return render(
    <ApiProvider value={api}>
      <AutomationsView live={live} />
    </ApiProvider>,
  );
}

describe('AutomationsView', () => {
  it('separates failed checks, negative verdicts and task completion without running checks', async () => {
    const failed = 'Check failed: Provider failed';
    const monitor = automation({
      progress: failed, nextRunAt: '2026-11-02T23:00:00.000Z',
    });
    const api = client([monitor], {
      getAutomation: vi.fn().mockResolvedValue({
        automation: monitor, subagents: [], runs: [
          run({ id: 'failed', status: 'failed', triggered: false, detail: failed }),
          run({ id: 'no', triggered: false, detail: 'Checked: no' }),
        ],
      }),
    });
    renderView(api);
    await screen.findByText('Last check failed');
    expect(screen.getByRole('img', { name: 'Watching' })).toBeInTheDocument();
    expect(screen.getByText(/The monitor is still watching/)).toHaveTextContent('Another check is scheduled');
    expect(screen.getByText(/No diagnostic detail was captured/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Logs/ }));
    await screen.findByText('Check answered no; no action was run.');
    expect(screen.getByText('Check failed')).toBeInTheDocument();
    expect(screen.getByText('Checked')).toBeInTheDocument();
    expect(screen.queryByText('Succeeded')).toBeNull();
    expect(screen.queryByText('Checked · Check failed: Provider failed')).toBeNull();
    expect(screen.getAllByText('Technical details')).toHaveLength(2);
    expect(api.runAutomation).not.toHaveBeenCalled();
  });
  it('hides unsupported AI execution, preserves manual monitors and reveals experiments only through Settings', async () => {
    localStorage.clear();
    const api = client([
      automation({ id: 'ai', name: 'AI monitor', status: 'paused' }),
      automation({ id: 'manual', name: 'Manual monitor', status: 'paused',
        action: { type: 'command' }, condition: { type: 'always' } }),
    ], { getProviderBootstrap: vi.fn().mockResolvedValue({
      defaultProvider: 'agency', providers: [{ id: 'agency', installed: true,
        automation: { supported: false, reason: 'Interactive only.' } }],
    }) });
    render(<ApiProvider value={api}><AutomationReadinessProvider>
      <AutomationsView live={initialLiveState} /><CliSection />
    </AutomationReadinessProvider></ApiProvider>);
    await screen.findByText('AI monitor');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Resume' })).toHaveLength(1));
    expect(screen.getAllByRole('button', { name: 'Run now' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show unavailable IDE features (experimental)' }));
    expect(screen.getAllByRole('button', { name: 'Resume' })).toHaveLength(2);
    expect(api.resumeAutomation).not.toHaveBeenCalled();
    expect(api.runAutomation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show unavailable IDE features (experimental)' }));
    localStorage.clear();
  });
  it('distinguishes an unreadable monitor list from an empty list', async () => {
    renderView(client([], { listAutomations: vi.fn().mockRejectedValue(new Error('503 monitors unavailable')) }));
    await screen.findByText(/The list is unknown, not empty/);
    expect(screen.queryByText('No monitors yet')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Refresh/ })).toBeEnabled();
  });
  beforeEach(() => {
    resetMicrosoftSignedIn();
  });

  it('segregates monitors into running, needs-sign-in, paused, and finished', async () => {
    const api = client([
      automation({ id: 'r', name: 'Running one', status: 'active' }),
      automation({ id: 'p', name: 'Paused one', status: 'paused' }),
      automation({ id: 'n', name: 'Auth one', status: 'needs-auth' }),
      automation({ id: 'f', name: 'Done one', status: 'completed' }),
    ]);
    const { container } = renderView(api);
    expect(await screen.findByText('Running one')).toBeInTheDocument();
    const titles = Array.from(
      container.querySelectorAll('.automation-section-title'),
    ).map((el) => el.textContent);
    expect(titles.some((t) => t?.includes('Watching'))).toBe(true);
    expect(titles.some((t) => t?.includes('Paused'))).toBe(true);
    expect(titles.some((t) => t?.includes('Needs sign-in'))).toBe(true);
    expect(titles.some((t) => t?.includes('Finished'))).toBe(true);
  });

  it('shows an animated status dot per motion state', async () => {
    const { container } = renderView(
      client([
        automation({ id: 'r', name: 'R', status: 'active' }),
        automation({ id: 'p', name: 'P', status: 'paused' }),
        automation({ id: 'f', name: 'F', status: 'failed' }),
      ]),
    );
    await screen.findByText('R');
    const motions = Array.from(
      container.querySelectorAll('.monitor-status-dot'),
    ).map((el) => el.getAttribute('data-motion'));
    expect(motions).toContain('running');
    expect(motions).toContain('paused');
    expect(motions).toContain('stopped');
  });

  it('refreshes the monitor list on demand', async () => {
    const api = client([automation()]);
    renderView(api);
    await screen.findByText('Watch CI');

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => expect(api.listAutomations).toHaveBeenCalledTimes(2));
  });

  it('renders a progress bar, ETA, and current call for a capped running monitor', async () => {
    const { container } = renderView(
      client([
        automation({
          maxRuns: 288,
          runCount: 144,
          intervalMs: 300_000,
          plannedSteps: [
            { id: 's1', label: 'Wait for green', status: 'active', detail: null },
          ],
        }),
      ]),
    );
    await screen.findByText('Watch CI');
    expect(container.querySelector('.automation-progressbar')).not.toBeNull();
    expect(screen.getByText(/left/)).toBeInTheDocument();
    expect(screen.getByText(/Now: Wait for green/)).toBeInTheDocument();
  });

  it('renders planned step details when present', async () => {
    renderView(
      client([
        automation({
          plannedSteps: [
            {
              id: 's1',
              label: 'Wait for green',
              status: 'active',
              detail: 'Watching workflow 42',
            },
          ],
        }),
      ]),
    );

    await screen.findByText('Watch CI');
    expect(screen.getByText('Watching workflow 42')).toBeInTheDocument();
  });

  it('shows last-checked and countdown metadata when available', async () => {
    renderView(
      client([
        automation({
          lastCheckedAt: '2024-01-01T00:00:00.000Z',
          nextRunAt: '2099-01-01T00:00:30.000Z',
        }),
      ]),
    );

    await screen.findByText('Watch CI');
    expect(screen.getByText(/Last checked/i)).toBeInTheDocument();
    expect(screen.getByText(/in /i)).toBeInTheDocument();
  });

  it('pauses, runs, stops, and deletes a running monitor', async () => {
    const api = client([automation({ status: 'active' })]);
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    await waitFor(() => expect(api.pauseAutomation).toHaveBeenCalledWith('a1'));
    await waitFor(() => expect(screen.getByRole('button', { name: /run now/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /run now/i }));
    await waitFor(() => expect(api.runAutomation).toHaveBeenCalledWith('a1', undefined));
    await waitFor(() => expect(screen.getByRole('button', { name: /stop/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    let dialog = await screen.findByRole('dialog', { name: 'Stop this monitor?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.cancelAutomation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    dialog = await screen.findByRole('dialog', { name: 'Stop this monitor?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop monitor' }));
    await waitFor(() => expect(api.cancelAutomation).toHaveBeenCalledWith('a1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(screen.getByRole('button', { name: /delete watch ci/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /delete watch ci/i }));
    dialog = await screen.findByRole('dialog', { name: 'Delete this monitor?' });
    expect(within(dialog).getByText(/run history will be removed/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteAutomation).toHaveBeenCalledWith('a1'));
  });

  it('disables every card action while one is in flight', async () => {
    let finishPause!: () => void;
    const api = client([automation({ status: 'active' })], {
      pauseAutomation: vi.fn(() => new Promise<Automation>((resolve) => { finishPause = () => resolve(automation()); })),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    const pausing = await screen.findByRole('button', { name: /pausing/i });
    expect(pausing).toBeDisabled();
    for (const name of [/run now/i, /stop/i, /delete watch ci/i]) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', 'Wait for the current action on this monitor to finish.');
    }
    expect(screen.getByLabelText(/Poll frequency/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: /logs/i })).toBeEnabled();
    finishPause();
    await waitFor(() => expect(screen.getByRole('button', { name: /run now/i })).toBeEnabled());
  });

  it('resumes a paused monitor', async () => {
    const api = client([automation({ status: 'paused' })]);
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /resume/i }));
    await waitFor(() => expect(api.resumeAutomation).toHaveBeenCalledWith('a1'));
  });

  it('color-codes lifecycle action buttons by semantic tone', async () => {
    const api = client([automation({ status: 'active' })]);
    renderView(api);
    await screen.findByText('Watch CI');
    expect(screen.getByRole('button', { name: /pause/i })).toHaveClass(
      'tone-pause',
    );
    expect(screen.getByRole('button', { name: /run now/i })).toHaveClass(
      'tone-run',
    );
    expect(screen.getByRole('button', { name: /stop/i })).toHaveClass(
      'tone-stop',
    );
    expect(screen.getByRole('button', { name: /delete/i })).toHaveClass(
      'tree-action-danger',
    );
  });

  it('tints the running monitor card and section icon green', async () => {
    const api = client([automation({ status: 'active' })]);
    const { container } = renderView(api);
    await screen.findByText('Watch CI');
    expect(container.querySelector('.automation-card')).toHaveAttribute(
      'data-motion',
      'running',
    );
    expect(
      container.querySelector('.automation-section-title'),
    ).toHaveAttribute('data-section', 'running');
  });

  it('changes the poll frequency', async () => {
    const api = client([automation({ intervalMs: 300_000 })]);
    renderView(api);
    await screen.findByText('Watch CI');
    const select = screen.getByLabelText(/Poll frequency/i) as HTMLSelectElement;
    expect(select.value).toBe('300000');
    fireEvent.change(select, { target: { value: '60000' } });
    await waitFor(() =>
      expect(api.updateAutomationInterval).toHaveBeenCalledWith('a1', 60_000),
    );
  });

  it('surfaces a poll-frequency update error', async () => {
    const api = client([automation({ intervalMs: 300_000 })], {
      updateAutomationInterval: vi
        .fn()
        .mockRejectedValue(new Error('interval boom')),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.change(screen.getByLabelText(/Poll frequency/i), {
      target: { value: '60000' },
    });
    expect(await screen.findByText('interval boom')).toBeInTheDocument();
  });

  it('stringifies non-Error poll-frequency update failures', async () => {
    const api = client([automation({ intervalMs: 300_000 })], {
      updateAutomationInterval: vi.fn().mockRejectedValue('interval boom'),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.change(screen.getByLabelText(/Poll frequency/i), {
      target: { value: '60000' },
    });
    expect(await screen.findByText('interval boom')).toBeInTheDocument();
  });

  it('expands detailed logs and lists runs', async () => {
    const api = client([automation()]);
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText(/Condition met → went green/)).toBeInTheDocument();
    expect(api.getAutomation).toHaveBeenCalledWith('a1');
    expect(screen.getByText('Action completed')).toBeInTheDocument();
  });

  it('renders a persisted report body in the run history', async () => {
    const api = client([automation()], {
      getAutomation: vi.fn().mockResolvedValue({
        automation: automation(),
        runs: [
          run({
            id: 'report-run',
            detail: 'Report generated',
            report: 'Durable report body',
          }),
        ],
        subagents: [],
      }),
    });

    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: /Logs/i }));

    expect(await screen.findByText('Durable report body')).toBeInTheDocument();
  });

  it('shows a loading state while logs are in flight', async () => {
    let resolveLogs!: (value: {
      automation: Automation;
      runs: AutomationRun[];
      subagents: Subagent[];
    }) => void;
    const api = client([automation()], {
      getAutomation: vi.fn(
        () =>
          new Promise<{
            automation: Automation;
            runs: AutomationRun[];
            subagents: Subagent[];
          }>((resolve) => {
            resolveLogs = resolve;
          }),
      ),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText(/loading logs/i)).toBeInTheDocument();

    resolveLogs({
      automation: automation(),
      runs: [run()],
      subagents: [],
    });

    expect(await screen.findByText(/Condition met → went green/)).toBeInTheDocument();
  });

  it('renders queued and uncertain run phases truthfully in the logs', async () => {
    const api = client([automation()], {
      getAutomation: vi.fn().mockResolvedValue({
        automation: automation(),
        runs: [
          run({ id: 'queued', phase: 'queued', status: 'skipped', detail: 'Queued to check' }),
          run({
            id: 'uncertain',
            phase: 'uncertain',
            status: 'failed',
            detail: 'Previous backend stopped before this run completed',
          }),
        ],
        subagents: [],
      }),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText('Queued')).toBeInTheDocument();
    expect(screen.getByText('Uncertain')).toBeInTheDocument();
    expect(
      screen.getByText('Previous backend stopped before this run completed'),
    ).toBeInTheDocument();
  });

  it('shows an empty log message when a monitor has no runs', async () => {
    const api = client([automation()], {
      getAutomation: vi.fn().mockResolvedValue({
        automation: automation(),
        runs: [],
        subagents: [],
      }),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(
      await screen.findByText('No runs recorded yet.'),
    ).toBeInTheDocument();
  });

  it('refreshes visible logs when the automation updates and when the logs are reopened', async () => {
    const getAutomation = vi
      .fn()
      .mockResolvedValueOnce({
        automation: automation(),
        runs: [run({ id: 'queued', phase: 'queued', status: 'skipped', detail: 'Queued to check' })],
        subagents: [],
      })
      .mockResolvedValueOnce({
        automation: automation({ progress: 'Running action', updatedAt: '2024-01-01T00:01:00.000Z' }),
        runs: [run({ id: 'acting', phase: 'acting', status: 'skipped', detail: 'Running action' })],
        subagents: [],
      })
      .mockResolvedValueOnce({
        automation: automation({ updatedAt: '2024-01-01T00:02:00.000Z' }),
        runs: [run({ id: 'done', detail: 'went green' })],
        subagents: [],
      });
    const api = client([automation()], { getAutomation });
    const view = renderView(api);
    await screen.findByText('Watch CI');

    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText('Queued')).toBeInTheDocument();

    view.rerender(
      <ApiProvider value={api}>
        <AutomationsView
          live={{
            ...initialLiveState,
            automations: {
              a1: automation({
                progress: 'Running action',
                updatedAt: '2024-01-01T00:01:00.000Z',
              }),
            },
          }}
        />
      </ApiProvider>,
    );

    expect(await screen.findByText('Running action')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^logs$/i }));
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText(/Condition met → went green/)).toBeInTheDocument();
    expect(getAutomation).toHaveBeenCalledTimes(3);
  });

  it('ignores stale log responses after a newer refresh wins', async () => {
    let resolveFirst!: (value: {
      automation: Automation;
      runs: AutomationRun[];
      subagents: Subagent[];
    }) => void;
    const getAutomation = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        automation: automation({ progress: 'Running action', updatedAt: '2024-01-01T00:01:00.000Z' }),
        runs: [run({ id: 'new', detail: 'fresh detail' })],
        subagents: [],
      });
    const api = client([automation()], { getAutomation });
    const view = renderView(api);
    await screen.findByText('Watch CI');

    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    await waitFor(() => expect(getAutomation).toHaveBeenCalledTimes(1));

    view.rerender(
      <ApiProvider value={api}>
        <AutomationsView
          live={{
            ...initialLiveState,
            automations: {
              a1: automation({
                progress: 'Running action',
                updatedAt: '2024-01-01T00:01:00.000Z',
              }),
            },
          }}
        />
      </ApiProvider>,
    );

    expect(await screen.findByText(/fresh detail/)).toBeInTheDocument();
    resolveFirst({
      automation: automation(),
      runs: [run({ id: 'old', detail: 'stale detail' })],
      subagents: [],
    });

    await waitFor(() => {
      expect(screen.queryByText(/stale detail/)).toBeNull();
    });
    expect(screen.getByText(/fresh detail/)).toBeInTheDocument();
  });

  it('surfaces a lifecycle action error', async () => {
    const api = client([automation({ status: 'active' })], {
      pauseAutomation: vi.fn().mockRejectedValue(new Error('nope')),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    expect(await screen.findByText('nope')).toBeInTheDocument();
  });

  it('stringifies non-Error lifecycle failures', async () => {
    const api = client([automation({ status: 'active' })], {
      pauseAutomation: vi.fn().mockRejectedValue('nope'),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /pause/i }));
    expect(await screen.findByText('nope')).toBeInTheDocument();
  });

  it('surfaces a delete failure', async () => {
    const api = client([automation({ status: 'active' })], {
      deleteAutomation: vi.fn().mockRejectedValue(new Error('delete boom')),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /delete watch ci/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this monitor?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByText('delete boom')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Delete this monitor?' })).toBeInTheDocument();
  });

  it('renders a failure message when a monitor failed without uncertainty', async () => {
    renderView(
      client([
        automation({
          status: 'failed',
          failure: 'Check failed: boom',
        }),
      ]),
    );

    expect(await screen.findByText('Check failed: boom')).toBeInTheDocument();
  });

  it('surfaces a logs load error', async () => {
    const api = client([automation()], {
      getAutomation: vi.fn().mockRejectedValue(new Error('logs boom')),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText('logs boom')).toBeInTheDocument();
  });

  it('stringifies non-Error log load failures', async () => {
    const api = client([automation()], {
      getAutomation: vi.fn().mockRejectedValue('logs boom'),
    });
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    expect(await screen.findByText('logs boom')).toBeInTheDocument();
  });

  it('renders the empty state when there are no monitors', async () => {
    const api = client([]);
    renderView(api);
    expect(await screen.findByText('No monitors yet')).toBeInTheDocument();
  });

  it('shows the sign-in guidance and resume for a needs-auth monitor', async () => {
    const api = client([automation({ status: 'needs-auth' })]);
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;
    expect(within(card).getByRole('alert')).toHaveTextContent(
      'Sign-in required',
    );
    fireEvent.click(
      within(card).getByRole('button', { name: /Already signed in — resume/i }),
    );
    await waitFor(() => expect(api.resumeAutomation).toHaveBeenCalledWith('a1'));
    expect(within(card).queryByRole('button', { name: /run now/i })).toBeNull();
  });

  it('opens an interactive sign-in window from a needs-auth monitor', async () => {
    const api = client([automation({ status: 'needs-auth' })]);
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));
    expect(await screen.findByText('Sign in to GitHub')).toBeInTheDocument();
    await waitFor(() => expect(api.githubSignInStart).toHaveBeenCalled());
  });

  it('runs Microsoft sign-in and resumes an Azure-blocked monitor', async () => {
    setMicrosoftSignedIn(false);
    const api = client([
      automation({
        status: 'needs-auth',
        check: {
          type: 'ci-pipeline',
          provider: 'azure',
          repo: 'contoso/project',
        },
      }),
    ]);
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;

    fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));

    await waitFor(() => expect(api.azureSignIn).toHaveBeenCalledWith('contoso'));
    await waitFor(() => expect(api.resumeAutomation).toHaveBeenCalledWith('a1'));
    expect(api.githubSignInStart).not.toHaveBeenCalled();
  });

  it('keeps a needs-auth monitor parked when Microsoft sign-in does not complete', async () => {
    setMicrosoftSignedIn(false);
    const api = client([
      automation({
        status: 'needs-auth',
        failure: 'Agency requires Microsoft sign-in.',
      }),
    ], {
      azureSignIn: vi.fn().mockResolvedValue({
        authenticated: false,
        account: null,
        message: 'Sign-in was cancelled before it finished.',
      }),
    });
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;

    fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));

    expect(
      await within(card).findByText('Sign-in was cancelled before it finished.'),
    ).toBeInTheDocument();
    expect(api.resumeAutomation).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation before retrying uncertain work', async () => {
    const uncertain = automation({
      status: 'failed',
      mode: 'short',
      progress:
        'A previous action may already have executed for occurrence "run-1".',
      uncertainty: {
        summary:
          'A previous action may already have executed for occurrence "run-1". Automatic retries stay blocked until you explicitly confirm a retry.',
        unresolvedRunIds: ['u1', 'u2'],
      },
    });
    const api = client([uncertain]);
    renderView(api);

    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;
    expect(within(card).getByRole('alert')).toHaveTextContent(
      /possible duplicate action/i,
    );

    fireEvent.click(within(card).getByRole('button', { name: /run now/i }));
    expect(api.runAutomation).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/retry a possibly duplicated action/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry anyway/i }));

    await waitFor(() =>
      expect(api.runAutomation).toHaveBeenCalledWith('a1', {
        uncertaintyAcknowledgement: {
          snapshotRunIds: ['u1', 'u2'],
          targetRunIds: ['u1', 'u2'],
        },
      }),
    );
  });

  it('lets the user dismiss an uncertain retry confirmation without dispatching', async () => {
    const api = client([
      automation({
        status: 'failed',
        mode: 'short',
        uncertainty: {
          summary: 'Possible duplicate action.',
          unresolvedRunIds: ['u1'],
        },
      }),
    ]);
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;

    fireEvent.click(within(card).getByRole('button', { name: /run now/i }));
    expect(await screen.findByText(/retry a possibly duplicated action/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    await waitFor(() => {
      expect(screen.queryByText(/retry a possibly duplicated action/i)).toBeNull();
    });
    expect(api.runAutomation).not.toHaveBeenCalled();
  });

  it('keeps the uncertainty confirmation open when an acknowledged retry is rejected', async () => {
    const api = client([
      automation({
        status: 'failed',
        mode: 'short',
        uncertainty: {
          summary: 'Possible duplicate action.',
          unresolvedRunIds: ['u1'],
        },
      }),
    ], {
      runAutomation: vi
        .fn()
        .mockRejectedValue(
          new Error(
            'A queued scheduled run already owns this monitor, so the retry acknowledgement could not be applied. Wait for it to finish or cancel it, then refresh and retry.',
          ),
        ),
    });
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;

    fireEvent.click(within(card).getByRole('button', { name: /run now/i }));
    fireEvent.click(screen.getByRole('button', { name: /retry anyway/i }));

    expect(
      await screen.findByText(/retry acknowledgement could not be applied/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/retry a possibly duplicated action/i),
    ).toBeInTheDocument();
    expect(api.runAutomation).toHaveBeenCalledTimes(1);
  });

  it('keeps the uncertainty warning visible across live refreshes', async () => {
    const initial = automation({
      status: 'active',
      uncertainty: {
        summary:
          'A previous action may already have executed for occurrence "run-1". Automatic retries stay blocked until you explicitly confirm a retry.',
        unresolvedRunIds: ['u1'],
      },
    });
    const api = client([initial]);
    const view = renderView(api);
    const card = (await screen.findByText('Watch CI')).closest(
      '.automation-card',
    ) as HTMLElement;
    expect(within(card).getByRole('alert')).toHaveTextContent(
      /possible duplicate action/i,
    );

    view.rerender(
      <ApiProvider value={api}>
        <AutomationsView
          live={{
            ...initialLiveState,
            automations: {
              a1: automation({
                status: 'active',
                progress: 'Waiting for status "completed" · last result: completed',
                updatedAt: '2024-01-01T00:01:00.000Z',
                uncertainty: {
                  summary:
                    'A previous action may already have executed for occurrence "run-1". Automatic retries stay blocked until you explicitly confirm a retry.',
                  unresolvedRunIds: ['u1'],
                },
              }),
            },
          }}
        />
      </ApiProvider>,
    );

    expect(within(card).getByRole('alert')).toHaveTextContent(
      /possible duplicate action/i,
    );
    expect(within(card).getByRole('alert')).toHaveTextContent(
      /automatic retries stay blocked/i,
    );
  });

  it('renders subagents when present', async () => {
    const subagent: Subagent = {
      id: 'g1',
      automationId: 'a1',
      origin: { sessionId: null, featureId: null },
      task: 'Analyze failure',
      status: 'running',
      progress: 'reading logs',
      result: 'final summary',
      sessionId: null,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const api = client([], {}, [subagent]);
    renderView(api);
    expect(await screen.findByText('Analyze failure')).toBeInTheDocument();
    expect(screen.getByText('Subagents')).toBeInTheDocument();
    expect(screen.getByText('reading logs')).toBeInTheDocument();
    expect(screen.getByText(/final summary/i)).toBeInTheDocument();
  });

  it.each([
    ['an AI monitor without a Microsoft session', {}, undefined],
    ['a non-pipeline Azure check', { name: 'Azure health', check: { type: 'http', url: 'https://x' } }, undefined],
    ['an Azure pipeline without a repository', { check: { type: 'ci-pipeline', provider: 'azure' } }, undefined],
    ['an Azure pipeline with a URL repository', { check: { type: 'ci-pipeline', provider: 'azure', repo: 'https://dev.azure.com/contoso/p' } }, 'https://dev.azure.com/contoso/p'],
    ['an Azure pipeline without an organization', { check: { type: 'ci-pipeline', provider: 'azure', repo: '/project' } }, undefined],
  ] as const)('signs in to Microsoft for %s', async (_name, overrides, target) => {
    setMicrosoftSignedIn(false);
    const api = client([automation({ status: 'needs-auth', ...(overrides as Partial<Automation>) })]);
    renderView(api);
    const card = (await screen.findByText(overrides && 'name' in overrides ? 'Azure health' : 'Watch CI')).closest('.automation-card') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));
    await waitFor(() => expect(api.azureSignIn).toHaveBeenCalledWith(target));
    await waitFor(() => expect(api.resumeAutomation).toHaveBeenCalledWith('a1'));
    resetMicrosoftSignedIn();
  });

  it('explains Microsoft sign-in failures without resuming', async () => {
    setMicrosoftSignedIn(false);
    const api = client([automation({ status: 'needs-auth' })], {
      azureSignIn: vi.fn()
        .mockResolvedValueOnce({ authenticated: false, account: null, message: null })
        .mockRejectedValueOnce(new Error('Broker crashed'))
        .mockRejectedValueOnce('nope'),
    });
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest('.automation-card') as HTMLElement;
    const signIn = () => fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));
    signIn();
    expect(await within(card).findByText('Sign-in did not complete. Please try again.')).toBeInTheDocument();
    signIn();
    expect(await within(card).findByText('Broker crashed')).toBeInTheDocument();
    signIn();
    expect(await within(card).findByText('Sign-in failed.')).toBeInTheDocument();
    expect(api.resumeAutomation).not.toHaveBeenCalled();
    resetMicrosoftSignedIn();
  });

  it('closes GitHub sign-in or resumes after it completes', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const api = client([automation({ status: 'needs-auth' })], {
      githubSignInStart: vi.fn().mockResolvedValue({ userCode: 'A-1', verificationUri: 'https://github.com/login/device', deviceCode: 'd', interval: 0.01, expiresIn: 900 }),
    });
    renderView(api);
    const card = (await screen.findByText('Watch CI')).closest('.automation-card') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Sign in to GitHub' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    vi.mocked(api.githubSignInPoll).mockResolvedValue({ status: 'success' });
    fireEvent.click(within(card).getByRole('button', { name: /^Sign in$/i }));
    await waitFor(() => expect(api.resumeAutomation).toHaveBeenCalledWith('a1'), { timeout: 3000 });
    vi.restoreAllMocks();
  });

  it('shows check failures without a scheduled retry and charts occurrences in execution insights', async () => {
    const monitor = automation({ progress: 'Check failed: offline', nextRunAt: null });
    const api = client([monitor], {
      getAutomation: vi.fn().mockResolvedValue({ automation: monitor, subagents: [], runs: [
        run({ id: 'done', endedAt: '2024-01-01T00:00:05.000Z' }),
        run({ id: 'open', phase: 'running' as AutomationRun['phase'], endedAt: null }),
      ] }),
      listMetaOperations: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    } as Partial<ApiClient>);
    renderView(api);
    expect(await screen.findByText(/The monitor is still watching/)).not.toHaveTextContent('Another check is scheduled');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    const details = (await screen.findByText('Execution insights')).closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(await screen.findByRole('region', { name: 'Automation occurrences' })).toBeInTheDocument();
  });

  it('opens execution insights before any run history has loaded', async () => {
    const api = client([automation()], {
      getAutomation: vi.fn(() => new Promise(() => undefined)),
      listMetaOperations: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    } as Partial<ApiClient>);
    renderView(api);
    await screen.findByText('Watch CI');
    fireEvent.click(screen.getByRole('button', { name: /logs/i }));
    const details = screen.getByText('Execution insights').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(await screen.findByRole('region', { name: 'Automation occurrences' })).toBeInTheDocument();
    expect(screen.getByText('Loading logs…')).toBeInTheDocument();
  });

  it('ticks the countdown, shows Checking… once due, and silently refreshes while overdue', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const api = client([automation({ nextRunAt: '2026-01-01T00:00:06.000Z' })]);
      renderView(api);
      await screen.findByText('Watch CI');
      expect(screen.getByText(/Next check in 6s/)).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1_000); });
      expect(screen.getByText(/Next check in 5s/)).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(4_000); });
      expect(screen.getByText(/Next check in 1s/)).toBeInTheDocument();
      expect(api.listAutomations).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(document.querySelector('.automation-checking')).toHaveTextContent('Checking…');
      expect(api.listAutomations).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: /^Refresh$/ })).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1_000); });
      expect(api.listAutomations).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('labels and disables Run now while a check is in flight', async () => {
    const api = client([automation({ progress: 'Checking now', nextRunAt: '2020-01-01T00:00:00.000Z' })]);
    renderView(api);
    await screen.findByText('Watch CI');
    const runNow = screen.getByRole('button', { name: /Checking…/ });
    expect(runNow).toBeDisabled();
    expect(runNow).toHaveAttribute('title', 'A check is already in progress; its result will appear here.');
    expect(screen.getByRole('button', { name: /pause/i })).toBeEnabled();
  });

  it('previews the latest output on the card and shows full output in the logs', async () => {
    const api = client([automation({ lastCheckedAt: '2024-01-01T00:00:01.000Z' })], {
      getAutomation: vi.fn().mockResolvedValue({
        automation: automation(),
        runs: [
          run({ triggered: false, detail: 'Condition not met · exit 0', output: 'one\ntwo\n\nthree\nfour\n' }),
          run({ id: 'r0', triggered: false, detail: 'Condition not met · exit 1', output: null }),
          run({ id: 'r-1', phase: 'checking', status: 'skipped', endedAt: null, output: null }),
        ],
        subagents: [],
      }),
    });
    const { container } = renderView(api);
    expect(await screen.findByText('Last output')).toBeInTheDocument();
    expect(container.querySelector('.automation-output-text')?.textContent).toBe('two\nthree\nfour');

    fireEvent.click(screen.getByRole('button', { name: 'View output' }));
    expect(screen.queryByText('Last output')).toBeNull();
    expect(screen.getByRole('button', { name: /logs/i })).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Condition not met · exit 0')).toBeInTheDocument();
    const outputs = container.querySelectorAll('.automation-run-output-details');
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toHaveAttribute('open');
    expect(outputs[0].querySelector('pre')?.textContent).toBe('one\ntwo\n\nthree\nfour\n');
    expect(screen.getAllByText('No output captured')).toHaveLength(1);
    expect(screen.getAllByText(/· 1\.0s/).length).toBe(2);
  });

  it('creates a monitor from a template via the header and the empty state', async () => {
    const created = automation({ id: 'new', name: 'Build passes' });
    const api = client([], { createAutomation: vi.fn().mockResolvedValue(created) });
    renderView(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Create from a template' }));
    let dialog = await screen.findByRole('dialog', { name: 'New monitor' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /New monitor/ }));
    dialog = await screen.findByRole('dialog', { name: 'New monitor' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Command succeeds/ }));
    fireEvent.change(within(dialog).getByLabelText('Command'), { target: { value: 'npm test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create monitor' }));
    await waitFor(() => expect(api.createAutomation).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(api.listAutomations).toHaveBeenCalledTimes(2));
  });
});
