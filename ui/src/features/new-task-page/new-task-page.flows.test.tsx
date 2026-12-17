import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, createApiClient } from '../../lib/api.js';
import type {
  Feature,
  NewTaskAgent,
  NewTaskClarifyResult,
  NewTaskImplementEvent,
  NewTaskRefineResult,
  NewTaskRun,
} from '../../lib/types.js';
import { NewTaskPage } from './new-task-page.js';

vi.mock('../../hooks/use-agent-usage.js', () => ({
  useAgentUsage: () => ({ snapshots: [], loading: false, error: false, operations: [] }),
}));
vi.mock('../../components/feature-agent-usage.js', () => ({
  AgentUsageValue: () => <span>usage</span>,
}));
vi.mock('../meta-operations/operation-insights.js', () => ({
  OperationInsights: ({ scope }: { scope: { featureId: string; runId: string } }) => (
    <p>history for {scope.featureId}/{scope.runId}</p>
  ),
}));
vi.mock('./plan-studio.js', () => ({
  PlanStudio: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="plan-studio" data-disabled={String(!!disabled)} />
  ),
}));

const feature = { id: 'f1', name: 'Feature one' } as Feature;

function mkAgent(over: Partial<NewTaskAgent> = {}): NewTaskAgent {
  return {
    id: 'a1', parentId: null, role: 'developer', title: 'Dev agent', files: [],
    status: 'done', startedAt: null, durationMs: null, inputTokens: null, outputTokens: null, credits: null,
    ...over,
  };
}
function run(over: Partial<NewTaskRun> = {}): NewTaskRun {
  return {
    id: 'r', featureId: 'f1', problem: '', context: '', plan: null, status: 'draft', branch: null,
    prNumber: null, prUrl: null, reviewFeatureId: null, error: null, agents: [], planLog: [],
    title: null, summary: null, createdAt: '', updatedAt: '', ...over,
  };
}
const planned = (over: Partial<NewTaskRun> = {}) =>
  run({ status: 'planned', problem: 'Do X', plan: '## Goal\nShip the thing', ...over });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

type OnEvent = (event: NewTaskImplementEvent) => void;

/** A controllable streamed call: capture the event sink and settle it on demand. */
function streamControl() {
  const ctl = {
    onEvent: null as OnEvent | null,
    options: undefined as unknown,
    done: deferred<void>(),
    calls: 0,
  };
  const impl = (_f: string, _a: string, onEvent: OnEvent, signal?: AbortSignal, options?: unknown) => {
    ctl.calls += 1;
    ctl.onEvent = onEvent;
    ctl.options = options;
    ctl.done = deferred<void>();
    signal?.addEventListener('abort', () => ctl.done.reject(new DOMException('aborted', 'AbortError')));
    return ctl.done.promise;
  };
  const ready = () => waitFor(() => expect(ctl.onEvent).not.toBeNull());
  const emit = async (...events: NewTaskImplementEvent[]) => {
    await ready();
    await act(async () => { for (const event of events) ctl.onEvent!(event); });
  };
  const finish = async () => { await ready(); await act(async () => ctl.done.resolve()); };
  const fail = async (error: unknown) => { await ready(); await act(async () => ctl.done.reject(error)); };
  return { ctl, impl, emit, finish, fail };
}

function setup(initial: NewTaskRun | null = null, props: Partial<Parameters<typeof NewTaskPage>[0]> = {}) {
  const api = createApiClient();
  const plan = streamControl();
  const impl = streamControl();
  const stream = streamControl();
  const spies = {
    get: vi.spyOn(api, 'getNewTask').mockResolvedValue({ run: initial }),
    save: vi.spyOn(api, 'saveNewTaskInputs').mockResolvedValue(run()),
    plan: vi.spyOn(api, 'planNewTask').mockImplementation(plan.impl),
    implement: vi.spyOn(api, 'implementNewTask').mockImplementation(impl.impl),
    stream: vi.spyOn(api, 'streamNewTask').mockImplementation(stream.impl),
    cancel: vi.spyOn(api, 'cancelNewTask').mockResolvedValue({ cancelled: true, run: null }),
    diff: vi.spyOn(api, 'getNewTaskFileDiff').mockResolvedValue({ path: 'src/x.ts', diff: '', content: '' }),
    clarify: vi.spyOn(api, 'clarifyNewTask'),
    refine: vi.spyOn(api, 'refineNewTask'),
    apply: vi.spyOn(api, 'applyRefinedNewTaskPlan'),
  };
  const view = render(
    <ApiProvider value={api}><NewTaskPage feature={feature} attachmentId="att" {...props} /></ApiProvider>,
  );
  return { api, spies, view, plan, impl, stream };
}

const problemBox = () => screen.findByRole('textbox', { name: /Problem statement/ });
const stepButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^\\d?\\s*${name}`) });
const openInsights = (title: string) => {
  const details = screen.getByText(title).closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
};

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('New Task loading', () => {
  it('shows load failures from the backend', async () => {
    const api = createApiClient();
    vi.spyOn(api, 'getNewTask').mockRejectedValueOnce(new Error('load failed'));
    const view = render(<ApiProvider value={api}><NewTaskPage feature={feature} attachmentId="att" /></ApiProvider>);
    expect(await screen.findByRole('alert')).toHaveTextContent('load failed');
    view.unmount();
    vi.spyOn(api, 'getNewTask').mockRejectedValueOnce('plain load failure');
    render(<ApiProvider value={api}><NewTaskPage feature={feature} attachmentId="att" /></ApiProvider>);
    expect(await screen.findByRole('alert')).toHaveTextContent('plain load failure');
  });

  it('ignores a load that settles after leaving the page', async () => {
    const api = createApiClient();
    const ok = deferred<{ run: NewTaskRun | null }>();
    const bad = deferred<{ run: NewTaskRun | null }>();
    vi.spyOn(api, 'getNewTask').mockReturnValueOnce(ok.promise).mockReturnValueOnce(bad.promise);
    render(<ApiProvider value={api}><NewTaskPage feature={feature} attachmentId="att" /></ApiProvider>).unmount();
    render(<ApiProvider value={api}><NewTaskPage feature={feature} attachmentId="att" /></ApiProvider>).unmount();
    await act(async () => { ok.resolve({ run: planned() }); bad.reject(new Error('late')); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lazily shows the run history insights', async () => {
    setup();
    await problemBox();
    openInsights('Run history insights');
    expect(screen.getByText('history for f1/att')).toBeInTheDocument();
  });
});

describe('New Task planning', () => {
  it('streams the analysis and planner metrics, then opens Review when the plan lands', async () => {
    const h = setup();
    fireEvent.change(await problemBox(), { target: { value: 'Fix it' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Base branch/ }), { target: { value: ' main ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Plan change' }));
    await waitFor(() => expect(h.spies.plan).toHaveBeenCalled());
    expect(h.plan.ctl.options).toEqual({ baseBranch: 'main', suggestion: undefined });
    expect(screen.getByRole('status')).toHaveTextContent('analysing the problem');
    expect(screen.getByText('Spinning up the analysis…')).toBeInTheDocument();
    await h.plan.emit({ type: 'activity', phase: 'planning', line: 'First look' });
    expect(screen.getByTitle('First look').closest('.plan-timeline-parallel')).not.toHaveClass('is-dual');

    await h.plan.emit(
      { type: 'agent', agent: mkAgent({ id: 'p1', role: 'planner', title: 'Planner one', status: 'running', startedAt: Date.now() - 500 }) },
      { type: 'activity', phase: 'planning', line: '📝 Prompt sent to the agent:\nsecret', agentId: 'p1' },
      { type: 'activity', phase: 'planning', line: '   ' },
      { type: 'activity', phase: 'planning', line: 'Reading repo\nwith details', agentId: 'p1' },
      { type: 'activity', phase: 'planning', line: 'Drafting plan' },
      { type: 'activity', phase: 'planning', line: 'Checking tests' },
    );
    expect(screen.getByTitle('Reading repo')).toBeInTheDocument();
    expect(screen.getByTitle('Drafting plan')).toBeInTheDocument();
    expect(screen.getByTitle('Checking tests')).toBeInTheDocument();
    expect(screen.queryByText(/secret/)).toBeNull();
    expect(screen.getByText('live')).toBeInTheDocument();
    expect(screen.getByText('The plan opens here automatically when it\'s ready.')).toBeInTheDocument();
    expect(screen.getByText(/0 tokens · n\/a/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Planner one/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Planner one activity' });
    expect(dialog).toHaveTextContent('Planning: Reading repo');
    expect(dialog).toHaveTextContent('Tokens: 0 in / 0 out');
    expect(dialog).toHaveTextContent('AIC: n/a');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await h.plan.emit({ type: 'done', run: planned({ agents: [mkAgent({ id: 'p1', role: 'planner', durationMs: 1500, credits: 0.5 })] }) });
    await h.plan.finish();
    expect(await screen.findByText('Ship the thing')).toBeInTheDocument();
    expect(screen.getByText('Proposed plan')).toBeInTheDocument();
    expect(screen.getByText('main', { selector: 'code' })).toBeInTheDocument();

    fireEvent.click(stepButton('Plan'));
    expect(screen.getByText('Analysis complete — plan ready.')).toBeInTheDocument();
    expect(screen.getByText('1.5s')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Read the plan' }));
    expect(screen.getByText('Ship the thing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(screen.getByRole('button', { name: 'Re-plan from scratch' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View planning logs' }));
    expect(screen.getByText('Analysis')).toBeInTheDocument();
  });

  it('surfaces failed plans, stream errors and transport errors but not aborts', async () => {
    const h = setup();
    fireEvent.change(await problemBox(), { target: { value: 'Fix it' } });
    const planAgain = async () => {
      fireEvent.click(stepButton('Describe'));
      fireEvent.click(screen.getByRole('button', { name: 'Plan change' }));
      await waitFor(() => expect(h.plan.ctl.calls).toBeGreaterThan(0));
    };

    await planAgain();
    await h.plan.emit({ type: 'done', run: run({ status: 'failed', problem: 'Fix it', error: 'plan broke' }) });
    expect(screen.getByRole('alert')).toHaveTextContent('plan broke');
    await h.plan.emit({ type: 'done', run: run({ status: 'failed', problem: 'Fix it' }) });
    await h.plan.emit({ type: 'failed', error: 'stream failed' });
    expect(screen.getByRole('alert')).toHaveTextContent('stream failed');
    await h.plan.fail(new Error('network down'));
    expect(screen.getByRole('alert')).toHaveTextContent('network down');

    h.plan.ctl.calls = 0;
    await planAgain();
    await h.plan.fail('plain failure');
    expect(screen.getByRole('alert')).toHaveTextContent('plain failure');

    h.plan.ctl.calls = 0;
    await planAgain();
    expect(screen.queryByRole('alert')).toBeNull();
    await h.plan.fail(new DOMException('aborted', 'AbortError'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('returns to the brief when the backend reports the plan was cancelled', async () => {
    const h = setup();
    fireEvent.change(await problemBox(), { target: { value: 'Fix it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Plan change' }));
    await h.plan.emit({ type: 'activity', phase: 'planning', line: 'Reading' }, { type: 'cancelled' });
    expect(await problemBox()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View planning logs' })).toBeNull();
  });

  it('re-plans from Review with a suggestion while keeping the previous plan readable', async () => {
    const h = setup(planned({ branch: 'nt/branch' }));
    expect(await screen.findByText('nt/branch')).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /Re-plan with a suggestion/ });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.queryByPlaceholderText(/What should the agent change/)).toBeNull();
    fireEvent.click(toggle);
    const replan = screen.getByRole('button', { name: 'Re-plan with this feedback' });
    expect(replan).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/What should the agent change/), { target: { value: ' Use X ' } });
    fireEvent.click(replan);
    await waitFor(() => expect(h.spies.plan).toHaveBeenCalled());
    expect(h.plan.ctl.options).toEqual({ baseBranch: undefined, suggestion: 'Use X' });
    expect(screen.getByText(/Generating a new plan/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Read the previous plan/ }));
    expect(screen.getByText('Previous plan')).toBeInTheDocument();
    expect(screen.getByText(/A new plan is being generated/)).toBeInTheDocument();

    await h.plan.emit({ type: 'done', run: planned({ plan: '## Goal\nBetter plan' }) });
    await h.plan.finish();
    expect(await screen.findByText('Better plan')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/What should the agent change/)).toBeNull();
  });

  it('disables the planning console while a plan is running', async () => {
    setup(run({ status: 'planning', problem: 'P' }), { planStudio: true });
    fireEvent.click(await screen.findByRole('button', { name: /Describe/ }));
    expect(await screen.findByTestId('plan-studio')).toHaveAttribute('data-disabled', 'true');
  });

  it('plans with the keyboard from the context box but not once a PR is open', async () => {
    const h = setup();
    fireEvent.change(await problemBox(), { target: { value: 'Fix it' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: /Context/ }), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(h.spies.plan).toHaveBeenCalledTimes(1));
    cleanup();

    const locked = setup(run({ status: 'pr-created', problem: 'Done', plan: 'p', prNumber: 1, branch: 'b' }));
    fireEvent.click(await screen.findByRole('button', { name: /Describe/ }));
    fireEvent.keyDown(await problemBox(), { key: 'Enter', ctrlKey: true });
    expect(locked.spies.save).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Clarify/ })).toBeNull();
  });
});

describe('New Task clarify', () => {
  it('applies the clearer problem and folds missing details into Context once', async () => {
    const h = setup();
    const pending = deferred<NewTaskClarifyResult>();
    h.spies.clarify.mockReturnValueOnce(pending.promise);
    const clarify = await screen.findByTitle(/sharpen your problem statement/);
    expect(clarify).toBeDisabled();
    fireEvent.change(await problemBox(), { target: { value: 'fix login' } });
    const contextBox = screen.getByRole('textbox', { name: /Context/ });
    fireEvent.change(contextBox, { target: { value: 'Env: prod\n' } });
    fireEvent.click(clarify);
    expect(screen.getByTitle(/sharpen your problem statement/)).toBeDisabled();
    expect(screen.getByTitle(/sharpen your problem statement/)).toHaveTextContent('Clarifying…');
    expect(h.spies.clarify).toHaveBeenCalledWith('f1', 'att', 'fix login', 'Env: prod\n');
    await act(async () => pending.resolve({ improvedProblem: 'Fix the login redirect', missingInfo: ['Repro steps', 'Env'] }));

    fireEvent.click(screen.getByRole('button', { name: /Use this/ }));
    expect(await problemBox()).toHaveValue('Fix the login redirect');
    expect(screen.queryByText('Clearer problem statement')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Env' }));
    expect(contextBox).toHaveValue('Env: prod\n');
    expect(screen.getByRole('button', { name: 'Env' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Env' })).toHaveAttribute('title', 'Added to Context');
    fireEvent.click(screen.getByRole('button', { name: 'Repro steps' }));
    expect(contextBox).toHaveValue('Env: prod\nRepro steps: ');

    fireEvent.click(screen.getByTitle('Dismiss'));
    expect(screen.queryByText('Planner suggestions')).toBeNull();
  });

  it('starts an empty Context with the first missing detail and reports a clear brief', async () => {
    const h = setup();
    h.spies.clarify
      .mockResolvedValueOnce({ improvedProblem: '', missingInfo: ['Owner'] })
      .mockResolvedValueOnce({ improvedProblem: '', missingInfo: [] });
    fireEvent.change(await problemBox(), { target: { value: 'fix login' } });
    fireEvent.click(screen.getByTitle(/sharpen your problem statement/));
    fireEvent.click(await screen.findByRole('button', { name: 'Owner' }));
    expect(screen.getByRole('textbox', { name: /Context/ })).toHaveValue('Owner: ');
    fireEvent.click(screen.getByTitle(/sharpen your problem statement/));
    expect(await screen.findByText(/This looks clear already/)).toBeInTheDocument();
  });

  it('shows the API message or a generic fallback when clarifying fails', async () => {
    const h = setup();
    h.spies.clarify
      .mockRejectedValueOnce(new ApiError(503, 'planner busy'))
      .mockRejectedValueOnce(new Error('socket'));
    fireEvent.change(await problemBox(), { target: { value: 'fix login' } });
    fireEvent.click(screen.getByTitle(/sharpen your problem statement/));
    expect(await screen.findByText('planner busy')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle(/sharpen your problem statement/));
    expect(await screen.findByText('The planner could not clarify this right now.')).toBeInTheDocument();
  });
});

describe('New Task review', () => {
  it('shows the live refine status and applies a revised plan', async () => {
    const h = setup(planned());
    const reply = deferred<NewTaskRefineResult>();
    h.spies.refine.mockReturnValueOnce(reply.promise);
    h.spies.apply.mockResolvedValueOnce({ run: planned({ plan: '## Goal\nRevised plan body' }) });
    fireEvent.click(await screen.findByRole('button', { name: /Refine with the planner/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /Ask the planner/ }), { target: { value: 'Skip the migration' } });
    fireEvent.submit(screen.getByRole('textbox', { name: /Ask the planner/ }).closest('form')!);
    expect(await screen.findByText(/reviewing your feedback/)).toBeInTheDocument();
    expect(h.spies.refine).toHaveBeenCalledWith('f1', 'att', [], 'Skip the migration');
    await act(async () => reply.resolve({ reply: 'Sure', run: planned(), proposal: 'Revised plan body' }));
    expect(screen.queryByText(/reviewing your feedback/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apply to plan' }));
    expect(await screen.findByText('Revised plan body')).toBeInTheDocument();
    expect(h.spies.apply).toHaveBeenCalledWith('f1', 'att', 'Revised plan body');
  });

  it('downloads the plan in each format, named after the title, branch or feature', async () => {
    const names: string[] = [];
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:plan'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const download = async (format: RegExp) => {
      fireEvent.click(await screen.findByRole('menuitem', { name: format }));
    };
    setup(planned({ title: 'My Title' }));
    await download(/Markdown/);
    await download(/Web page/);
    await download(/Word/);
    cleanup();
    setup(planned({ branch: 'nt/branch' }));
    await download(/Markdown/);
    cleanup();
    setup(planned());
    await download(/Markdown/);
    expect(names).toEqual(['my-title.md', 'my-title.html', 'my-title.doc', 'nt-branch.md', 'feature-one-new-task.md']);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:plan');
  });

  it('explains that an implemented plan has an open PR and links to the summary', async () => {
    setup(run({ status: 'pr-created', plan: 'Implemented body', branch: 'b', prNumber: 4 }));
    fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
    expect(screen.getByText(/This plan has been implemented/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /View summary/ }));
    expect(screen.getByText('Pull request opened')).toBeInTheDocument();
  });

  it('shows placeholders when a PR exists without a plan or agents', async () => {
    setup(run({ status: 'pr-created', branch: 'b', prNumber: 7 }));
    expect(await screen.findByText('#7')).toBeInTheDocument();
    expect(screen.queryByText('Implemented plan')).toBeNull();
    expect(screen.getAllByText('—')).toHaveLength(4);
    fireEvent.click(stepButton('Review'));
    expect(screen.getByText('No plan yet — run planning first.')).toBeInTheDocument();
    fireEvent.click(stepButton('Plan'));
    expect(screen.getByText('Waiting for the agent…')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await problemBox()).toHaveAttribute('readonly');
  });
});

describe('New Task implementation', () => {
  it('streams the agent team, logs and diffs, then opens the summary', async () => {
    const h = setup(planned());
    fireEvent.click(await screen.findByRole('button', { name: /Accept & implement/ }));
    await waitFor(() => expect(h.spies.implement).toHaveBeenCalled());
    expect(screen.getByRole('status')).toHaveTextContent('Implementing the change…');
    expect(screen.getByText('Waiting for the agents…')).toBeInTheDocument();

    const now = Date.now();
    await h.impl.emit({ type: 'agent', agent: mkAgent({ id: 'm1', role: 'manager', title: 'Lead', status: 'running', startedAt: now - 2000 }) });
    expect(screen.getByRole('status', { name: 'Assembling sub-agents' })).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 1050)));

    await h.impl.emit(
      { type: 'agent', agent: mkAgent({ id: 'd1', parentId: 'm1', title: '', status: 'running', startedAt: null, durationMs: 400, files: ['src/x.ts'], inputTokens: 1000, outputTokens: 2, credits: 1.25 }) },
      { type: 'agent', agent: mkAgent({ id: 't1', parentId: 'm1', role: 'tester', title: 'Tests', status: 'pending', files: ['src/t.ts'] }) },
      { type: 'agent', agent: mkAgent({ id: 'x1', parentId: 'm1', role: 'tester', title: 'Broken', status: 'failed', startedAt: now - 80_000, durationMs: 75_000, credits: 0.5 }) },
      { type: 'activity', phase: 'implementing', line: 'editing x', agentId: 'd1' },
      { type: 'activity', phase: 'implementing', line: 'writing tests', agentId: 't1' },
      { type: 'activity', phase: 'implementing', line: 'orphan line', agentId: 'ghost' },
    );
    expect(screen.queryByRole('status', { name: 'Assembling sub-agents' })).toBeNull();
    expect(screen.getByText('400ms')).toBeInTheDocument();
    expect(screen.getByText('1m 15s')).toBeInTheDocument();
    expect(screen.getByText(/1,002 tokens · 1\.75 AIC/)).toBeInTheDocument();
    expect(screen.getByTitle('src/t.ts — queued — not started')).toBeInTheDocument();
    expect(screen.getByText('Developer', { selector: '.new-task-log-tag' })).toBeInTheDocument();
    expect(screen.getByText('Tester · Tests', { selector: '.new-task-log-tag' })).toBeInTheDocument();
    expect(screen.getByText('Implementing: orphan line')).toBeInTheDocument();

    await h.impl.emit({ type: 'activity', phase: 'creating-pr', line: 'pushing' });
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Opening pull request the change…');
    await h.impl.emit({ type: 'activity', phase: 'polishing' as 'done', line: 'odd phase', agentId: 'ghost' });
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Implementing the change…');
    expect(screen.getByText('polishing: odd phase')).toBeInTheDocument();

    const expand = screen.getByRole('button', { name: 'View full screen' });
    fireEvent.click(expand);
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'View full screen' })).toBeInTheDocument();

    openInsights('Team execution insights');
    fireEvent.click(screen.getByRole('button', { name: 'Broken · tester, State: failed' }));
    const agentDialog = await screen.findByRole('dialog', { name: 'Broken activity' });
    expect(agentDialog).toHaveTextContent('Tokens: 0 in / 0 out');
    fireEvent.keyDown(agentDialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /src\/x\.ts/ }));
    const diffDialog = await screen.findByRole('dialog', { name: 'src/x.ts diff' });
    expect(within(diffDialog).getByText('Developer ·')).toBeInTheDocument();
    expect(await within(diffDialog).findByText('No differences to show for this file.')).toBeInTheDocument();
    fireEvent.click(within(diffDialog).getByRole('button', { name: 'Show full file' }));
    expect(within(diffDialog).getByText('This file has no content on the branch.')).toBeInTheDocument();
    fireEvent.keyDown(diffDialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await h.impl.emit({
      type: 'done',
      run: run({ status: 'pr-created', plan: 'Plan body', branch: 'nt/b', prNumber: 9, prUrl: 'https://pr/9' }),
      files: [
        { path: 'src/x.ts', changeType: 'modified' },
        { path: 'src/new.ts', changeType: 'added' },
        { path: 'src/old.ts', changeType: 'deleted' },
        { path: 'src/moved.ts', changeType: 'renamed' },
      ],
    });
    await h.impl.finish();
    expect(await screen.findByRole('link', { name: 'https://pr/9' })).toBeInTheDocument();
    expect(screen.getByText(/4 files changed/)).toBeInTheDocument();
    expect(screen.getByText('Implemented plan')).toBeInTheDocument();
    h.spies.diff.mockResolvedValueOnce({ path: 'src/new.ts', diff: '@@ -1,3 +1,3 @@\n-old\n\n+hello', content: '\nhello' });
    fireEvent.click(screen.getByRole('button', { name: /src\/new\.ts/ }));
    const fileDialog = await screen.findByRole('dialog', { name: 'src/new.ts diff' });
    expect(await within(fileDialog).findByText('+hello')).toBeInTheDocument();
    fireEvent.click(within(fileDialog).getByRole('button', { name: 'Show full file' }));
    expect(fileDialog.querySelector('.new-task-diff-full')).toHaveTextContent(/-old.*\+hello/);
    fireEvent.keyDown(fileDialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /Back to logs/ }));
    fireEvent.click(screen.getByRole('button', { name: /View summary/ }));
    expect(screen.getByText('Pull request opened')).toBeInTheDocument();
  });

  it('shows one changed file and the persisted team totals', async () => {
    const h = setup(planned());
    fireEvent.click(await screen.findByRole('button', { name: /Accept & implement/ }));
    await h.impl.emit({ type: 'done', run: run({ status: 'pr-created', plan: 'p', branch: 'b', prNumber: 2 }), files: [{ path: 'a.ts', changeType: 'modified' }] });
    expect(await screen.findByText(/1 file changed/)).toBeInTheDocument();
    cleanup();

    setup(run({
      status: 'pr-created', plan: 'p', branch: 'b', prNumber: 3,
      agents: [
        mkAgent({ id: 'p', role: 'planner', title: 'Plan', durationMs: 500 }),
        mkAgent({ id: 'p2', role: 'planner', title: 'Plan 2' }),
        mkAgent({ id: 'd', title: 'Dev', durationMs: 61_000, files: ['a.ts', 'b.ts'] }),
        mkAgent({ id: 'e', title: 'Dev 2', files: ['a.ts'] }),
      ],
    }));
    expect(await screen.findByText('Pull request opened')).toBeInTheDocument();
    const stats = screen.getByText('Files changed').closest('.new-task-stats')!;
    expect(stats).toHaveTextContent('2Files changed');
    expect(stats).toHaveTextContent('4Agents');
    expect(stats).toHaveTextContent('500msPlanning time');
    expect(stats).toHaveTextContent('1m 01sImplementation time');
  });

  it('reports implementation stream and transport failures, ignoring aborts', async () => {
    const h = setup(planned());
    fireEvent.click(await screen.findByRole('button', { name: /Accept & implement/ }));
    await h.impl.emit({ type: 'failed', error: 'build broke' });
    expect(screen.getByRole('alert')).toHaveTextContent('build broke');
    await h.impl.fail(new Error('socket closed'));
    expect(screen.getByRole('alert')).toHaveTextContent('socket closed');
    expect(screen.getByText(/The summary opens here/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Back to plan/ }));
    fireEvent.click(screen.getByRole('button', { name: /Accept & implement/ }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await h.impl.fail('plain');
    expect(screen.getByRole('alert')).toHaveTextContent('plain');

    fireEvent.click(screen.getByRole('button', { name: /Back to plan/ }));
    fireEvent.click(screen.getByRole('button', { name: /Accept & implement/ }));
    await h.impl.fail(new DOMException('aborted', 'AbortError'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resets when cancelled and offers resume after a failed attempt', async () => {
    const h = setup(planned());
    fireEvent.click(await screen.findByRole('button', { name: /Accept & implement/ }));
    await h.impl.emit({ type: 'cancelled' });
    expect(await problemBox()).toBeInTheDocument();

    fireEvent.click(stepButton('Review'));
    fireEvent.click(screen.getByRole('button', { name: /Accept & implement/ }));
    await h.impl.emit({ type: 'done', run: planned({ status: 'failed', branch: 'nt/b', error: 'PR step failed' }) });
    await h.impl.finish();
    expect(await screen.findByText('The previous attempt did not finish')).toBeInTheDocument();
    expect(screen.getByText('Last error: PR step failed')).toBeInTheDocument();
    expect(screen.getByText(/stopped before opening a pull request/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Cancel & reset/ }));
    expect(await problemBox()).toBeInTheDocument();
    expect(h.spies.cancel).toHaveBeenCalledWith('f1', 'att');
  });
});

describe('New Task reconnect', () => {
  const implementing = () => run({ status: 'implementing', problem: 'P', plan: 'Plan body', branch: 'nt/b' });

  it('resumes the live implementation stream and lands on the summary', async () => {
    const h = setup(implementing());
    await waitFor(() => expect(h.spies.stream).toHaveBeenCalled());
    expect(screen.getByRole('status')).toHaveTextContent('Implementing the change…');
    await h.stream.emit(
      { type: 'agent', agent: mkAgent({ id: 'd1', title: 'Dev', status: 'running' }) },
      { type: 'activity', phase: 'implementing', line: 'resumed work', agentId: 'd1' },
      { type: 'activity', phase: 'other' as 'done', line: 'mystery' },
    );
    expect(screen.getByText('Implementing: resumed work')).toBeInTheDocument();
    expect(screen.getByText('other: mystery')).toBeInTheDocument();
    await h.stream.emit({ type: 'done', run: run({ status: 'pr-created', plan: 'p', branch: 'b', prNumber: 5 }) });
    await h.stream.finish();
    expect(await screen.findByText('Pull request opened')).toBeInTheDocument();
    expect(screen.getByText('Files changed').previousSibling).toHaveTextContent('0');
  });

  it('offers to resume an interrupted implementation', async () => {
    const h = setup(implementing());
    await waitFor(() => expect(h.spies.stream).toHaveBeenCalled());
    await h.stream.finish();
    expect(await screen.findByText('Implementation was interrupted')).toBeInTheDocument();
    expect(screen.getByText(/the app likely closed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Resume implementation/ }));
    await waitFor(() => expect(h.spies.implement).toHaveBeenCalled());
  });

  it('reports reconnect failures and cancellation', async () => {
    const h = setup(implementing());
    await h.stream.emit({ type: 'failed', error: 'stream died' });
    expect(screen.getByRole('alert')).toHaveTextContent('stream died');
    await h.stream.fail(new Error('reconnect lost'));
    expect(screen.getByRole('alert')).toHaveTextContent('reconnect lost');
    cleanup();

    const again = setup(implementing());
    await again.stream.fail('plain reconnect');
    expect(await screen.findByRole('alert')).toHaveTextContent('plain reconnect');
    cleanup();

    const cancelled = setup(implementing());
    await cancelled.stream.emit({ type: 'cancelled' });
    expect(await problemBox()).toBeInTheDocument();
    cleanup();

    const leaving = setup(implementing());
    await waitFor(() => expect(leaving.spies.stream).toHaveBeenCalled());
    leaving.view.unmount();
    await act(async () => { await Promise.resolve(); });
  });

  it('resumes a live planning stream into Review', async () => {
    const h = setup(run({ status: 'planning', problem: 'P' }));
    await h.stream.emit(
      { type: 'activity', phase: 'planning', line: 'reading' },
      { type: 'activity', phase: 'odd' as 'done', line: 'thinking' },
    );
    expect(screen.getByTitle('Planning: reading')).toBeInTheDocument();
    expect(screen.getByTitle('odd: thinking')).toBeInTheDocument();
    await h.stream.emit({ type: 'done', run: planned() });
    await h.stream.finish();
    expect(await screen.findByText('Ship the thing')).toBeInTheDocument();
  });
});

describe('New Task guards and fallbacks', () => {
  const finished = () => run({ status: 'pr-created', plan: 'p', branch: 'b', prNumber: 1, problem: 'Do X', agents: [mkAgent({ files: ['src/a.ts'] })] });

  it('warns when only the context backup is blocked', async () => {
    setup();
    await problemBox();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    fireEvent.change(screen.getByRole('textbox', { name: /Context/ }), { target: { value: 'ctx only' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Draft is not being backed up');
  });

  it('starts planning once for a double click in the same tick', async () => {
    const h = setup();
    fireEvent.change(await problemBox(), { target: { value: 'Fix it' } });
    const button = screen.getByRole('button', { name: 'Plan change' });
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(h.spies.plan).toHaveBeenCalledTimes(1));
    expect(h.spies.save).toHaveBeenCalledTimes(1);
  });

  it('adds a missing detail once for a double click in the same tick', async () => {
    const h = setup();
    h.spies.clarify.mockResolvedValueOnce({ improvedProblem: '', missingInfo: ['Env'] });
    fireEvent.change(await problemBox(), { target: { value: 'fix login' } });
    fireEvent.click(screen.getByTitle(/sharpen your problem statement/));
    const chip = await screen.findByRole('button', { name: 'Env' });
    act(() => { chip.click(); chip.click(); });
    expect(screen.getByRole('textbox', { name: /Context/ })).toHaveValue('Env: ');
    expect(chip).toBeDisabled();
  });

  it('cancels once for a double click and shows a non-Error cancel failure', async () => {
    const h = setup(run({ status: 'planning', problem: 'P' }));
    h.spies.cancel.mockRejectedValueOnce('cancel refused');
    const button = await screen.findByRole('button', { name: /Cancel & reset/ });
    act(() => { button.click(); button.click(); });
    expect(await screen.findByRole('alert')).toHaveTextContent('cancel refused');
    expect(h.spies.cancel).toHaveBeenCalledTimes(1);
  });

  it('starts one session per double click, labels it without a sequence and shows API errors', async () => {
    const openSession = vi.fn();
    const h = setup(finished(), { openSession });
    const session = vi.spyOn(h.api, 'createTerminalSession')
      .mockRejectedValueOnce(new ApiError(409, 'session conflict'))
      .mockResolvedValueOnce({ id: 's1', name: null, prompt: 'Do X', kind: 'dev' } as never);
    const button = await screen.findByRole('button', { name: 'New session' });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('session conflict');
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(openSession).toHaveBeenCalledTimes(1));
    expect(session).toHaveBeenCalledTimes(2);
    expect(openSession.mock.calls[0][1]).toEqual(expect.any(String));
  });

  it('shows a non-Error diff failure', async () => {
    const h = setup(finished());
    h.spies.diff.mockRejectedValueOnce('diff unavailable');
    fireEvent.click(await screen.findByRole('button', { name: /src\/a\.ts/ }));
    expect(await screen.findByText('diff unavailable')).toBeInTheDocument();
  });
});