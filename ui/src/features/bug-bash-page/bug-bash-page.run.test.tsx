import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { createApiClient } from '../../lib/api.js';
import type { BugBashAgent, BugBashRun, BugBashScenario, BugBashStreamEvent, Feature } from '../../lib/types.js';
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

const feature = { id: 'f1', name: 'Check out/Pay' } as Feature;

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
  id: 'r', featureId: 'f1', featureInfo: 'Cart', setupInfo: '', otherInfo: '', prerequisites: [], scenarios: [],
  report: null, status: 'draft', error: null, agents: [], createdAt: '', updatedAt: '', ...over,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

type OnEvent = (event: BugBashStreamEvent) => void;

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

function setup(initial: BugBashRun | null) {
  const api = createApiClient();
  const runCtl = streamControl();
  const stream = streamControl();
  const spies = {
    get: vi.spyOn(api, 'getBugBash').mockResolvedValue({ run: initial }),
    run: vi.spyOn(api, 'runBugBash').mockImplementation(runCtl.impl),
    stream: vi.spyOn(api, 'streamBugBash').mockImplementation(stream.impl),
    cancel: vi.spyOn(api, 'cancelBugBash'),
    refine: vi.spyOn(api, 'refineBugBash'),
  };
  const view = render(<ApiProvider value={api}><BugBashPage feature={feature} attachmentId="att" /></ApiProvider>);
  return { api, spies, runCtl, stream, view };
}

const stepButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^\\d?\\s*${name}`) });
const openInsights = (title: string) => {
  const details = screen.getByText(title).closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
};

/** A scenario carrying every optional field, as a fully-evidenced failure. */
const richScenario = mkScenario({
  id: 's1',
  title: 'Negative quantity',
  input: 'qty=-1',
  steps: ['Open the cart', 'Set qty to -1'],
  expectedOutput: 'Rejected',
  actualOutput: 'Accepted',
  confirmation: 'Check the total',
  observations: 'Total went negative',
  status: 'fail',
  ran: true,
  testerId: 't1',
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Bug Bash review', () => {
  it('lists the proposed scenarios with every provided field', async () => {
    setup(mkRun({ status: 'generated', scenarios: [richScenario, mkScenario({ id: 's2', title: 'Bare' })] }));
    expect(await screen.findByText('Proposed scenarios')).toBeInTheDocument();
    expect(stepButton('Review')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText(/Accepting dispatches these scenarios/)).toBeInTheDocument();
    const cards = screen.getAllByRole('listitem').filter((li) => li.classList.contains('bug-bash-scenario'));
    expect(cards).toHaveLength(2);
    const rich = within(cards[0]);
    expect(rich.getByLabelText('Scenario 1 of 2')).toHaveTextContent('1');
    for (const text of ['qty=-1', 'Open the cart', 'Set qty to -1', 'Rejected', 'Accepted', 'Check the total', 'Total went negative', 'Fail']) {
      expect(rich.getByText(text)).toBeInTheDocument();
    }
    const bare = within(cards[1]);
    expect(bare.getByText('Pending')).toBeInTheDocument();
    expect(bare.queryByText('Input')).toBeNull();
    expect(bare.queryByText('Steps')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View report' })).toBeNull();
  });

  it('refines the scenarios through the analyst chat', async () => {
    const h = setup(mkRun({ status: 'generated', scenarios: [richScenario] }));
    fireEvent.click(await screen.findByRole('button', { name: /Refine with the analyst/ }));
    h.spies.refine.mockResolvedValueOnce({
      reply: 'Replaced it.',
      run: mkRun({ status: 'generated', scenarios: [mkScenario({ id: 's9', title: 'Expired session' })] }),
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask the analyst to change the scenarios…' }), { target: { value: 'Swap it' } });
    fireEvent.submit(screen.getByRole('textbox', { name: 'Ask the analyst to change the scenarios…' }).closest('form')!);
    expect(await screen.findByText('Expired session')).toBeInTheDocument();
    expect(h.spies.refine).toHaveBeenCalledWith('f1', 'att', [], 'Swap it');
    expect(screen.queryByText('Negative quantity')).toBeNull();
  });

  it('explains that scenarios must be generated first', async () => {
    setup(mkRun({ status: 'reported', report: null }));
    expect(await screen.findByText(/0 scenarios · click any/)).toBeInTheDocument();
    fireEvent.click(stepButton('Review'));
    expect(screen.getByText('No scenarios yet — generate them first.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View report' }));
    expect(stepButton('Report')).toHaveAttribute('aria-current', 'step');
  });

  it('offers a run for a failed pass that kept its scenarios', async () => {
    setup(mkRun({ status: 'failed', scenarios: [richScenario] }));
    await screen.findByText('The previous bug bash did not finish');
    expect(screen.queryByText(/Last error/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to scenarios' }));
    expect(screen.getByRole('button', { name: /Accept & run bug bash/ })).toBeInTheDocument();
    expect(screen.queryByText(/Accepting dispatches/)).toBeNull();
  });
});

describe('Bug Bash run', () => {
  it('runs the testers, streams progress and opens the report', async () => {
    const h = setup(mkRun({
      status: 'generated',
      scenarios: [
        richScenario,
        mkScenario({ id: 's2', title: 'Huge qty' }),
        mkScenario({ id: 's3', title: 'Already ran', ran: true }),
        mkScenario({ id: 's4', title: 'Untouched' }),
        mkScenario({ id: 's5', title: 'Already judged', status: 'pass' }),
      ],
      agents: [mkAgent(), mkAgent({ id: 'old', role: 'tester', title: 'Stale tester' })],
    }));
    fireEvent.click(await screen.findByRole('button', { name: /Accept & run bug bash/ }));
    await waitFor(() => expect(h.spies.run).toHaveBeenCalled());
    expect(stepButton('Run')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('status')).toHaveTextContent('Running the scenarios across the tester team');
    expect(screen.getByText('Waiting for the testers…')).toBeInTheDocument();
    expect(screen.queryByText('Stale tester')).toBeNull();

    await h.runCtl.emit(
      { type: 'agent', agent: mkAgent({ id: 'lead', role: 'lead', title: 'Lead', status: 'running', startedAt: Date.now() }) },
      {
        type: 'agent',
        agent: mkAgent({
          id: 't1', parentId: 'lead', role: 'tester', title: 'Tester A', status: 'running', startedAt: Date.now(),
          scenarioIds: ['s1', 's2', 's3', 's4', 's5', 'ghost'], inputTokens: 1200, outputTokens: 300, credits: 0.5,
        }),
      },
      { type: 'agent', agent: mkAgent({ id: 'anon', role: 'auditor', title: '' }) },
      { type: 'scenario', progress: { id: 's1', status: 'running' } },
      { type: 'scenario', progress: { id: 's2', status: 'pass' } },
      { type: 'scenario', progress: { id: 's4', status: 'pending' } },
      { type: 'activity', phase: 'running', line: 'Opening the cart', agentId: 't1' },
      { type: 'activity', phase: 'reporting', line: 'Auditing evidence', agentId: 'anon' },
      { type: 'activity', phase: 'running', line: 'Who said this', agentId: 'nobody' },
      { type: 'activity', phase: 'weird' as 'done', line: 'Odd phase', agentId: 'nobody' },
    );
    expect(screen.getByRole('status')).toHaveTextContent('Running the scenarios');
    expect(screen.getByText('Tester · Tester A')).toBeInTheDocument();
    expect(screen.getByText('Evidence auditor', { selector: '.new-task-log-tag' })).toBeInTheDocument();
    expect(screen.getByText('Running: Who said this')).toBeInTheDocument();
    expect(screen.getByText('weird: Odd phase')).toBeInTheDocument();
    expect(screen.getByText('1,500 tokens · 0.50 AIC')).toHaveClass('new-task-metric-live');
    expect(screen.getByTitle('Running: Negative quantity')).toHaveClass('is-running');
    expect(screen.getByTitle('Completed: Huge qty')).toHaveClass('is-done');
    expect(screen.getByTitle('Completed: Already ran')).toHaveClass('is-done');
    expect(screen.getByTitle('Untouched')).toHaveClass('is-pending');
    expect(screen.getByTitle('Completed: Already judged')).toHaveClass('is-done');
    expect(screen.getByTitle('ghost')).toHaveClass('is-pending');
    expect(screen.queryByText('The report opens here when the bug bash finishes.')).toBeNull();

    openInsights('Team execution insights');
    fireEvent.click(screen.getByRole('button', { name: 'Tester A · tester, State: running' }));
    const dialog = screen.getByRole('dialog', { name: 'Tester A activity' });
    expect(dialog).toHaveTextContent('Running: Opening the cart');
    expect(dialog).toHaveTextContent('Tokens: 1,200 in / 300 out');
    fireEvent.click(dialog.parentElement!);
    expect(screen.queryByRole('dialog')).toBeNull();

    await h.runCtl.emit({ type: 'activity', phase: 'reporting', line: 'Writing report' });
    expect(screen.getByRole('status')).toHaveTextContent('Reporting the scenarios');

    await h.runCtl.emit({
      type: 'done',
      run: mkRun({ status: 'reported', report: '## Findings\nNegative totals', scenarios: [{ ...richScenario, diagnostics: 'trace 42' }] }),
    });
    await h.runCtl.finish();
    expect(await screen.findByText('Negative totals')).toBeInTheDocument();
    expect(stepButton('Report')).toHaveAttribute('aria-current', 'step');

    // The tester's streamed log follows the scenario into its run detail.
    fireEvent.click(screen.getByRole('button', { name: /Negative quantity/ }));
    const detail = screen.getByRole('dialog', { name: 'Negative quantity detail' });
    expect(within(detail).getByText('Tester A')).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: 'Logs' }));
    const runDetail = screen.getByRole('dialog', { name: 'Negative quantity run detail' });
    expect(runDetail).toHaveTextContent('Running: Opening the cart');
    expect(runDetail).toHaveTextContent('trace 42');
    fireEvent.click(within(runDetail).getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'Back to logs' }));
    expect(screen.getByText('Running: Opening the cart')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View report' }));
    fireEvent.click(stepButton('Review'));
    fireEvent.click(screen.getByRole('button', { name: 'View report' }));
    expect(stepButton('Report')).toHaveAttribute('aria-current', 'step');
  });

  it('surfaces streamed and thrown run failures', async () => {
    const h = setup(mkRun({ status: 'generated', scenarios: [richScenario] }));
    fireEvent.click(await screen.findByRole('button', { name: /Accept & run bug bash/ }));
    await h.runCtl.emit({ type: 'failed', error: 'tester died' });
    expect(screen.getByRole('alert')).toHaveTextContent('tester died');
    await h.runCtl.fail(new Error('run stream lost'));
    expect(screen.getByRole('alert')).toHaveTextContent('run stream lost');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('The report opens here when the bug bash finishes.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to scenarios' }));
    fireEvent.click(screen.getByRole('button', { name: /Accept & run bug bash/ }));
    await waitFor(() => expect(h.spies.run).toHaveBeenCalledTimes(2));
    await h.runCtl.fail('plain run failure');
    expect(screen.getByRole('alert')).toHaveTextContent('plain run failure');

    fireEvent.click(screen.getByRole('button', { name: 'Back to scenarios' }));
    fireEvent.click(screen.getByRole('button', { name: /Accept & run bug bash/ }));
    await waitFor(() => expect(h.spies.run).toHaveBeenCalledTimes(3));
    await h.runCtl.emit({ type: 'cancelled' });
    expect(screen.queryByRole('status')).toBeNull();
    h.spies.cancel.mockResolvedValueOnce({ cancelled: true, run: mkRun({ status: 'generated', scenarios: [richScenario] }) });
    await h.runCtl.fail(new DOMException('aborted', 'AbortError'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels an in-flight run by aborting its stream', async () => {
    const h = setup(mkRun({ status: 'generated', scenarios: [richScenario] }));
    fireEvent.click(await screen.findByRole('button', { name: /Accept & run bug bash/ }));
    await waitFor(() => expect(h.spies.run).toHaveBeenCalled());
    const signal = h.spies.run.mock.calls[0][3] as AbortSignal;
    h.spies.cancel.mockResolvedValueOnce({ cancelled: true, run: mkRun({ status: 'generated', scenarios: [richScenario] }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel & reset' }));
    await waitFor(() => expect(stepButton('Review')).toHaveAttribute('aria-current', 'step'));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('re-runs a failed bug bash and shows its last error', async () => {
    const h = setup(mkRun({ status: 'failed', error: 'quota exceeded', scenarios: [richScenario] }));
    expect(await screen.findByText('Last error: quota exceeded')).toBeInTheDocument();
    expect(screen.getByText(/The last run stopped before compiling a report/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel & reset' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Re-run bug bash/ }));
    await waitFor(() => expect(h.spies.run).toHaveBeenCalled());
    expect(screen.getByText('Bug bash activity')).toBeInTheDocument();
    await h.runCtl.finish();
  });
});

describe('Bug Bash report', () => {
  const reportedRun = mkRun({
    status: 'reported',
    report: '## Summary\nTwo defects',
    agents: [
      mkAgent({ durationMs: 90_000 }),
      mkAgent({ id: 'lead', role: 'lead', title: 'Lead', startedAt: 1_000, durationMs: 2_000 }),
      mkAgent({ id: 't1', parentId: 'lead', role: 'tester', title: 'Tester A', startedAt: 1_000, inputTokens: 10, credits: 0.1 }),
      mkAgent({ id: 't2', parentId: 'lead', role: 'tester', title: 'Tester B', status: 'running', outputTokens: 5 }),
    ],
    scenarios: [
      {
        ...richScenario,
        input: 'Send {"sku":"A\\"1","qty":[1,2],"meta":{"gift":true}} to the API. Then {not json} stays. Also {oops',
        expectedOutput: '[1, 2]',
        steps: ['POST src/api/cart.ts', 'CartService.add returned 404 and isEmpty was true.'],
        observations: 'First line.\nSecond line! Third one',
        diagnostics: 'trace 500',
        reproScript: 'curl -X POST /cart',
        evidenceGaps: ['diagnostics'],
      },
      mkScenario({ id: 's2', title: 'Pass but unverified', status: 'pass', testerId: 't2' }),
      mkScenario({ id: 's3', title: 'No access', status: 'blocked', blockedReason: 'permission', testerId: 'gone' }),
      mkScenario({ id: 's4', title: 'Broken env', status: 'blocked', blockedReason: 'environment' }),
      mkScenario({ id: 's5', title: 'Blocked somehow', status: 'blocked' }),
    ],
    history: [
      { sequence: 1, startedAt: 'a', finishedAt: 'b', limited: true, scenarios: [{ id: 'h1', title: 'Old one', status: 'fail', ran: true, evidence: 'missing' }] },
      { sequence: 2, startedAt: 'c', finishedAt: 'd', limited: false, scenarios: [] },
    ],
  });

  it('summarises verdicts, evidence and the team', async () => {
    setup(reportedRun);
    expect(await screen.findByText('Summary & details')).toBeInTheDocument();
    expect(screen.getByText(/5 scenarios · click any/)).toBeInTheDocument();
    expect(screen.getByText(/5 scenarios tested across 2 testers/)).toBeInTheDocument();
    const stat = (label: string) => screen.getByText(label, { selector: '.new-task-stat-label' }).previousElementSibling;
    expect(stat('Passed')).toHaveTextContent('1');
    expect(stat('Failed')).toHaveTextContent('1');
    expect(stat('Blocked')).toHaveTextContent('2');
    expect(stat('Needs access')).toHaveTextContent('1');
    expect(stat('Agents')).toHaveTextContent('4');
    expect(screen.getByText('Two defects')).toBeInTheDocument();

    const rows = screen.getAllByRole('button', { name: /^Scenario \d of 5/ });
    expect(within(rows[0]).getByText('Ran')).toHaveAttribute('title', expect.stringContaining('Executed with evidence'));
    expect(within(rows[0]).getByText('No proof')).toHaveAttribute('title', 'Missing diagnostics — verdict is not fully evidenced');
    expect(within(rows[1]).getByText('Not verified')).toHaveAttribute('title', expect.stringContaining('Marked pass'));
    expect(within(rows[2]).getByText('Not run')).toHaveAttribute('title', 'Not executed');
    expect(within(rows[2]).getByText('Needs access')).toHaveClass('reason-permission');
    expect(within(rows[3]).getByText('Environment not ready')).toBeInTheDocument();
    expect(within(rows[4]).queryByText(/Could not run/)).toBeNull();

    expect(screen.getByText('1m 30s')).toBeInTheDocument();
    expect(screen.getByText('2.0s')).toBeInTheDocument();
    expect(screen.getByText('15 tokens · 0.10 AIC')).toHaveClass('new-task-metric-live');
    fireEvent.click(screen.getByRole('button', { name: 'Back to logs' }));
    expect(stepButton('Run')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('button', { name: 'View report' })).toBeInTheDocument();
    expect(screen.queryByText('The report opens here when the bug bash finishes.')).toBeNull();
    fireEvent.click(stepButton('Describe'));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
    fireEvent.click(stepButton('Report'));
  });

  it('shows the full detail of a scenario, its logs and its repro script', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup(reportedRun);
    fireEvent.click(await screen.findByRole('button', { name: /Negative quantity/ }));
    const dialog = screen.getByRole('dialog', { name: 'Negative quantity detail' });
    const d = within(dialog);
    expect(d.getByText('Fail')).toBeInTheDocument();
    expect(d.getByText('Yes')).toBeInTheDocument();
    expect(d.getByText('Tester A')).toBeInTheDocument();
    expect(d.getByText('10 in / 0 out', { exact: false })).toBeInTheDocument();
    expect(d.getByText('0.10 AIC')).toBeInTheDocument();
    expect(d.getByRole('alert')).toHaveTextContent('this fail verdict is missing diagnostics');
    const json = dialog.querySelectorAll('pre.bug-bash-json');
    expect(json[0].textContent).toBe(JSON.stringify({ sku: 'A"1', qty: [1, 2], meta: { gift: true } }, null, 2));
    expect(json[1].textContent).toBe('[\n  1,\n  2\n]');
    expect(d.getByText('Then {not json} stays.')).toBeInTheDocument();
    expect(d.getByText('Also {oops')).toBeInTheDocument();
    expect(d.getByText('src/api/cart.ts')).toHaveClass('bug-bash-hl-path');
    expect(d.getByText('CartService.add')).toHaveClass('bug-bash-hl-code');
    expect(d.getByText('isEmpty')).toHaveClass('bug-bash-hl-code');
    expect(d.getByText('404')).toHaveClass('s4xx');
    expect(d.getByText('First line.')).toBeInTheDocument();
    expect(d.getByText('Second line!')).toBeInTheDocument();
    expect(d.getByText('Third one')).toBeInTheDocument();
    expect(d.getByText('curl -X POST /cart')).toHaveClass('bug-bash-repro');

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(d.getByRole('button', { name: 'Copy' }));
    expect(await d.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith('curl -X POST /cart');
    await act(async () => { vi.advanceTimersByTime(1_500); });
    expect(d.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    fireEvent.click(d.getByRole('button', { name: 'Copy' }));
    await act(async () => { await Promise.resolve(); });
    expect(d.getByRole('button', { name: 'Copy' })).toBeInTheDocument();

    fireEvent.click(d.getByRole('button', { name: 'Logs' }));
    const run = within(screen.getByRole('dialog', { name: 'Negative quantity run detail' }));
    expect(run.getByText('500')).toHaveClass('s5xx');
    expect(run.getByText('No activity was captured for the tester that ran this scenario.')).toBeInTheDocument();
    fireEvent.click(run.getByText(/Diagnostics \/ telemetry/));
    fireEvent.click(run.getByRole('button', { name: /Back to scenario/ }));
    expect(screen.getByRole('dialog', { name: 'Negative quantity detail' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows placeholders for a sparsely recorded scenario', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    setup(reportedRun);
    fireEvent.click(await screen.findByRole('button', { name: /No access/ }));
    const d = within(screen.getByRole('dialog', { name: 'No access detail' }));
    expect(d.getByText('Blocked · Needs access')).toBeInTheDocument();
    expect(d.getByText('No')).toBeInTheDocument();
    expect(d.getByText('Unassigned')).toBeInTheDocument();
    expect(d.queryByText('Time')).toBeNull();
    expect(d.queryByText('Input')).toBeNull();
    expect(d.getByText('(no steps provided)')).toBeInTheDocument();
    expect(d.getByText('(unspecified)')).toBeInTheDocument();
    expect(d.getAllByText('(none reported)')).toHaveLength(2);
    expect(d.getByText(/No repro script was generated/)).toBeInTheDocument();
    expect(d.queryByRole('alert')).toBeNull();
    fireEvent.click(d.getByRole('button', { name: 'Logs' }));
    const run = within(screen.getByRole('dialog', { name: 'No access run detail' }));
    expect(run.getByText('No diagnostics were captured for this scenario.')).toBeInTheDocument();
    expect(run.getByText(/No activity was captured/)).toBeInTheDocument();
    fireEvent.click(run.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: /Pass but unverified/ }));
    const pass = within(screen.getByRole('dialog', { name: 'Pass but unverified detail' }));
    expect(pass.getByText('Not verified')).toBeInTheDocument();
    expect(pass.getByText('Pass')).toBeInTheDocument();
    expect(pass.getByText('Tester B')).toBeInTheDocument();
    expect(pass.getByText('0 in / 5 out', { exact: false })).toBeInTheDocument();
    expect(pass.getByText('n/a')).toBeInTheDocument();
    fireEvent.click(pass.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: /Broken env/ }));
    const env = within(screen.getByRole('dialog', { name: 'Broken env detail' }));
    expect(env.getByText('Blocked · Environment not ready')).toBeInTheDocument();
    fireEvent.click(env.getByRole('button', { name: 'Logs' }));
    expect(screen.getByText(/No activity was captured/)).toBeInTheDocument();
  });

  it('shows the team timeline and agents without captured activity', async () => {
    setup(reportedRun);
    await screen.findByText('Summary & details');
    openInsights('Team execution insights');
    expect(screen.getByRole('button', { name: 'Lead · lead, State: done' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Analyst · analyst, State: done' }));
    const dialog = screen.getByRole('dialog', { name: 'Analyst activity' });
    expect(dialog).toHaveTextContent('No activity captured for this agent yet.');
    expect(dialog).toHaveTextContent('Time: 1m 30s');
  });

  it('keeps the Report step but explains when the reopened run has no report', async () => {
    const h = setup(reportedRun);
    await screen.findByText('Summary & details');
    h.spies.get.mockResolvedValueOnce({ run: mkRun() });
    h.view.rerender(<ApiProvider value={h.api}><BugBashPage feature={feature} attachmentId="att2" /></ApiProvider>);
    expect(await screen.findByText('No report yet — run the bug bash first.')).toBeInTheDocument();
    expect(h.spies.get).toHaveBeenLastCalledWith('f1', 'att2');
  });

  it('downloads a detailed markdown report', async () => {
    const blobs: Blob[] = [];
    const created = vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:report'; });
    const revoked = vi.fn();
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('bug-bash-Check-out-Pay-report.md');
      expect(this.href).toBe('blob:report');
    });
    setup(reportedRun);
    fireEvent.click(await screen.findByRole('button', { name: /Download detailed report/ }));
    expect(click).toHaveBeenCalled();
    expect(revoked).toHaveBeenCalledWith('blob:report');
    expect(document.querySelector('a[download]')).toBeNull();
    const text = await readBlob(blobs[0]);
    expect(text).toContain('# Bug Bash detailed report — Check out/Pay');
    expect(text).toContain('- Scenarios: 5');
    expect(text).toContain('- Actually ran (with evidence): 1');
    expect(text).toContain('- Passed: 1 · Failed: 1 · Blocked: 3');
    expect(text).toContain('- **Negative quantity** (fail): missing diagnostics');
    expect(text).toContain('1. POST src/api/cart.ts\n2. CartService.add');
    expect(text).toContain('- Status: pass (not verified — treated as not run)');
    expect(text).toContain('- Blocked reason: Needs access');
    expect(text).toContain('- Evidence: complete');
    expect(text).toContain('- Input: (none)');
    expect(text).toContain('(no steps provided)');
    expect(text).toContain('- Expected output: (unspecified)');
    expect(text).toContain('- Actual output: (none reported)');
    expect(text).toContain('- Diagnostics / logs: (none captured)');
    expect(text).toContain('```\ncurl -X POST /cart\n```');
    expect(text).toContain('(none generated)');
    expect(text).toContain('## Compiled report\n\n## Summary\nTwo defects');
    expect(text).not.toContain('Blocked reason: undefined');
  });

  it('covers a single, fully evidenced scenario without a compiled report', async () => {
    const blobs: Blob[] = [];
    Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:x'; }, revokeObjectURL: () => undefined });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    setup(mkRun({ status: 'reported', scenarios: [mkScenario({ status: 'pass', ran: true, testerId: 't1' })], agents: [] }));
    expect(await screen.findByText(/1 scenario · click any/)).toBeInTheDocument();
    expect(screen.getByText(/1 scenario tested across 0 testers/)).toBeInTheDocument();
    const stat = (label: string) => screen.getByText(label, { selector: '.new-task-stat-label' }).previousElementSibling;
    expect(stat('Agents')).toHaveTextContent('—');
    expect(screen.queryByText('Agents & sub-agents')).toBeNull();
    expect(document.querySelector('.bug-bash-report-md')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Download detailed report/ }));
    const text = await readBlob(blobs[0]);
    expect(text).toContain('Every pass/fail verdict is backed by output, logs, and a repro script.');
    expect(text).not.toContain('Compiled report');
  });

  it('names a single tester in the summary', async () => {
    setup(mkRun({ status: 'reported', scenarios: [richScenario], agents: [mkAgent({ id: 't1', role: 'tester', title: 'Solo' })] }));
    expect(await screen.findByText(/1 scenario tested across 1 tester\./)).toBeInTheDocument();
  });

  it('shows current and historical scenario evidence in the insights', async () => {
    setup(reportedRun);
    await screen.findByText('Summary & details');
    openInsights('Run and evidence insights');
    expect(screen.getByText('history for f1/att')).toBeInTheDocument();
    const matrix = within(screen.getByRole('region', { name: 'Scenario evidence table' }));
    expect(matrix.getByText('Missing: diagnostics')).toBeInTheDocument();
    expect(matrix.getAllByText('Unverified')).toHaveLength(4);
    fireEvent.click(matrix.getByRole('button', { name: 'Negative quantity, Verdict: fail' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));

    const snapshot = screen.getByRole('combobox', { name: 'Scenario snapshot' });
    expect(within(snapshot).getByRole('option', { name: 'Completed run 1 · b' })).toBeInTheDocument();
    fireEvent.change(snapshot, { target: { value: '1' } });
    expect(screen.getByText(/only the configured maximum number of scenarios/)).toBeInTheDocument();
    const historical = within(screen.getByRole('region', { name: 'Scenario evidence table' }));
    expect(historical.getByText('Old one')).toBeInTheDocument();
    expect(historical.getByText('missing')).toBeInTheDocument();
    expect(historical.queryByRole('button')).toBeNull();
    fireEvent.change(snapshot, { target: { value: '2' } });
    expect(screen.queryByText(/only the configured maximum/)).toBeNull();
  });

  it('marks recorded evidence for a fully evidenced current scenario', async () => {
    setup(mkRun({ status: 'reported', scenarios: [mkScenario({ status: 'pass', ran: true })] }));
    await screen.findByText('Summary & details');
    openInsights('Run and evidence insights');
    expect(screen.getByText('Recorded')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Scenario snapshot' }).querySelectorAll('option')).toHaveLength(1);
  });
});

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}
