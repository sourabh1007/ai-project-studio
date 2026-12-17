import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { createApiClient } from '../../lib/api.js';
import type {
  BugBashAgent,
  BugBashPrerequisite,
  BugBashRun,
  BugBashScenario,
  BugBashStreamEvent,
  Feature,
} from '../../lib/types.js';
import { BugBashPage } from './bug-bash-page.js';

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

const feature = { id: 'f1', name: 'Checkout' } as Feature;

const mkAgent = (over: Partial<BugBashAgent> = {}): BugBashAgent => ({
  id: 'an', parentId: null, role: 'analyst', title: 'Analyst', scenarioIds: [], status: 'done',
  startedAt: null, durationMs: null, inputTokens: null, outputTokens: null, credits: null, ...over,
});
const mkScenario = (over: Partial<BugBashScenario> = {}): BugBashScenario => ({
  id: 's1', title: 'Empty cart', input: '', steps: [], expectedOutput: '', confirmation: '', status: 'pending',
  observations: '', ran: false, actualOutput: '', blockedReason: null, testerId: null, diagnostics: '',
  reproScript: '', evidenceGaps: [], ...over,
});
const mkRun = (over: Partial<BugBashRun> = {}): BugBashRun => ({
  id: 'r', featureId: 'f1', featureInfo: '', setupInfo: '', otherInfo: '', prerequisites: [], scenarios: [],
  report: null, status: 'draft', error: null, agents: [], createdAt: '', updatedAt: '', ...over,
});
const mkPrereq = (over: Partial<BugBashPrerequisite> = {}): BugBashPrerequisite => ({
  id: 'p1', question: 'Which environment?', detail: '', options: [], answer: '', ...over,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

type OnEvent = (event: BugBashStreamEvent) => void;

/** A controllable streamed call: capture the event sink and settle it on demand. */
function streamControl() {
  const ctl = { onEvent: null as OnEvent | null, done: deferred<void>() };
  const impl = (_f: string, _a: string, onEvent: OnEvent, signal?: AbortSignal) => {
    ctl.onEvent = onEvent;
    ctl.done = deferred<void>();
    signal?.addEventListener('abort', () => ctl.done.reject(new DOMException('aborted', 'AbortError')));
    return ctl.done.promise;
  };
  const ready = () => waitFor(() => expect(ctl.onEvent).not.toBeNull());
  const emit = async (...events: BugBashStreamEvent[]) => {
    await ready();
    await act(async () => { for (const event of events) ctl.onEvent!(event); });
  };
  const finish = async () => { await ready(); await act(async () => ctl.done.resolve()); };
  const fail = async (error: unknown) => { await ready(); await act(async () => ctl.done.reject(error)); };
  return { ctl, impl, emit, finish, fail };
}

function setup(initial: BugBashRun | null = null) {
  const api = createApiClient();
  const generate = streamControl();
  const stream = streamControl();
  const spies = {
    get: vi.spyOn(api, 'getBugBash').mockResolvedValue({ run: initial }),
    save: vi.spyOn(api, 'saveBugBashInputs'),
    prereqs: vi.spyOn(api, 'generateBugBashPrerequisites'),
    answers: vi.spyOn(api, 'saveBugBashPrerequisiteAnswers'),
    generate: vi.spyOn(api, 'generateBugBash').mockImplementation(generate.impl),
    stream: vi.spyOn(api, 'streamBugBash').mockImplementation(stream.impl),
    cancel: vi.spyOn(api, 'cancelBugBash'),
  };
  const view = render(<ApiProvider value={api}><BugBashPage feature={feature} attachmentId="att" /></ApiProvider>);
  return { api, spies, view, generate, stream };
}

const featureBox = () => screen.findByRole('textbox', { name: 'Feature information' });
const stepButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^\\d?\\s*${name}`) });
const alert = () => screen.getByRole('alert');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Bug Bash loading', () => {
  it('shows a loading placeholder, then reports load failures', async () => {
    const api = createApiClient();
    vi.spyOn(api, 'getBugBash').mockRejectedValueOnce(new Error('load failed'));
    const view = render(<ApiProvider value={api}><BugBashPage feature={feature} attachmentId="att" /></ApiProvider>);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('load failed');
    view.unmount();
    vi.spyOn(api, 'getBugBash').mockRejectedValueOnce('plain failure');
    render(<ApiProvider value={api}><BugBashPage feature={feature} attachmentId="att" /></ApiProvider>);
    expect(await screen.findByRole('alert')).toHaveTextContent('plain failure');
  });

  it('ignores a load that settles after leaving the page', async () => {
    const api = createApiClient();
    const ok = deferred<{ run: BugBashRun | null }>();
    const bad = deferred<{ run: BugBashRun | null }>();
    vi.spyOn(api, 'getBugBash').mockReturnValueOnce(ok.promise).mockReturnValueOnce(bad.promise);
    render(<ApiProvider value={api}><BugBashPage feature={feature} attachmentId="att" /></ApiProvider>).unmount();
    render(<ApiProvider value={api}><BugBashPage feature={feature} attachmentId="att" /></ApiProvider>).unmount();
    await act(async () => { ok.resolve({ run: mkRun({ featureInfo: 'late' }) }); bad.reject(new Error('late')); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hydrates the saved inputs and stays on Describe for a draft', async () => {
    setup(mkRun({ featureInfo: 'Checkout', setupInfo: 'Use staging', otherInfo: 'Skip PayPal' }));
    expect(await featureBox()).toHaveValue('Checkout');
    expect(screen.getByRole('textbox', { name: 'Setup information (optional)' })).toHaveValue('Use staging');
    expect(screen.getByRole('textbox', { name: 'Other information (optional)' })).toHaveValue('Skip PayPal');
    expect(stepButton('Describe')).toHaveAttribute('aria-current', 'step');
    expect(stepButton('Prepare')).toBeEnabled();
    expect(stepButton('Generate')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'View analysis logs' })).toBeNull();
  });

  it('stays on Describe when a failed run never produced scenarios', async () => {
    setup(mkRun({ status: 'failed', error: 'analyst crashed' }));
    await featureBox();
    expect(stepButton('Describe')).toHaveAttribute('aria-current', 'step');
  });
});

describe('Bug Bash describe and prepare', () => {
  it('saves the inputs, then identifies the prerequisites while showing a skeleton', async () => {
    const h = setup();
    const continueBtn = await screen.findByRole('button', { name: 'Continue' });
    expect(continueBtn).toBeDisabled();
    fireEvent.change(await featureBox(), { target: { value: '   ' } });
    expect(continueBtn).toBeDisabled();
    fireEvent.change(await featureBox(), { target: { value: 'Cart totals' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Setup information (optional)' }), { target: { value: 'npm start' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Other information (optional)' }), { target: { value: 'EUR only' } });
    h.spies.save.mockResolvedValueOnce(mkRun({ featureInfo: 'Cart totals', setupInfo: 'npm start', otherInfo: 'EUR only' }));
    const prereqs = deferred<BugBashRun>();
    h.spies.prereqs.mockReturnValueOnce(prereqs.promise);
    fireEvent.click(continueBtn);
    expect(await screen.findByText('Analysing the feature to work out what it needs…')).toBeInTheDocument();
    expect(h.spies.save).toHaveBeenCalledWith('f1', 'att', { featureInfo: 'Cart totals', setupInfo: 'npm start', otherInfo: 'EUR only' });
    expect(stepButton('Prepare')).toHaveAttribute('aria-current', 'step');
    await act(async () => prereqs.resolve(mkRun({
      featureInfo: 'Cart totals',
      prerequisites: [
        mkPrereq({ detail: 'Where testers run', options: ['dev', 'prod'] }),
        mkPrereq({ id: 'p2', question: 'Test account?', answer: 'demo' }),
      ],
    })));
    expect(screen.getByText('Which environment?')).toBeInTheDocument();
    expect(screen.getByText('Where testers run')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Your answer (optional)')).toHaveValue('demo');
    expect(screen.getByPlaceholderText('Pick an option above or type your answer (optional)')).toHaveValue('');
  });

  it('keeps the user on Describe when saving the inputs fails', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart' }));
    h.spies.save.mockRejectedValueOnce(new Error('save failed'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(alert()).toHaveTextContent('save failed'));
    h.spies.save.mockRejectedValueOnce('plain save failure');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(alert()).toHaveTextContent('plain save failure'));
    expect(h.spies.prereqs).not.toHaveBeenCalled();
    expect(stepButton('Describe')).toHaveAttribute('aria-current', 'step');
  });

  it('identifies prerequisites on demand and reports failures', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart' }));
    await featureBox();
    fireEvent.click(stepButton('Prepare'));
    expect(screen.getByText(/No prerequisite questions yet/)).toBeInTheDocument();
    h.spies.prereqs.mockRejectedValueOnce(new Error('analyst offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Identify required information' }));
    await waitFor(() => expect(alert()).toHaveTextContent('analyst offline'));
    h.spies.prereqs.mockRejectedValueOnce('plain prereq failure');
    fireEvent.click(screen.getByRole('button', { name: 'Identify required information' }));
    await waitFor(() => expect(alert()).toHaveTextContent('plain prereq failure'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(stepButton('Describe')).toHaveAttribute('aria-current', 'step');
  });

  it('cannot identify prerequisites before the feature is described', async () => {
    setup(mkRun({ prerequisites: [] , scenarios: [mkScenario()], status: 'generated' }));
    await screen.findByText('Proposed scenarios');
    fireEvent.click(stepButton('Prepare'));
    expect(screen.getByRole('button', { name: 'Identify required information' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Regenerate scenarios' })).toBeDisabled();
  });

  it('toggles suggested answers, saves them and generates scenarios', async () => {
    const h = setup(mkRun({
      featureInfo: 'Cart',
      prerequisites: [mkPrereq({ options: ['dev', 'prod'] }), mkPrereq({ id: 'p2', question: 'Account?' })],
    }));
    await featureBox();
    fireEvent.click(stepButton('Prepare'));
    const options = within(screen.getByRole('group', { name: 'Suggested answers' }));
    // Clicking the question text focuses the answer box rather than picking the first option.
    fireEvent.click(screen.getByText('Which environment?'));
    expect(options.getByRole('button', { name: 'dev' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('textbox', { name: /Which environment\?/ })).toHaveValue('');
    fireEvent.click(options.getByRole('button', { name: 'dev' }));
    expect(options.getByRole('button', { name: 'dev' })).toHaveAttribute('aria-pressed', 'true');
    expect(options.getByRole('button', { name: 'dev' })).toHaveClass('is-selected');
    fireEvent.click(options.getByRole('button', { name: 'dev' }));
    expect(options.getByRole('button', { name: 'dev' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(options.getByRole('button', { name: 'prod' }));
    fireEvent.change(screen.getByPlaceholderText('Your answer (optional)'), { target: { value: 'qa-user' } });

    h.spies.answers.mockRejectedValueOnce(new Error('answers failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Generate scenarios' }));
    await waitFor(() => expect(alert()).toHaveTextContent('answers failed'));
    h.spies.answers.mockRejectedValueOnce('plain answers failure');
    fireEvent.click(screen.getByRole('button', { name: 'Generate scenarios' }));
    await waitFor(() => expect(alert()).toHaveTextContent('plain answers failure'));
    expect(h.spies.generate).not.toHaveBeenCalled();

    h.spies.answers.mockResolvedValueOnce(mkRun({
      featureInfo: 'Cart',
      prerequisites: [mkPrereq({ options: ['dev', 'prod'], answer: 'prod' }), mkPrereq({ id: 'p2', question: 'Account?', answer: 'qa-user' })],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate scenarios' }));
    await waitFor(() => expect(h.spies.generate).toHaveBeenCalled());
    expect(h.spies.answers).toHaveBeenLastCalledWith('f1', 'att', [{ id: 'p1', answer: 'prod' }, { id: 'p2', answer: 'qa-user' }]);
    expect(stepButton('Generate')).toHaveAttribute('aria-current', 'step');
    await h.generate.finish();
  });

  it('re-identifies prerequisites while keeping the existing questions visible', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', prerequisites: [mkPrereq()] }));
    await featureBox();
    fireEvent.click(stepButton('Prepare'));
    const pending = deferred<BugBashRun>();
    h.spies.prereqs.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Re-identify' }));
    expect(await screen.findByText('Analysing the feature to work out what it needs…')).toBeInTheDocument();
    await act(async () => pending.resolve(mkRun({ featureInfo: 'Cart', prerequisites: [mkPrereq({ question: 'Which region?' })] })));
    expect(screen.getByText('Which region?')).toBeInTheDocument();
  });
});

describe('Bug Bash generation', () => {
  async function startGenerate(initial = mkRun({ featureInfo: 'Cart' })) {
    const h = setup(initial);
    await featureBox();
    fireEvent.click(stepButton('Prepare'));
    fireEvent.click(screen.getByRole('button', { name: /Generate scenarios|Regenerate scenarios/ }));
    await waitFor(() => expect(h.spies.generate).toHaveBeenCalled());
    return h;
  }

  it('streams the analyst logs and opens Review when scenarios land', async () => {
    const h = await startGenerate();
    expect(h.spies.answers).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('The analyst is reading the feature');
    expect(screen.getByText('Waiting for the analyst…')).toBeInTheDocument();
    expect(screen.getByText("The scenarios open here automatically when they're ready.")).toBeInTheDocument();
    await h.generate.emit(
      { type: 'agent', agent: mkAgent({ status: 'running', startedAt: null, sessionIds: [] }) },
      { type: 'scenario', progress: { id: 's1', status: 'running' } },
      { type: 'activity', phase: 'generating', line: 'Reading the cart module', agentId: 'an' },
      { type: 'activity', phase: 'generating', line: 'Drafting', agentId: 'an' },
      { type: 'activity', phase: 'mystery' as 'done', line: 'Untagged note' },
    );
    expect(screen.getByText('Reading the cart module')).toBeInTheDocument();
    expect(screen.getByText('Untagged note')).toBeInTheDocument();
    expect(screen.getAllByText('Scenario analyst · Analyst')).toHaveLength(2);
    expect(screen.getByText('Agents & sub-agents')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Show this agent's live log"));
    const dialog = screen.getByRole('dialog', { name: 'Analyst activity' });
    expect(dialog).toHaveTextContent('Generating: Reading the cart module');
    expect(dialog).toHaveTextContent('Generating: Drafting');
    expect(dialog).toHaveTextContent('Time: —');
    fireEvent.click(within(dialog).getByText('Status: running'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(stepButton('Describe'));
    expect(await featureBox()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'View analysis logs' })).toBeNull();
    fireEvent.click(stepButton('Generate'));

    await h.generate.emit({
      type: 'done',
      run: mkRun({ featureInfo: 'Cart', status: 'generated', scenarios: [mkScenario()], agents: [mkAgent({ durationMs: 500, credits: 0.25 })] }),
    });
    await h.generate.finish();
    expect(await screen.findByText('Proposed scenarios')).toBeInTheDocument();
    fireEvent.click(stepButton('Generate'));
    expect(screen.getByText('500ms')).toBeInTheDocument();
    expect(screen.getByText('0.25 AIC')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review scenarios' }));
    expect(screen.getByText('Proposed scenarios')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(stepButton('Prepare')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('button', { name: 'Regenerate scenarios' })).toBeEnabled();
    fireEvent.click(stepButton('Describe'));
    fireEvent.click(screen.getByRole('button', { name: 'View analysis logs' }));
    expect(stepButton('Generate')).toHaveAttribute('aria-current', 'step');
  });

  it('surfaces a generation error carried on the finished run', async () => {
    const h = await startGenerate();
    await h.generate.emit({ type: 'done', run: mkRun({ featureInfo: 'Cart', status: 'failed', error: 'only partial output' }) });
    await h.generate.finish();
    expect(alert()).toHaveTextContent('only partial output');
  });

  it('surfaces streamed and thrown generation failures', async () => {
    const h = await startGenerate();
    await h.generate.emit({ type: 'failed', error: 'analyst gave up' });
    expect(alert()).toHaveTextContent('analyst gave up');
    await h.generate.fail(new Error('stream broke'));
    expect(alert()).toHaveTextContent('stream broke');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('reports a non-Error generation failure and ignores aborts', async () => {
    const h = await startGenerate();
    await h.generate.fail('plain stream failure');
    expect(alert()).toHaveTextContent('plain stream failure');
    fireEvent.click(stepButton('Prepare'));
    fireEvent.click(screen.getByRole('button', { name: 'Generate scenarios' }));
    await waitFor(() => expect(h.spies.generate).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    await h.generate.fail(new DOMException('aborted', 'AbortError'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resets the live state when the backend reports a cancellation', async () => {
    const h = await startGenerate();
    await h.generate.emit({ type: 'activity', phase: 'generating', line: 'Thinking' }, { type: 'cancelled' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Thinking')).toBeInTheDocument();
    await h.generate.finish();
  });

  it('cancels and resets an in-flight generation back to Describe', async () => {
    const h = await startGenerate();
    h.spies.cancel.mockResolvedValueOnce({ cancelled: true, run: mkRun({ featureInfo: 'Cart' }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    await waitFor(() => expect(stepButton('Describe')).toHaveAttribute('aria-current', 'step'));
    expect(h.spies.cancel).toHaveBeenCalledWith('f1', 'att');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('aborts the in-flight generation when leaving the page', async () => {
    const h = await startGenerate();
    const signal = h.spies.generate.mock.calls[0][3] as AbortSignal;
    h.view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it('ticks the elapsed time of running agents every second', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const h = await startGenerate();
    await h.generate.emit({ type: 'agent', agent: mkAgent({ status: 'running', startedAt: Date.now() - 65_000 }) });
    expect(screen.getByText('1m 05s')).toHaveClass('new-task-metric-live');
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(screen.getByText(/^1m 1\ds$/)).toBeInTheDocument();
    await h.generate.emit({ type: 'agent', agent: mkAgent({ status: 'done', startedAt: 1, durationMs: 12_300 }) });
    expect(screen.getByText('12.3s')).toBeInTheDocument();
    await h.generate.finish();
  });
});

describe('Bug Bash reconnect', () => {
  it('resumes the live logs of a generation still running on the backend', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', status: 'generating', agents: [mkAgent({ status: 'running' })] }));
    await waitFor(() => expect(h.spies.stream).toHaveBeenCalled());
    expect(stepButton('Generate')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('status')).toHaveTextContent('The analyst is reading');
    await h.stream.emit(
      { type: 'agent', agent: mkAgent({ status: 'running' }) },
      { type: 'scenario', progress: { id: 's1', status: 'pass' } },
      { type: 'activity', phase: 'generating', line: 'Resumed', agentId: 'an' },
      { type: 'activity', phase: 'odd' as 'done', line: 'Strange phase' },
    );
    expect(screen.getByText('Generating: Resumed')).toBeInTheDocument();
    expect(screen.getByText('odd: Strange phase')).toBeInTheDocument();
    await h.stream.emit({ type: 'done', run: mkRun({ featureInfo: 'Cart', status: 'generated', scenarios: [mkScenario()] }) });
    await h.stream.finish();
    expect(await screen.findByText('Proposed scenarios')).toBeInTheDocument();
    expect(h.spies.stream).toHaveBeenCalledTimes(1);
  });

  it('resumes a running bug bash and shows the phase of its streamed activity', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', status: 'running', scenarios: [mkScenario()] }));
    await waitFor(() => expect(h.spies.stream).toHaveBeenCalled());
    expect(stepButton('Run')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('status')).toHaveTextContent('Running the scenarios across the tester team');
    await h.stream.emit({ type: 'activity', phase: 'reporting', line: 'Compiling' });
    expect(screen.getByRole('status')).toHaveTextContent('Reporting the scenarios');
    expect(screen.getByText('Reporting: Compiling')).toBeInTheDocument();
    await h.stream.emit({ type: 'failed', error: 'tester crashed' });
    expect(alert()).toHaveTextContent('tester crashed');
    await h.stream.fail(new Error('connection lost'));
    expect(alert()).toHaveTextContent('connection lost');
    expect(screen.getByText('The bug bash was interrupted')).toBeInTheDocument();
  });

  it('reports a non-Error reconnect failure', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', status: 'generating' }));
    await h.stream.fail('plain reconnect failure');
    expect(alert()).toHaveTextContent('plain reconnect failure');
  });

  it('resets when the resumed pass is cancelled and stops streaming on leave', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', status: 'generating' }));
    await h.stream.emit({ type: 'cancelled' });
    expect(screen.queryByRole('status')).toBeNull();
    h.view.unmount();
    await act(async () => { await h.stream.ctl.done.promise.catch(() => undefined); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels a resumed run back to the preserved scenarios', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', status: 'running', scenarios: [mkScenario()] }));
    await waitFor(() => expect(h.spies.stream).toHaveBeenCalled());
    h.spies.cancel.mockResolvedValueOnce({ cancelled: true, run: mkRun({ featureInfo: 'Cart', status: 'generated', scenarios: [mkScenario()] }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    expect(await screen.findByText('Proposed scenarios')).toBeInTheDocument();
    expect(stepButton('Review')).toHaveAttribute('aria-current', 'step');
  });

  it('returns to Describe when the cancelled run is gone, and reports cancel failures', async () => {
    const h = setup(mkRun({ featureInfo: 'Cart', status: 'generating' }));
    await waitFor(() => expect(h.spies.stream).toHaveBeenCalled());
    h.spies.cancel.mockRejectedValueOnce(new Error('cancel failed'));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    await waitFor(() => expect(alert()).toHaveTextContent('cancel failed'));
    h.spies.cancel.mockRejectedValueOnce('plain cancel failure');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    await waitFor(() => expect(alert()).toHaveTextContent('plain cancel failure'));
    h.spies.cancel.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    h.spies.cancel.mockResolvedValueOnce({ cancelled: true, run: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    await waitFor(() => expect(stepButton('Describe')).toHaveAttribute('aria-current', 'step'));
  });
});
