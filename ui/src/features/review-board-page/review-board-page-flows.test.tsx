import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import { reviewBoardActivityKey } from '../../lib/stream.js';
import type {
  PrReview, ReviewBoard, ReviewBoardPerspectiveEvent, ReviewFinding, ReviewPerspective, ReviewPublication,
} from '../../lib/types.js';
import { ReviewBoardPage } from './review-board-page.js';
import { reviewBoardRunStore } from './review-board-run-store.js';

const mockLive = vi.hoisted(() => ({
  sessions: {}, usageByKey: {}, repositoryContexts: {}, prReviews: {}, contextStatus: {}, automations: {},
  subagents: {}, reviewBoardActivity: {} as Record<string, { lines: string[] }>, fileChangesBySession: {},
}));

vi.mock('../../hooks/use-agent-usage.js', () => ({
  useAgentUsage: () => ({
    aic: 1, operations: 1, unknownOperations: 0, running: false, snapshots: [],
    byFeature: {}, incompleteFeatures: 0, loading: false, error: false,
  }),
}));
vi.mock('../../hooks/use-usage-stream.js', () => ({ useUsageStream: () => mockLive }));
vi.mock('../pr-review-page/change-graph.js', () => ({ ChangeGraph: () => <div>Change graph</div> }));
vi.mock('../meta-operations/operation-insights.js', () => ({ OperationInsights: () => <div>Operation insights</div> }));
vi.mock('../pr-review-page/pr-comments.js', () => ({
  usePrComments: () => ({
    threads: [], loading: false, error: null, featureId: 'f', reload: () => undefined,
    add: async () => null, setStatus: async () => undefined,
  }),
  CommentableDiff: ({ path, focusLine }: { path: string; focusLine: number | null }) =>
    <div>{`Diff ${path}${focusLine ? ` @${focusLine}` : ''}`}</div>,
}));
vi.mock('./review-board-run-store.js', async () => {
  const actual = await vi.importActual<typeof import('./review-board-run-store.js')>('./review-board-run-store.js');
  return { ...actual, reviewBoardRunStore: actual.createReviewBoardRunStore() };
});

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function perspective(id: string, overrides: Partial<ReviewPerspective> = {}): ReviewPerspective {
  return { id, name: id[0].toUpperCase() + id.slice(1), why: `Why ${id}`, source: 'core', status: 'approved', risk: 'low',
    findings: [], ...overrides };
}

function finding(id: string, overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return { id, perspectiveId: 'security', title: `Finding ${id}`, detail: 'Problem: It breaks. Fix/verify: Repair it.',
    severity: 'medium', status: 'warning', evidence: [], ...overrides };
}

function board(featureId: string, perspectives: ReviewPerspective[] = [perspective('security')],
  overrides: Partial<ReviewBoard> = {}): ReviewBoard {
  return {
    featureId, repoId: 'r1', worktreePath: 'C:\\repo', baseBranch: 'main', changedFiles: 1,
    pull: { number: 7, title: 'Review identity', url: 'https://github.com/acme/app/pull/7', headSha: 'sha-a' },
    model: {
      projectType: 'web', projectTypeConfidence: 0.9, primaryLanguages: ['TypeScript'], secondaryLanguages: [],
      changedComponents: [], changedModules: [], changedRuntimePaths: [], configurationSystems: [{ name: 'Vite' }],
      testSignals: [], deploymentModel: '', contracts: [], blastRadiusDimensions: ['runtime'], confidence: 1,
      evidence: [],
    } as unknown as ReviewBoard['model'],
    perspectives, recommendation: 'approve', summary: { open: 0, blocking: 0, warnings: 0, suggestions: 0 },
    reviewUpdatedAt: '2026-01-01T00:01:00.000Z', generatedAt: '2026-01-01T00:02:00.000Z',
    ...overrides,
  };
}

function prReview(featureId: string, nodes: PrReview['changeGraph']['nodes'] = []): PrReview {
  const step = { status: 'ready' as const, metaSessionId: null, usage: null, failure: null, activity: [], generatedAt: null };
  return {
    featureId, repoId: 'r1', pull: { number: 7, title: 'Review identity', url: 'https://github.com/acme/app/pull/7' },
    worktreePath: 'C:\\repo', headSha: 'sha-a', baseBranch: 'main', description: null,
    problemStatement: { ...step, content: null, sufficient: true },
    changeGraph: { ...step, projects: [], nodes, edges: [] },
    changedFiles: nodes.length, timestamps: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  };
}

function node(path: string, diff = '@@ -1 +1 @@\n-a\n+b') {
  return { path, projectId: 'p', module: null, category: 'code', kind: 'changed', changeKind: 'modified', diff,
    whatItDoes: '', whatChanged: '', review: [] } as unknown as PrReview['changeGraph']['nodes'][number];
}

function client(value: ReviewBoard | (() => ReviewBoard), nodes: PrReview['changeGraph']['nodes'] = []): ApiClient {
  return {
    getReviewBoard: vi.fn(async () => (typeof value === 'function' ? value() : value)),
    getPrReview: vi.fn(async (featureId: string) => prReview(featureId, nodes)),
    analyzeReviewBoardPerspective: vi.fn(),
    analyzeReviewBoardPerspectives: vi.fn(async () => {}),
    pullLatestPrReview: vi.fn(),
    getMetaPoolsSummary: vi.fn(),
    getMetaModels: vi.fn().mockResolvedValue([]),
    listSkills: vi.fn().mockResolvedValue([]),
    chatReviewBoard: vi.fn(),
    getConfig: vi.fn(() => new Promise(() => {})),
  } as unknown as ApiClient;
}

function analysis(p: ReviewPerspective, overrides: Record<string, unknown> = {}) {
  return { perspectiveId: p.id, perspective: p, skipped: false, skipReason: null, summary: `Checked ${p.id}`,
    rationale: [], checks: [], ...overrides };
}

async function runStream(featureId: string, c: ApiClient, events: ReviewBoardPerspectiveEvent[]) {
  vi.mocked(c.analyzeReviewBoardPerspectives).mockImplementationOnce(async (_id, emit) => {
    for (const event of events) emit(event);
  });
  await reviewBoardRunStore.analyze(featureId, c, { waitForGraph: false });
}

function renderPage(c: ApiClient, featureId: string, onOpenSessionBeside?: Parameters<typeof ReviewBoardPage>[0]['onOpenSessionBeside']) {
  return render(<ApiProvider value={c}><ReviewBoardPage featureId={featureId} onOpenSessionBeside={onOpenSessionBeside} /></ApiProvider>);
}

async function openDetails() {
  fireEvent.click(await screen.findByRole('button', { name: 'Run details and perspectives' }));
  return screen.findByRole('dialog', { name: 'Run details and perspectives' });
}

const nav = () => screen.getByRole('navigation', { name: 'Review perspectives' });

describe('ReviewBoardPage before a board exists', () => {
  it('shows queued and preparing reviews without loading a second board', async () => {
    const c = client(() => board('unused'));
    const graph = deferred<PrReview>();
    vi.mocked(c.getPrReview).mockReturnValue(graph.promise);
    reviewBoardRunStore.enqueueBulk(['q-1', 'q-2', 'q-3', 'q-4'], c);
    const queued = renderPage(c, 'q-4');
    expect(await screen.findByRole('status')).toHaveTextContent('Queued for review');
    queued.unmount();
    renderPage(c, 'q-1');
    expect(await screen.findByRole('status')).toHaveTextContent('Rebuilding the change graph…');
    expect(c.getReviewBoard).not.toHaveBeenCalled();
  });

  it('retries loading a board that failed without deferred preparation', async () => {
    const value = board('missing-board');
    const c = client(value);
    vi.mocked(c.getReviewBoard).mockRejectedValueOnce(new Error('Board offline'));
    vi.mocked(c.getPrReview).mockRejectedValueOnce(new Error('No PR review'));
    renderPage(c, value.featureId);
    fireEvent.click(await screen.findByRole('button', { name: /Retry loading board/ }));
    expect(await screen.findByRole('heading', { name: /Review Board/ })).toBeInTheDocument();
  });

  it('reloads the board once a deferred import is prepared', async () => {
    const value = board('deferred-board');
    const c = client(value);
    vi.mocked(c.getReviewBoard).mockRejectedValueOnce(new Error('Evidence is not ready'));
    vi.mocked(c.getPrReview).mockResolvedValueOnce({ ...prReview(value.featureId), analysisDeferred: true });
    c.preparePrReview = vi.fn().mockResolvedValue(prReview(value.featureId));
    renderPage(c, value.featureId);
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare review' }));
    expect(await screen.findByRole('heading', { name: /Review Board/ })).toBeInTheDocument();
  });
});

describe('ReviewBoardPage review console', () => {
  it('ignores a second activation, stale owners and reports opaque failures', async () => {
    const value = board('console-a');
    const c = client(value);
    const bootstrap = deferred<Awaited<ReturnType<ApiClient['getProviderBootstrap']>>>();
    c.getProviderBootstrap = vi.fn().mockReturnValueOnce(bootstrap.promise);
    c.getReviewConsoleContext = vi.fn();
    const open = vi.fn();
    const view = renderPage(c, value.featureId, open);
    const button = await screen.findByRole('button', { name: 'Open console beside review' });
    act(() => { button.click(); button.click(); });
    expect(c.getProviderBootstrap).toHaveBeenCalledOnce();
    view.rerender(<ApiProvider value={c}><ReviewBoardPage featureId="console-b" onOpenSessionBeside={open} /></ApiProvider>);
    await act(async () => bootstrap.resolve({ defaultProvider: 'claude', providers: [{ id: 'claude', installed: true }] } as never));
    expect(c.getReviewConsoleContext).not.toHaveBeenCalled();

    const context = deferred<unknown>();
    vi.mocked(c.getProviderBootstrap).mockResolvedValue({ defaultProvider: 'claude', providers: [{ id: 'claude', installed: true }] } as never);
    vi.mocked(c.getReviewConsoleContext).mockReturnValueOnce(context.promise as never);
    view.rerender(<ApiProvider value={c}><ReviewBoardPage featureId="console-a" onOpenSessionBeside={open} /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Open console beside review' }));
    await waitFor(() => expect(c.getReviewConsoleContext).toHaveBeenCalledOnce());
    view.rerender(<ApiProvider value={c}><ReviewBoardPage featureId="console-b" onOpenSessionBeside={open} /></ApiProvider>);
    c.createTerminalSession = vi.fn();
    await act(async () => context.resolve({}));
    expect(c.createTerminalSession).not.toHaveBeenCalled();

    vi.mocked(c.getReviewConsoleContext).mockRejectedValueOnce('context unavailable');
    view.rerender(<ApiProvider value={c}><ReviewBoardPage featureId="console-a" onOpenSessionBeside={open} /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Open console beside review' }));
    expect(await screen.findByText('context unavailable')).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('ReviewBoardPage details for a legacy board', () => {
  function legacyBoard(featureId: string) {
    const high = finding('sec-high', { severity: 'high', title: 'Leaky handler',
      evidence: [{ source: 'src/a.ts:3', reason: 'Handler leaks', confidence: 1, direct: true,
        location: { path: 'src/a.ts', line: 3, side: 'RIGHT' } }] });
    const suggestion = finding('sec-suggest', { severity: 'suggestion', title: 'Rename helper',
      evidence: [{ source: 'general prose', reason: 'style', confidence: 1, direct: true }] });
    const value = board(featureId, [
      perspective('security', { findings: [high, suggestion] }),
      perspective('business', { source: 'detected' }),
      perspective('architecture'),
      perspective('testing'),
    ], {
      model: { ...board('x').model, evidence: [
        { source: 'src/a.ts', reason: 'Config entry', confidence: 1, direct: true },
        { source: 'change graph', reason: 'Graph wide', confidence: 1, direct: true },
      ] } as ReviewBoard['model'],
      businessMatrix: [{ requirement: { id: 'req', text: 'Keep data', source: 'doc', fingerprint: 'f', priority: 1 },
        assessment: 'violated', explanation: 'Breaks', evidence: [{ source: 'src/a.ts', reason: 'cited', confidence: 1, direct: true }],
        findingIds: ['sec-high', 'ghost'] }] as unknown as ReviewBoard['businessMatrix'],
    });
    return { value, high, suggestion };
  }

  it('inspects legacy perspectives, evidence links, diffs and local dismissals', async () => {
    const { value, high } = legacyBoard('legacy-details');
    const c = client(value, [node('src/a.ts')]);
    const security = value.perspectives[0];
    await runStream(value.featureId, c, [
      { type: 'analyzed', analysis: analysis(security, {
        rationale: [{ label: 'Problem code', detail: 'leak()' }, { label: 'Flow diagram', detail: 'A -> B' }, { label: 'Why', detail: 'Because' }],
        checks: [{ item: 'Handlers', finding: 'Leak found', status: 'concern' }],
      }) as never },
      { type: 'analyzed', analysis: analysis(value.perspectives[2], { skipped: true, skipReason: null }) as never },
      { type: 'failed', perspectiveId: 'business', error: 'invalid JSON from provider' },
    ]);
    renderPage(c, value.featureId);
    const details = await openDetails();
    expect(within(details).getByText(/no deployment model/)).toBeInTheDocument();
    expect(within(details).getByText('Vite')).toBeInTheDocument();
    expect(within(details).getByRole('button', { name: 'Reset' })).toHaveAttribute('title', 'Reset');

    fireEvent.click(within(details).getByRole('button', { name: 'Expand perspectives list' }));
    fireEvent.click(within(details).getByRole('button', { name: 'Restore layout' }));
    fireEvent.click(within(details).getByRole('button', { name: 'Expand detail panel' }));
    fireEvent.click(within(details).getByRole('button', { name: 'Restore layout' }));

    expect(within(details).getByText('leak()')).toBeInTheDocument();
    expect(within(details).getByText('A -> B')).toBeInTheDocument();
    expect(within(details).getByLabelText('Concern raised')).toBeInTheDocument();
    expect(within(details).getAllByText('Problem').length).toBeGreaterThan(0);

    fireEvent.click(within(details).getByRole('button', { name: 'src/a.ts' }));
    expect(await screen.findByRole('dialog', { name: 'Diff for src/a.ts' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Diff for src/a.ts' })).not.toBeInTheDocument());

    let reopened = await openDetails();
    fireEvent.click(within(reopened).getByRole('button', { name: 'change graph' }));
    expect(await within(await screen.findByRole('dialog', { name: 'Run details and perspectives' })).findByText('Code flow')).toBeInTheDocument();

    reopened = screen.getByRole('dialog', { name: 'Run details and perspectives' });
    fireEvent.click(within(nav()).getByRole('button', { name: /Architecture/ }));
    expect(within(reopened).getByText('Skipped by the AI reviewer.')).toBeInTheDocument();
    expect(within(reopened).getByText(/judged not applicable/)).toBeInTheDocument();
    fireEvent.click(within(reopened).getByText('Code flow'));
    expect(within(reopened).getByText('Change graph')).toBeInTheDocument();

    fireEvent.click(within(nav()).getByRole('button', { name: /Business/ }));
    expect(within(reopened).getByText('Detected')).toBeInTheDocument();
    expect(within(reopened).getByText('invalid JSON from provider')).toBeInTheDocument();
    fireEvent.click(within(reopened).getByRole('button', { name: 'Inspect finding ghost' }));
    fireEvent.click(within(reopened).getByRole('button', { name: 'Inspect finding sec-high' }));
    expect(await screen.findByRole('dialog', { name: `Diff for ${high.title}` })).toBeInTheDocument();
    expect(screen.getByText('Diff src/a.ts @3')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog', { name: `Diff for ${high.title}` }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Diff for/ })).not.toBeInTheDocument());

    reopened = await openDetails();
    fireEvent.click(within(nav()).getByRole('button', { name: /Business/ }));
    fireEvent.click(within(reopened).getAllByRole('button', { name: 'src/a.ts' })[0]);
    expect(await screen.findByRole('dialog', { name: 'Diff for src/a.ts' })).toBeInTheDocument();
  }, 15_000);

  it('dismisses, reopens, opens diffs and comments on legacy findings', async () => {
    const { value, high, suggestion } = legacyBoard('legacy-findings');
    const c = client(value, [node('src/a.ts')]);
    c.addPrReviewComment = vi.fn().mockRejectedValue(new Error('Network down'));
    renderPage(c, value.featureId);
    let details = await openDetails();
    fireEvent.click(within(nav()).getByRole('button', { name: /Security/ }));
    const suggestionItem = within(details).getByText(suggestion.title).closest('li')!;
    expect(within(suggestionItem).queryByRole('button', { name: /Open diff/ })).not.toBeInTheDocument();
    fireEvent.click(within(suggestionItem).getByRole('button', { name: /Dismiss/ }));
    const dismiss = await screen.findByRole('dialog', { name: 'Dismiss comment' });
    fireEvent.change(within(dismiss).getByLabelText('Dismissal reason'), { target: { value: 'Style only' } });
    fireEvent.click(within(dismiss).getByRole('button', { name: 'Dismiss with reason' }));
    expect(reviewBoardRunStore.getState(value.featureId).resolutions[suggestion.id]).toBe('ignored');

    details = await openDetails();
    fireEvent.click(within(nav()).getByRole('button', { name: /Security/ }));
    expect(within(details).getByText('· 2 total', { exact: false })).toBeInTheDocument();
    const ignored = within(details).getByText(suggestion.title).closest('li')!;
    expect(within(ignored).getByText('Ignored')).toBeInTheDocument();
    fireEvent.click(within(ignored).getByRole('button', { name: /Reopen/ }));
    expect(reviewBoardRunStore.getState(value.featureId).resolutions[suggestion.id]).toBeUndefined();

    reviewBoardRunStore.setFindingPublication(value.featureId, high.id, 'uncertain');
    reviewBoardRunStore.setFindingPublication(value.featureId, suggestion.id, 'posted');
    expect(await within(details).findByText('Publication uncertain — check the PR')).toBeInTheDocument();
    expect(within(details).getAllByText('Posted · still requires review').length).toBeGreaterThan(0);
    const highItem = within(details).getByText(high.title).closest('li')!;
    fireEvent.click(within(highItem).getByRole('button', { name: /Open diff/ }));
    expect(await screen.findByRole('dialog', { name: `Diff for ${high.title}` })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    details = await openDetails();
    fireEvent.click(within(nav()).getByRole('button', { name: /Security/ }));
    await waitFor(() => expect(within(details).getAllByRole('button', { name: /Leave a comment/ })[0]).toBeEnabled());
    fireEvent.click(within(within(details).getByText(high.title).closest('li')!).getByRole('button', { name: /Leave a comment/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave a comment' });
    expect(within(dialog).getByText('Previous publication is uncertain. Check the PR before retrying.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Leave a comment' })).not.toBeInTheDocument());
  });

  it('records an uncertain publication when a legacy comment fails ambiguously', async () => {
    const { value, high } = legacyBoard('legacy-uncertain');
    const c = client(value, [node('src/a.ts')]);
    c.addPrReviewComment = vi.fn().mockRejectedValue(new Error('Network down'));
    renderPage(c, value.featureId);
    const action = (await screen.findAllByRole('button', { name: 'Leave a comment' }))[0];
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    const dialog = await screen.findByRole('dialog', { name: 'Leave a comment' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave comment' }));
    await within(dialog).findByText('Network down');
    expect(reviewBoardRunStore.getState(value.featureId).publications[high.id]).toBe('uncertain');
  });

  it('resolves evidence paths against the change graph, including missing graphs and suffix matches', async () => {
    const mixed = finding('mixed', { title: 'Mixed evidence', evidence: [
      { source: 'general prose', reason: 'context', confidence: 1, direct: true },
      { source: 'a.ts', reason: 'suffix', confidence: 1, direct: true, location: { path: 'a.ts', line: 9, side: 'LEFT' } },
      { source: 'src/missing.ts', reason: 'absent', confidence: 1, direct: true },
    ] });
    const value = board('graph-paths', [perspective('security', { findings: [mixed] })], {
      model: { ...board('x').model, evidence: [
        { source: 'src/missing.ts', reason: 'absent', confidence: 1, direct: true },
        { source: 'change graph', reason: 'whole change', confidence: 1, direct: true },
      ] } as ReviewBoard['model'],
    });
    const c = client(value, [node('src/a.ts')]);
    vi.mocked(c.getPrReview).mockRejectedValueOnce('graph offline');
    renderPage(c, value.featureId);
    let details = await openDetails();
    fireEvent.click(within(details).getByRole('button', { name: 'change graph' }));
    expect(await screen.findByRole('dialog', { name: 'Diff for Change graph' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));
    details = await openDetails();
    fireEvent.click(within(details).getAllByRole('button', { name: 'src/missing.ts' })[0]);
    expect(await screen.findByRole('dialog', { name: 'Diff for src/missing.ts' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    fireEvent.click(screen.getByRole('button', { name: 'View changed files and comment' }));
    const all = await screen.findByRole('dialog', { name: 'Diff for Changed files' });
    expect(within(all).getByRole('alert')).toHaveTextContent('Could not load changed files.');
    fireEvent.click(within(all).getByRole('button', { name: /Retry loading files/ }));
    expect(await within(all).findByText('Diff src/a.ts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    details = await openDetails();
    fireEvent.click(within(within(details).getByText('Mixed evidence').closest('li')!).getByRole('button', { name: /Open diff/ }));
    const diff = await screen.findByRole('dialog', { name: 'Diff for Mixed evidence' });
    expect(within(diff).getByText('Diff src/a.ts')).toBeInTheDocument();
  });
});

describe('ReviewBoardPage conversations and live progress', () => {
  it('chats about the whole review and explains agent failures', async () => {
    const value = board('agent-whole', []);
    const c = client(value);
    vi.mocked(c.chatReviewBoard)
      .mockResolvedValueOnce({ answer: 'Whole review looks fine.' } as never)
      .mockRejectedValueOnce(new ApiError(429, 'Rate limited'))
      .mockRejectedValueOnce(new Error('socket closed'));
    renderPage(c, value.featureId);
    const details = await openDetails();
    fireEvent.click(within(details).getByRole('button', { name: 'Ask about this perspective' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review agent' });
    expect(within(dialog).getByText('#7 · Whole review')).toBeInTheDocument();
    const input = within(dialog).getByLabelText('Message the review agent');
    fireEvent.submit(input.closest('form')!);
    expect(c.chatReviewBoard).not.toHaveBeenCalled();
    const send = async (text: string) => {
      fireEvent.change(input, { target: { value: text } });
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send message' })); });
    };
    await send('Summarise');
    expect(c.chatReviewBoard).toHaveBeenLastCalledWith(value.featureId, null, [{ role: 'user', content: 'Summarise' }], null);
    expect(within(dialog).getByText('Whole review looks fine.')).toBeInTheDocument();
    await send('Again');
    expect(within(dialog).getByText('Rate limited')).toBeInTheDocument();
    await send('Once more');
    expect(within(dialog).getByText('The review agent is unavailable.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Review agent' })).not.toBeInTheDocument());
  });

  it('applies a rating change proposed by the review agent', async () => {
    const value = board('agent-rating');
    const c = client(value);
    await runStream(value.featureId, c, [{ type: 'analyzed', analysis: analysis(value.perspectives[0]) as never }]);
    vi.mocked(c.chatReviewBoard).mockResolvedValueOnce({ answer: 'Convinced.', ratingChange: {
      perspectiveId: 'security', status: 'warning', risk: 'medium', summary: 'Rechecked', rationale: [], justification: 'New proof',
    } } as never);
    renderPage(c, value.featureId);
    fireEvent.click(within(await openDetails()).getByRole('button', { name: 'Ask about this perspective' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review agent' });
    fireEvent.change(within(dialog).getByLabelText('Message the review agent'), { target: { value: 'Reconsider' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send message' })); });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Review agent' })).not.toBeInTheDocument());
    const details = await openDetails();
    expect(within(details).getByText('Rating updated by the review agent')).toBeInTheDocument();
    expect(within(details).getByText('New proof')).toBeInTheDocument();
  });

  it('shows queued and analysing perspectives with live activity, then stops and resets', async () => {
    const value = board('live-progress', [perspective('security'), perspective('testing'), perspective('docs')]);
    const c = client(value);
    c.cancelReviewBoard = vi.fn().mockRejectedValueOnce('nope');
    mockLive.reviewBoardActivity[reviewBoardActivityKey(value.featureId, 'security')] = { lines: ['Reading src/a.ts'] };
    const end = deferred<void>();
    vi.mocked(c.analyzeReviewBoardPerspectives).mockImplementationOnce(async (_id, emit) => {
      emit({ type: 'analyzing', perspectiveId: 'security' });
      await end.promise;
    });
    const running = reviewBoardRunStore.analyze(value.featureId, c, { waitForGraph: false });
    renderPage(c, value.featureId);
    expect(await screen.findByText('Reviewing 1 of 3 perspectives.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss progress message' }));
    expect(screen.queryByText('Reviewing 1 of 3 perspectives.')).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel review' })); });
    expect(await screen.findByText('Could not cancel review.')).toBeInTheDocument();

    const details = await openDetails();
    expect(within(nav()).getByRole('status', { name: 'Analyzing' })).toBeInTheDocument();
    expect(within(details).getByText('AI reviewing…')).toBeInTheDocument();
    expect(within(details).getByText('Reading src/a.ts')).toBeInTheDocument();
    expect(within(details).getByText('Looking for evidence-backed findings for this perspective…')).toBeInTheDocument();
    fireEvent.click(within(nav()).getByRole('button', { name: /Testing/ }));
    expect(within(details).getByText('Queued for review.')).toBeInTheDocument();
    expect(within(details).getByText('Queued — the reviewer will analyse this perspective shortly.')).toBeInTheDocument();
    fireEvent.click(within(details).getByRole('button', { name: 'Stop & reset' }));
    end.resolve();
    await running;
    delete mockLive.reviewBoardActivity[reviewBoardActivityKey(value.featureId, 'security')];
  });

  it('shows a self-healing retry for a single perspective', async () => {
    const value = board('retrying-one');
    const c = client(value);
    const second = deferred<never>();
    vi.mocked(c.analyzeReviewBoardPerspective)
      .mockRejectedValueOnce(new Error('transient'))
      .mockReturnValueOnce(second.promise);
    renderPage(c, value.featureId);
    await screen.findByRole('button', { name: 'Run details and perspectives' });
    const run = reviewBoardRunStore.analyzeOne(value.featureId, 'security', c);
    const details = await openDetails();
    expect(await within(details).findByText('Retrying (2/3)…', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(within(details).getByText('Retrying after a transient failure…')).toBeInTheDocument();
    expect(within(nav()).getByRole('status', { name: 'Retrying' })).toBeInTheDocument();
    second.resolve(analysis(value.perspectives[0]) as never);
    await act(async () => { await run; });
  });
});


function runOf(value: ReviewBoard, overrides: Record<string, unknown> = {}): ReviewBoard['run'] {
  return {
    id: 'run-1', revision: 2, status: 'completed', options: { model: 'auto' }, providerId: 'cli', model: 'auto',
    perspectiveIds: value.perspectives.map((p) => p.id), headSha: 'sha-a', graphGeneratedAt: 'graph',
    startedAt: '2026-01-01', failures: {},
    context: { fingerprint: 'ctx', skills: [], businessRequirements: 'Rules', evidence: '', warnings: [] },
    ...overrides,
  } as ReviewBoard['run'];
}

describe('ReviewBoardPage run-backed reviews', () => {
  it('explains a cancelled run, its failures, saved dispositions and publication recovery', async () => {
    const f1 = finding('f1');
    const f2 = finding('f2', { severity: 'high' });
    const f3 = finding('f3', { severity: 'suggestion' });
    const value = board('run-cancelled', [perspective('security', { findings: [f1, f2, f3] }), perspective('testing'), perspective('docs')]);
    value.run = runOf(value, {
      status: 'cancelled', finishedAt: '2026-01-02',
      failures: { security: 'invalid JSON from provider', ghost: 'citation location mismatch', testing: 'boom' },
    });
    value.uniqueFindings = [
      { id: 'g1', finding: f1, observations: [f1], perspectiveIds: ['security'], skillIds: [], disposition: 'fix-verified' },
      { id: 'g2', finding: finding('gx', { severity: 'high' }), observations: [f2], perspectiveIds: ['security'], skillIds: [], disposition: 'dismissed' },
      { id: 'g3', finding: f3, observations: [f3], perspectiveIds: ['security'], skillIds: [] },
    ];
    const c = client(value);
    const record: ReviewPublication = { key: 'k', status: 'uncertain', startedAt: 't', input: {
      body: 'b', expectedRunId: 'run-1', publicationKey: `${JSON.stringify(['run-1', 'g3']).slice(0, -1)},"fp"]`,
    } } as ReviewPublication;
    c.getReviewBoardPublications = vi.fn().mockResolvedValue([record]);
    c.configureReviewBoard = vi.fn().mockResolvedValue(value);
    vi.mocked(c.pullLatestPrReview).mockResolvedValue(prReview(value.featureId));
    renderPage(c, value.featureId);
    expect(await screen.findByText('Review cancelled')).toBeInTheDocument();
    expect(await screen.findByText('Publication uncertain — check the PR before retrying')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review publication recovery' }));
    const recovery = await screen.findByRole('dialog', { name: 'Publication recovery' });
    fireEvent.click(within(recovery).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Publication recovery' })).not.toBeInTheDocument());

    const details = await openDetails();
    expect(within(details).getByRole('heading', { name: 'Review cancelled' })).toBeInTheDocument();
    expect(within(details).getByText(/0 of 3 perspectives returned results/)).toBeInTheDocument();
    expect(within(details).getByText('No readable review response')).toBeInTheDocument();
    expect(within(details).getByText('Response could not be matched to the captured evidence')).toBeInTheDocument();
    expect(within(details).getByText('Analysis could not complete')).toBeInTheDocument();
    expect(within(details).getByText(/provider-selected; actual model may vary/)).toBeInTheDocument();
    expect(within(details).getByText(/finished: 2026-01-02/)).toBeInTheDocument();
    fireEvent.click(within(details).getByRole('button', { name: /ghost/ }));
    fireEvent.click(within(details).getByText('Analysis could not complete').closest('button')!);
    const monitoring = within(details).getByText('Review monitoring').closest('details')!;
    monitoring.open = true;
    fireEvent(monitoring, new Event('toggle'));
    expect(await within(details).findByText('Operation insights')).toBeInTheDocument();

    fireEvent.click(within(nav()).getByRole('button', { name: /Security/ }));
    const item = (title: string) => within(details).getByText(title).closest('li')!;
    expect(within(item(f1.title)).getByText('Resolved')).toBeInTheDocument();
    expect(within(item(f2.title)).getByText('Ignored')).toBeInTheDocument();
    expect(within(item(f2.title)).queryByRole('button', { name: /Reopen/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(item(f3.title)).getByRole('button', { name: /Leave a comment/ })).toBeEnabled());
    fireEvent.click(within(item(f3.title)).getByRole('button', { name: /Leave a comment/ }));
    const comment = await screen.findByRole('dialog', { name: 'Leave a comment' });
    expect(within(comment).getByText('Publication uncertain. This status does not fix or dismiss the finding.')).toBeInTheDocument();
    fireEvent.click(within(comment).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Leave a comment' })).not.toBeInTheDocument());

    const retry = () => screen.getByRole('button', { name: 'Retry incomplete review' });
    fireEvent.click(retry());
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Start Review' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start Review' })).not.toBeInTheDocument());
    fireEvent.click(retry());
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start Review' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start Review' })).not.toBeInTheDocument());
    fireEvent.click(retry());
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start Review' })).getByRole('button', { name: /Take latest/ }));
    await waitFor(() => expect(c.configureReviewBoard).toHaveBeenCalledWith(value.featureId, { model: 'auto' }));
    expect(c.pullLatestPrReview).toHaveBeenCalled();
  });

  it('marks run-bound code-flow concerns and explains missing or loading graphs', async () => {
    const value = board('flow-run', [perspective('architecture')]);
    value.run = runOf(value);
    const c = client(value, [node('src/a.ts')]);
    vi.mocked(c.getPrReview).mockImplementation(async (id: string) => {
      const review = prReview(id, [node('src/a.ts')]);
      return { ...review, changeGraph: { ...review.changeGraph, generatedAt: 'graph' } };
    });
    const first = renderPage(c, value.featureId);
    let details = await openDetails();
    fireEvent.click(within(details).getByText('Code flow', { selector: 'summary' }));
    expect(await within(details).findByText('Change graph')).toBeInTheDocument();
    first.unmount();

    const empty = board('flow-empty', [perspective('architecture')]);
    const view = renderPage(client(empty), empty.featureId);
    details = await openDetails();
    fireEvent.click(within(details).getByText('Code flow', { selector: 'summary' }));
    expect(await within(details).findByText(/No code-flow graph yet/)).toBeInTheDocument();
    view.unmount();

    const loading = board('flow-loading', [perspective('architecture')]);
    const pending = client(loading);
    vi.mocked(pending.getPrReview).mockReturnValue(new Promise(() => {}));
    renderPage(pending, loading.featureId);
    details = await openDetails();
    fireEvent.click(within(details).getByText('Code flow', { selector: 'summary' }));
    expect(within(details).getByText('Loading the code-flow graph…')).toBeInTheDocument();
  });

  it('flags the PR-level publication status and retries unavailable publication history', async () => {
    const onlyGroup = finding('only-group', { title: 'Grouped only' });
    const value = board('run-groups', [perspective('security')]);
    value.run = runOf(value);
    value.uniqueFindings = [{ id: 'g', finding: onlyGroup, observations: [], perspectiveIds: ['security'], skillIds: [] }];
    const c = client(value);
    c.getReviewBoardPublications = vi.fn().mockRejectedValueOnce(new Error('history down')).mockResolvedValue([]);
    renderPage(c, value.featureId);
    fireEvent.click(await screen.findByRole('button', { name: /Retry publication history/ }));
    await waitFor(() => expect(c.getReviewBoardPublications).toHaveBeenCalledTimes(2));
    const action = await screen.findByRole('button', { name: 'Leave a comment' });
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    const dialog = await screen.findByRole('dialog', { name: 'Leave a comment' });
    expect(within(dialog).queryByText(/review changed or is running/)).not.toBeInTheDocument();
  });
});

describe('ReviewBoardPage approvals', () => {
  async function completed(featureId: string) {
    const value = board(featureId, [perspective('security', { findings: [finding(`${featureId}-s`, { severity: 'suggestion' })] })]);
    const c = client(value);
    await runStream(featureId, c, [{ type: 'analyzed', analysis: analysis(value.perspectives[0]) as never }]);
    return { value, c };
  }

  it('confirms once, keeps open suggestions visible and ignores a superseded approval', async () => {
    const { value, c } = await completed('approve-once');
    const approval = deferred<never>();
    c.approvePrReview = vi.fn().mockReturnValue(approval.promise);
    const view = renderPage(c, value.featureId);
    const approve = await screen.findByRole('button', { name: 'Approve PR' });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
    expect(screen.getByText('1 non-blocking finding(s) remain open.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(approve);
    const submit = screen.getByRole('button', { name: 'Submit approval' });
    act(() => { submit.click(); submit.click(); });
    expect(c.approvePrReview).toHaveBeenCalledOnce();
    view.rerender(<ApiProvider value={c}><ReviewBoardPage featureId="approve-elsewhere" /></ApiProvider>);
    await act(async () => approval.resolve({ approved: true, state: 'approved' } as never));
  });

  it('shows opaque approval failures', async () => {
    const { value, c } = await completed('approve-opaque');
    c.approvePrReview = vi.fn().mockRejectedValue('provider said no');
    renderPage(c, value.featureId);
    const approve = await screen.findByRole('button', { name: 'Approve PR' });
    await waitFor(() => expect(approve).toBeEnabled());
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole('button', { name: 'Submit approval' }));
    expect(await screen.findByText('provider said no')).toBeInTheDocument();
  });
});

describe('ReviewBoardPage actions', () => {
  it('saves review settings, dismisses preparation errors and starts a first review', async () => {
    const value = board('actions');
    const c = client(value);
    c.configureReviewBoard = vi.fn().mockResolvedValue(value);
    renderPage(c, value.featureId);
    const settings = await screen.findByRole('button', { name: 'Review options' });
    fireEvent.click(settings);
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Review options' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Review options' })).not.toBeInTheDocument());
    fireEvent.click(settings);
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Review options' })).getByRole('button', { name: 'Save review options' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Review options' })).not.toBeInTheDocument());
    expect(c.configureReviewBoard).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Start Review' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start Review' })).getByRole('button', { name: /Analyze current/ }));
    await waitFor(() => expect(c.analyzeReviewBoardPerspectives).toHaveBeenCalledOnce());

    vi.mocked(c.getPrReview).mockResolvedValueOnce({ ...prReview(value.featureId), changeGraph: {
      ...prReview(value.featureId).changeGraph, status: 'failed', failure: { message: 'Graph build failed', failedAt: '' } } });
    await act(async () => { await reviewBoardRunStore.analyze(value.featureId, c); });
    expect(await screen.findByText('Graph build failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/ }));
    expect(screen.queryByText('Graph build failed')).not.toBeInTheDocument();
  });

  it('reports a failed start and shows queued and preparation-only states', async () => {
    const value = board('start-fails');
    const c = client(value);
    renderPage(c, value.featureId);
    const start = await screen.findByRole('button', { name: 'Start Review' });
    const analyze = vi.spyOn(reviewBoardRunStore, 'analyze').mockRejectedValueOnce('boom');
    fireEvent.click(start);
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start Review' })).getByRole('button', { name: /Analyze current/ }));
    expect(await screen.findByText('Could not start review.')).toBeInTheDocument();
    analyze.mockRestore();

    const blockers = client(() => board('blocker'));
    vi.mocked(blockers.getPrReview).mockReturnValue(new Promise(() => {}));
    reviewBoardRunStore.enqueueBulk(['qa-1', 'qa-2', 'qa-3', value.featureId], blockers);
    expect(await screen.findByText('Queued · Start now', { selector: '.rb-act-label' })).toBeInTheDocument();
    const startNow = screen.getByRole('button', { name: 'Start queued review now' });
    expect(startNow).toBeEnabled();
    const queuedAnalyze = vi.spyOn(reviewBoardRunStore, 'analyze').mockResolvedValueOnce();
    fireEvent.click(startNow);
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start Review' })).getByRole('button', { name: /Analyze current/ }));
    await waitFor(() => expect(queuedAnalyze).toHaveBeenCalledWith(value.featureId, expect.anything(), expect.anything()));
    queuedAnalyze.mockRestore();

    const prepOnly = client(board('prep-only'));
    vi.mocked(prepOnly.getPrReview).mockResolvedValue({ ...prReview('prep-only'), changeGraph: {
      ...prReview('prep-only').changeGraph, status: 'failed', failure: { message: 'No evidence yet', failedAt: '' } } });
    await reviewBoardRunStore.analyze('prep-only', prepOnly);
    renderPage(prepOnly, 'prep-only');
    expect(await screen.findAllByText('No evidence yet')).not.toHaveLength(0);
  });

  it('skips refreshes while hidden and treats not-applicable skipped perspectives as complete', async () => {
    const value = board('hidden-refresh', [perspective('security')], {
      analyses: { security: { ...analysis(perspective('security'), { skipped: true, skipReason: 'n/a' }), assessment: 'not-applicable' } } as never,
    });
    const c = client(value);
    renderPage(c, value.featureId);
    expect(await screen.findByText('Review complete')).toBeInTheDocument();
    const calls = vi.mocked(c.getReviewBoard).mock.calls.length;
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(c.getReviewBoard).toHaveBeenCalledTimes(calls);
    visibility.mockRestore();
  });
});

describe('ReviewBoardPage overview hand-offs', () => {
  it('opens details, evidence, diffs, comments and dispositions from the overview', async () => {
    const located = finding('located', { title: 'Located finding', evidence: [
      { source: 'src/a.ts', reason: 'cited', confidence: 1, direct: true, location: { path: 'src/a.ts', line: 3, side: 'RIGHT' } },
    ] });
    const value = board('overview-handoffs', [perspective('security', { findings: [located] }), perspective('business')], {
      problem: 'Problem text.', solution: 'Solution text.',
      businessMatrix: [{ requirement: { id: 'req', text: 'Rule', source: 'doc', fingerprint: 'f', priority: 1 },
        assessment: 'violated', explanation: '', findingIds: [],
        evidence: [
          { source: 'prose evidence', reason: 'located', confidence: 1, direct: true, location: { path: 'src/a.ts', line: 3, side: 'RIGHT' } },
          { source: 'unlocated prose', reason: 'none', confidence: 1, direct: true },
        ] }] as unknown as ReviewBoard['businessMatrix'],
    });
    const c = client(value, [node('src/a.ts')]);
    vi.mocked(c.getPrReview).mockImplementation(async (id: string) => {
      const review = prReview(id, [node('src/a.ts')]);
      return { ...review, changeGraph: { ...review.changeGraph, status: 'generating' } };
    });
    c.addPrReviewComment = vi.fn();
    renderPage(c, value.featureId);

    fireEvent.click(await screen.findByRole('button', { name: 'Filter review comments' }));
    fireEvent.click(screen.getByText('More filters and review insights'));
    fireEvent.click(screen.getByRole('button', { name: 'Perspective progress and sign-off' }));
    const details = await screen.findByRole('dialog', { name: 'Run details and perspectives' });
    fireEvent.click(within(nav()).getByRole('button', { name: /Business/ }));
    fireEvent.click(within(details).getByRole('button', { name: 'prose evidence' }));
    expect(await screen.findByRole('dialog', { name: 'Diff for src/a.ts' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    fireEvent.click(screen.getByTitle('Open the diff at this line'));
    expect(await screen.findByRole('dialog', { name: 'Diff for Located finding' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    fireEvent.click(screen.getByRole('button', { name: 'Leave a comment' }));
    const comment = await screen.findByRole('dialog', { name: 'Leave a comment' });
    expect(within(comment).getByText(/doesn.t point at a changed file/)).toBeInTheDocument();
    fireEvent.click(within(comment).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Leave a comment' })).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Review disposition' }));
    const modal = await screen.findByRole('dialog', { name: 'Located finding' });
    fireEvent.change(within(modal).getByLabelText('Disposition reason'), { target: { value: 'Intended' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Dismiss with reason' }));
    expect(reviewBoardRunStore.getState(value.featureId).resolutions.located).toBe('ignored');

    const reopened = await openDetails();
    fireEvent.click(within(nav()).getByRole('button', { name: /Security/ }));
    fireEvent.click(within(within(reopened).getByText('Located finding').closest('li')!).getByRole('button', { name: /Reopen/ }));
    await waitFor(() => expect(within(reopened).getByRole('button', { name: /Leave a comment/ })).toBeEnabled());
    fireEvent.click(within(reopened).getByRole('button', { name: /Leave a comment/ }));
    const detailsComment = await screen.findByRole('dialog', { name: 'Leave a comment' });
    fireEvent.click(within(detailsComment).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Leave a comment' })).not.toBeInTheDocument());

    const again = await openDetails();
    fireEvent.click(within(nav()).getByRole('button', { name: /Security/ }));
    fireEvent.click(within(again).getByRole('button', { name: /Dismiss/ }));
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Dismiss comment' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Dismiss comment' })).not.toBeInTheDocument());
  }, 15_000);

  it('explains that comments need a reviewed commit', async () => {
    const value = board('no-head', [perspective('security', { findings: [finding('nh')] })]);
    value.pull = { ...value.pull, headSha: null };
    renderPage(client(value), value.featureId);
    fireEvent.click(await screen.findByRole('button', { name: 'Leave a comment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave a comment' });
    expect(within(dialog).getByText(/reviewed commit is unknown/)).toBeInTheDocument();
  });
});

describe('ReviewBoardPage remaining hand-offs', () => {
  it('loads business context, follows located evidence and opens legacy monitoring', async () => {
    const value = board('context-load', [perspective('business')], {
      problem: 'Problem text.', solution: 'Solution text.',
      businessMatrix: [{ requirement: { id: 'req', text: 'Rule', source: 'doc', fingerprint: 'f', priority: 1 },
        assessment: 'violated', explanation: '', findingIds: [],
        evidence: [
          { source: 'prose evidence', reason: 'located', confidence: 1, direct: true, location: { path: 'src/a.ts', line: 3, side: 'RIGHT' } },
          { source: 'unlocated prose', reason: 'none', confidence: 1, direct: true },
        ] }] as unknown as ReviewBoard['businessMatrix'],
    });
    const c = client(value, [node('src/a.ts')]);
    c.loadReviewBoardContext = vi.fn().mockResolvedValue(value);
    renderPage(c, value.featureId);

    const problem = await openDetails();
    fireEvent.click(within(problem).getByRole('button', { name: 'Load context with metasession' }));
    await waitFor(() => expect(c.loadReviewBoardContext).toHaveBeenCalledOnce());
    await waitFor(() => expect(within(problem).getByRole('button', { name: 'Load context with metasession' })).toBeEnabled());
    fireEvent.click(within(problem).getByRole('button', { name: 'prose evidence' }));
    expect(await screen.findByRole('dialog', { name: 'Diff for src/a.ts' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    const details = await openDetails();
    fireEvent.click(within(details).getByRole('button', { name: 'unlocated prose' }));
    expect(await screen.findByRole('dialog', { name: 'Diff for Change graph' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close diff' }));

    const again = await openDetails();
    const monitoring = within(again).getByText('Review monitoring').closest('details')!;
    monitoring.open = true;
    fireEvent(monitoring, new Event('toggle'));
    expect(within(again).queryByText('Operation insights')).not.toBeInTheDocument();
    expect(within(again).getByLabelText('Review insight')).toBeInTheDocument();
  });

  it('hides concerns from a code-flow graph captured for another run', async () => {
    const value = board('flow-mismatch', [perspective('architecture')]);
    value.run = runOf(value);
    const c = client(value, [node('src/a.ts')]);
    renderPage(c, value.featureId);
    const details = await openDetails();
    fireEvent.click(within(details).getByText('Code flow', { selector: 'summary' }));
    expect(await within(details).findByText('Change graph')).toBeInTheDocument();
  });

  it('reports start and cancel failures and tracks progress without perspectives', async () => {
    const value = board('empty-running', []);
    const c = client(value);
    c.cancelReviewBoard = vi.fn().mockRejectedValueOnce(new Error('Cancel refused'));
    const end = deferred<void>();
    vi.mocked(c.analyzeReviewBoardPerspectives).mockImplementationOnce(async () => end.promise);
    const running = reviewBoardRunStore.analyze(value.featureId, c, { waitForGraph: false });
    renderPage(c, value.featureId);
    expect(await screen.findByRole('progressbar', { name: 'Review progress' })).toHaveAttribute('aria-valuemax', '1');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel review' })); });
    expect(await screen.findByText('Cancel refused')).toBeInTheDocument();
    end.resolve();
    await act(async () => { await running; });

    const other = board('start-error');
    const failing = client(other);
    renderPage(failing, other.featureId);
    const analyze = vi.spyOn(reviewBoardRunStore, 'analyze').mockRejectedValueOnce(new Error('Start failed'));
    fireEvent.click(await screen.findByRole('button', { name: 'Start Review' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Start Review' })).getByRole('button', { name: /Analyze current/ }));
    expect(await screen.findByText('Start failed')).toBeInTheDocument();
    analyze.mockRestore();
  });
});
