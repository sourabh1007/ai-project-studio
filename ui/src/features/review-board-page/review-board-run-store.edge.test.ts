import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.js';
import type { PerspectiveAnalysis, ReviewBoard, ReviewBoardPerspectiveEvent, ReviewPerspective } from '../../lib/types.js';
import { createReviewBoardRunStore } from './review-board-run-store.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

function perspective(id: string): ReviewPerspective {
  return { id, name: id, why: 'why', source: 'core', status: 'approved', risk: 'low', findings: [] };
}

function board(featureId: string, ids = ['security'], overrides: Partial<ReviewBoard> = {}): ReviewBoard {
  return {
    featureId, repoId: 'r1', worktreePath: 'C:\\repo', baseBranch: 'main', changedFiles: 0,
    pull: { number: 7, title: 'PR', url: 'https://github.com/acme/app/pull/7', headSha: 'sha' },
    model: {
      projectType: 'web', projectTypeConfidence: 1, primaryLanguages: [], secondaryLanguages: [], changedComponents: [],
      changedModules: [], changedRuntimePaths: [], configurationSystems: [], testSignals: [], deploymentModel: 'desktop',
      contracts: [], blastRadiusDimensions: [], confidence: 1, evidence: [],
    },
    perspectives: ids.map(perspective),
    recommendation: 'approve', summary: { open: 0, blocking: 0, warnings: 0, suggestions: 0 },
    reviewUpdatedAt: '2026-01-01T00:01:00.000Z', generatedAt: '2026-01-01T00:02:00.000Z',
    ...overrides,
  };
}

function run(id: string, perspectiveIds = ['security']): ReviewBoard['run'] {
  return { id, revision: 1, status: 'completed', options: {}, providerId: 'cli', model: 'auto', perspectiveIds,
    headSha: 'sha', graphGeneratedAt: 'graph', startedAt: '2026-01-01', failures: {},
    context: { fingerprint: 'context', skills: [], businessRequirements: '', evidence: '', warnings: [] } };
}

function analysis(id: string, overrides: Partial<PerspectiveAnalysis> = {}): PerspectiveAnalysis {
  return { perspectiveId: id, perspective: perspective(id), skipped: false, skipReason: null, summary: 'Reviewed',
    rationale: [], checks: [], ...overrides };
}

function client(value: (id: string) => ReviewBoard = (id) => board(id)) {
  return {
    getReviewBoard: vi.fn(async (id: string) => value(id)),
    getPrReview: vi.fn().mockResolvedValue({ changeGraph: { status: 'ready' } }),
    analyzeReviewBoardPerspective: vi.fn(),
    analyzeReviewBoardPerspectives: vi.fn(async (_id: string, _emit: (event: ReviewBoardPerspectiveEvent) => void, _signal?: AbortSignal) => {}),
    pullLatestPrReview: vi.fn(),
  } as {
    getReviewBoard: ReturnType<typeof vi.fn>;
    getPrReview: ReturnType<typeof vi.fn>;
    analyzeReviewBoardPerspective: ReturnType<typeof vi.fn>;
    analyzeReviewBoardPerspectives: ReturnType<typeof vi.fn>;
    pullLatestPrReview: ReturnType<typeof vi.fn>;
    configureReviewBoard?: ReturnType<typeof vi.fn>;
    getMetaPools?: ReturnType<typeof vi.fn>;
  };
}

describe('review board run store persistence and sign-off', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('tolerates corrupt and unavailable storage', async () => {
    window.localStorage.setItem('rb-signoff:corrupt', '{');
    window.localStorage.setItem('rb-resolutions:corrupt', '{');
    window.localStorage.setItem('rb-finding-metadata:corrupt', '{');
    const store = createReviewBoardRunStore();
    expect(store.getState('corrupt')).toMatchObject({ resolutions: {}, publications: {}, resolutionReasons: {} });
    expect(store.getState('corrupt').signoff.identity).toBeNull();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    store.setFindingResolution('corrupt', 'f1', 'resolved', 'Verified');
    store.setFindingPublication('corrupt', 'f1', 'posted');
    await store.load('corrupt', client());
    expect(store.getState('corrupt')).toMatchObject({
      resolutions: { f1: 'resolved' }, resolutionReasons: { f1: 'Verified' }, publications: { f1: 'posted' },
    });
    expect(store.getState('corrupt').board).not.toBeNull();
  });

  it('refuses sign-off until the reviewed identity is fresh, and can reopen a reviewed PR', async () => {
    const store = createReviewBoardRunStore();
    store.setPerspectiveReviewed('signoff', 'security', true);
    store.markPrReviewed('signoff', ['security']);
    expect(store.getState('signoff').signoff).toMatchObject({ perspectives: {}, prReviewedAt: null });

    await store.load('signoff', client());
    store.setPerspectiveReviewed('signoff', 'security', true);
    store.markPrReviewed('signoff', ['security']);
    expect(store.getState('signoff').signoff.prReviewedAt).not.toBeNull();
    store.clearPrReviewed('signoff');
    expect(store.getState('signoff').signoff.prReviewedAt).toBeNull();
    store.setPerspectiveReviewed('signoff', 'security', false);
    expect(store.getState('signoff').signoff.perspectives.security).toBeFalsy();
  });

  it('clears saved decisions for a new run even when storage removal fails', async () => {
    const store = createReviewBoardRunStore();
    let current = board('new-run', ['security'], { run: run('run-1') });
    const c = client(() => current);
    await store.load('new-run', c);
    store.setFindingResolution('new-run', 'f1', 'ignored', 'Noise');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('locked'); });
    current = board('new-run', ['security'], { run: run('run-2') });
    await store.load('new-run', c);
    expect(store.getState('new-run')).toMatchObject({ resolutions: {}, resolutionReasons: {}, publications: {} });
  });

  it('ignores every update for a removed feature', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    store.remove('gone');
    store.setFindingPublication('gone', 'f1', 'posted');
    await store.load('gone', c);
    await store.refreshLive('gone', c);
    await store.analyze('gone', c);
    await store.analyzeOne('gone', 'security', c);
    await store.retryFailed('gone', c);
    expect(store.getState('gone').publications).toEqual({});
    expect(c.getReviewBoard).not.toHaveBeenCalled();
    expect(c.getPrReview).not.toHaveBeenCalled();
  });

  it('applies agent rating changes only to analysed perspectives', async () => {
    const store = createReviewBoardRunStore();
    const change = { perspectiveId: 'security', status: 'warning' as const, risk: 'medium' as const,
      summary: 'Rechecked', rationale: [], justification: 'New evidence' };
    store.applyRatingChange('rating', change);
    expect(store.getState('rating').board).toBeNull();
    const c = client((id) => board(id, ['security'], { analyses: { security: analysis('security') } }));
    await store.load('rating', c);
    store.applyRatingChange('rating', { ...change, perspectiveId: 'unknown' });
    store.applyRatingChange('rating', change);
    expect(store.getState('rating').progress.security).toMatchObject({
      checked: 'Rechecked', agentAdjustment: { justification: 'New evidence' },
    });
  });
});

describe('review board run store loading', () => {
  it('reports API, opaque and empty load failures', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    c.getReviewBoard
      .mockRejectedValueOnce(new ApiError(503, 'Server down'))
      .mockRejectedValueOnce('opaque')
      .mockRejectedValueOnce(new Error(''));
    await store.load('errors', c);
    expect(store.getState('errors').loadError).toBe('Server down');
    await store.load('errors', c);
    expect(store.getState('errors').loadError).toBe('Failed to load the review board.');
    await store.load('errors', c);
    expect(store.getState('errors').loadError).toBe('Failed to load the review board.');
  });

  it('ignores a failure from a load superseded by a forced reload', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    const slow = deferred<ReviewBoard>();
    c.getReviewBoard.mockReturnValueOnce(slow.promise);
    const first = store.load('superseded', c);
    await store.load('superseded', c, true);
    slow.reject(new Error('stale failure'));
    await first;
    expect(store.getState('superseded').loadError).toBeNull();
  });

  it('restores skipped analyses from a saved legacy board', async () => {
    const store = createReviewBoardRunStore();
    await store.load('skipped', client((id) => board(id, ['security'], {
      analyses: { security: analysis('security', { skipped: true, skipReason: 'Not applicable' }) },
    })));
    expect(store.getState('skipped').progress.security).toMatchObject({ status: 'skipped', skipReason: 'Not applicable' });
  });

  it('refreshes a running legacy board without run revisions', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    const end = deferred<void>();
    const started = deferred<void>();
    c.analyzeReviewBoardPerspectives.mockImplementation(async () => { started.resolve(); await end.promise; });
    const running = store.analyze('legacy-live', c, { waitForGraph: false });
    await started.promise;
    c.getReviewBoard.mockResolvedValueOnce({ ...board('legacy-live'), solution: 'Updated narrative' });
    await store.refreshLive('legacy-live', c);
    expect(store.getState('legacy-live').board?.solution).toBe('Updated narrative');
    end.resolve();
    await running;
  });

  it('skips a queued bulk review that became analysed before its turn', async () => {
    const store = createReviewBoardRunStore();
    const c = client((id) => board(id, ['security'], id === 'four' ? { analyses: { security: analysis('security') } } : {}));
    const streams = new Map<string, ReturnType<typeof deferred<void>>>();
    c.analyzeReviewBoardPerspectives.mockImplementation(async (id: string) => {
      const stream = deferred<void>(); streams.set(id, stream); await stream.promise;
    });
    const saved = deferred<ReviewBoard>();
    c.getReviewBoard.mockReturnValueOnce(saved.promise);
    const loading = store.load('four', c);
    store.enqueueBulk(['one', 'two', 'three', 'four'], c);
    await flush();
    saved.resolve(board('four', ['security'], { analyses: { security: analysis('security') } }));
    await loading;
    expect(store.getState('four')).toMatchObject({ analyzed: true, queued: true });
    streams.get('one')!.resolve();
    await flush();
    expect(streams.has('four')).toBe(false);
    expect(store.getState('four').queued).toBe(false);
    for (const stream of streams.values()) stream.resolve();
    await flush();
  });

  it('clears a lingering preparation error once', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    c.getPrReview.mockResolvedValue({ changeGraph: { status: 'failed' } });
    await store.analyze('prep-error', c);
    expect(store.getState('prep-error').prep.error).toBe('The change graph failed to rebuild.');
    store.clearPrepError('prep-error');
    const cleared = store.getState('prep-error');
    expect(cleared.prep).toEqual({ active: false, message: '', error: null });
    store.clearPrepError('prep-error');
    expect(store.getState('prep-error')).toBe(cleared);
  });
});

describe('review board run store preparation', () => {
  afterEach(() => vi.useRealTimers());

  it('stops quietly when a reset supersedes fetching or checking evidence', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    const pull = deferred<unknown>();
    c.pullLatestPrReview.mockReturnValueOnce(pull.promise);
    const first = store.analyze('stale-pull', c, { takeLatest: true });
    store.reset('stale-pull', c);
    pull.resolve({});
    await first;
    expect(c.getPrReview).not.toHaveBeenCalled();

    const failing = deferred<unknown>();
    c.pullLatestPrReview.mockReturnValueOnce(failing.promise);
    const second = store.analyze('stale-pull', c, { takeLatest: true });
    store.reset('stale-pull', c);
    failing.reject(new Error('late pull failure'));
    await second;
    expect(store.getState('stale-pull').prep.error).toBeNull();

    const graph = deferred<unknown>();
    c.getPrReview.mockReturnValueOnce(graph.promise);
    const third = store.analyze('stale-pull', c);
    await flush();
    store.reset('stale-pull', c);
    graph.resolve({ changeGraph: { status: 'ready' } });
    await third;
    expect(c.analyzeReviewBoardPerspectives).not.toHaveBeenCalled();
  });

  it('reports elapsed rebuild time and times out a change graph that never finishes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const store = createReviewBoardRunStore();
    const c = client();
    c.getPrReview.mockResolvedValue({ changeGraph: { status: 'generating' } });
    const pending = store.analyze('slow-graph', c);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState('slow-graph').prep.message).toBe('Rebuilding the change graph… (0s)');
    vi.setSystemTime(700_000);
    await vi.advanceTimersByTimeAsync(1_500);
    await pending;
    expect(store.getState('slow-graph').prep.error).toBe('Timed out waiting for the change graph to rebuild.');
    expect(c.analyzeReviewBoardPerspectives).not.toHaveBeenCalled();
  });

  it('stops polling the change graph when a reset happens between polls', async () => {
    vi.useFakeTimers();
    const store = createReviewBoardRunStore();
    const c = client();
    c.getPrReview.mockResolvedValue({ changeGraph: { status: 'pending' } });
    const pending = store.analyze('reset-poll', c);
    await vi.advanceTimersByTimeAsync(0);
    store.reset('reset-poll', c);
    await vi.advanceTimersByTimeAsync(1_500);
    await pending;
    expect(c.getPrReview).toHaveBeenCalledOnce();
    expect(c.analyzeReviewBoardPerspectives).not.toHaveBeenCalled();
  });

  it('does not analyse when taking the latest fails for a single perspective or a legacy retry', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    c.pullLatestPrReview.mockRejectedValueOnce(new Error('pull failed'));
    await store.analyzeOne('take-latest', 'security', c, { takeLatest: true });
    expect(store.getState('take-latest').prep.error).toBe('pull failed');
    c.getPrReview.mockResolvedValueOnce({ changeGraph: { status: 'failed', failure: { message: 'graph failed' } } });
    await store.analyzeOne('take-latest', 'security', c);
    expect(store.getState('take-latest').prep.error).toBe('graph failed');
    await store.analyzeOne('take-latest', 'security', c);
    expect(c.analyzeReviewBoardPerspective).not.toHaveBeenCalled();

    await store.load('take-latest', c);
    c.analyzeReviewBoardPerspective.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await store.analyzeOne('take-latest', 'security', c);
    expect(store.getState('take-latest').progress.security.status).toBe('error');
    c.getPrReview.mockResolvedValueOnce({ changeGraph: { status: 'failed', failure: { message: 'still failed' } } });
    await store.retryFailed('take-latest', c);
    expect(store.getState('take-latest').prep.error).toBe('still failed');
    expect(c.analyzeReviewBoardPerspective).toHaveBeenCalledOnce();
  });

  it('abandons a superseded full review at every preparation stage', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    const graph = deferred<unknown>();
    const board1 = deferred<ReviewBoard>();
    c.getPrReview.mockReturnValueOnce(graph.promise);
    const first = store.analyze('supersede', c);
    await flush();
    c.getReviewBoard.mockReturnValueOnce(board1.promise);
    const second = store.analyze('supersede', c, { waitForGraph: false });
    graph.resolve({ changeGraph: { status: 'ready' } });
    await first;
    const third = store.analyze('supersede', c, { waitForGraph: false });
    board1.resolve(board('supersede'));
    await Promise.all([second, third]);
    expect(c.analyzeReviewBoardPerspectives).toHaveBeenCalledOnce();
  });

  it('requires review options support and abandons superseded configuration', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    await store.analyze('fresh', c, { fresh: true, waitForGraph: false });
    expect(store.getState('fresh').prep.error).toBe('Review options are unavailable. Reload the app before rerunning.');

    const configure = deferred<ReviewBoard>();
    c.configureReviewBoard = vi.fn().mockReturnValueOnce(configure.promise);
    const first = store.analyze('fresh', c, { fresh: true, waitForGraph: false, reviewOptions: { model: 'm' } });
    const end = deferred<void>();
    c.analyzeReviewBoardPerspectives.mockImplementationOnce(async () => end.promise);
    const second = store.analyze('fresh', c, { waitForGraph: false });
    configure.resolve(board('fresh'));
    await first;
    expect(c.configureReviewBoard).toHaveBeenCalledWith('fresh', { model: 'm' });

    const failing = deferred<ReviewBoard>();
    c.configureReviewBoard.mockReturnValueOnce(failing.promise);
    const third = store.analyze('fresh', c, { fresh: true, waitForGraph: false });
    store.reset('fresh', c);
    failing.reject(new Error('late configure failure'));
    await third;
    expect(store.getState('fresh').prep.error).toBeNull();
    end.resolve();
    await second;
  });
});

describe('review board run store streaming', () => {
  async function stream(events: ReviewBoardPerspectiveEvent[], value = board('stream', ['security', 'testing'])) {
    const store = createReviewBoardRunStore();
    const c = client(() => value);
    c.analyzeReviewBoardPerspectives.mockImplementation(async (_id: string, emit: (event: ReviewBoardPerspectiveEvent) => void) => {
      for (const event of events) emit(event);
    });
    await store.analyze('stream', c, { waitForGraph: false });
    return store.getState('stream').progress;
  }

  it('explains stream failures that do not belong to a known perspective', async () => {
    expect((await stream([{ type: 'failed', error: '' } as unknown as ReviewBoardPerspectiveEvent])).security.error)
      .toBe('Review could not start. Check change evidence and retry.');
    expect((await stream([{ type: 'analyzing', perspectiveId: 'ghost' }])).testing.error)
      .toBe('Review stream returned an unknown perspective: ghost');
    const withRun = board('stream', ['security', 'testing'], { run: run('current', ['security', 'testing']) });
    expect((await stream([{ type: 'analyzed', analysis: analysis('security', { runId: 'other' }) }], withRun)).security.error)
      .toBe('Review stream returned results for a different run. Reload the latest review.');
  });

  it('keeps one clock across repeated analysing events and explains unnamed perspective failures', async () => {
    const progress = await stream([
      { type: 'analyzing', perspectiveId: 'security' },
      { type: 'analyzing', perspectiveId: 'security' },
      { type: 'failed', perspectiveId: 'security', error: '' },
    ]);
    expect(progress.security.error).toBe('This perspective could not be analysed.');
  });

  it('aborts the previous controller when a new full review starts', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    const signals: AbortSignal[] = [];
    c.analyzeReviewBoardPerspectives.mockImplementation(async (_id: string, _emit: unknown, signal: AbortSignal) => { signals.push(signal); });
    await store.analyze('restart', c, { waitForGraph: false });
    await store.analyze('restart', c, { waitForGraph: false });
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
  });
});

describe('review board run store single and retried perspectives', () => {
  afterEach(() => vi.useRealTimers());

  it('does nothing without a loaded board', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    await store.analyzeOne('empty', 'security', c);
    await store.retryFailed('empty', c, { includeIncomplete: true });
    expect(c.analyzeReviewBoardPerspective).not.toHaveBeenCalled();
  });

  it('retries a single perspective with backoff and records skipped or opaque outcomes', async () => {
    vi.useFakeTimers();
    const store = createReviewBoardRunStore();
    const c = client();
    await store.load('single', c);
    c.analyzeReviewBoardPerspective
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValueOnce(analysis('security', { skipped: true, skipReason: 'No code' }));
    const first = store.analyzeOne('single', 'security', c);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState('single').progress.security.status).toBe('analyzing');
    await vi.advanceTimersByTimeAsync(1_500);
    await first;
    expect(store.getState('single').progress.security).toMatchObject({ status: 'skipped', skipReason: 'No code' });

    c.analyzeReviewBoardPerspective.mockResolvedValueOnce(analysis('security', { summary: 'Rated again' }));
    await store.analyzeOne('single', 'security', c);
    expect(store.getState('single').progress.security).toMatchObject({ status: 'done', checked: 'Rated again' });

    c.analyzeReviewBoardPerspective.mockRejectedValue('opaque');
    const second = store.analyzeOne('single', 'security', c);
    await vi.advanceTimersByTimeAsync(10_000);
    await second;
    expect(store.getState('single').progress.security.error).toBe('This perspective could not be analysed.');
  });

  it('retries failed legacy perspectives with pool-sized concurrency and backoff', async () => {
    vi.useFakeTimers();
    const store = createReviewBoardRunStore();
    const c = client((id) => board(id, ['security', 'testing']));
    c.getMetaPools = vi.fn().mockRejectedValue(new Error('pool status unavailable'));
    await store.load('retry', c);
    c.analyzeReviewBoardPerspective.mockRejectedValue(new Error('first failure'));
    const failing = store.analyzeOne('retry', 'security', c);
    await vi.advanceTimersByTimeAsync(10_000);
    await failing;
    const failingTesting = store.analyzeOne('retry', 'testing', c);
    await vi.advanceTimersByTimeAsync(10_000);
    await failingTesting;
    expect(store.getState('retry').progress.testing.status).toBe('error');

    c.analyzeReviewBoardPerspective.mockReset();
    c.analyzeReviewBoardPerspective
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValueOnce(analysis('security', { skipped: true, skipReason: 'Docs only' }))
      .mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    const retry = store.retryFailed('retry', c);
    await vi.advanceTimersByTimeAsync(10_000);
    await retry;
    expect(c.getMetaPools).toHaveBeenCalled();
    expect(store.getState('retry').progress.security).toMatchObject({ status: 'skipped', skipReason: 'Docs only' });
    expect(store.getState('retry').progress.testing.error).toBe('Review cancelled before this perspective completed.');

    c.analyzeReviewBoardPerspective.mockRejectedValue('opaque');
    const opaque = store.retryFailed('retry', c);
    await vi.advanceTimersByTimeAsync(10_000);
    await opaque;
    expect(store.getState('retry').progress.testing.error).toBe('This perspective could not be analysed.');
  });

  it('ignores retried results and failures that arrive after a reset', async () => {
    const store = createReviewBoardRunStore();
    const c = client();
    await store.load('reset-retry', c);
    c.analyzeReviewBoardPerspective.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await store.analyzeOne('reset-retry', 'security', c);

    const result = deferred<PerspectiveAnalysis>();
    c.analyzeReviewBoardPerspective.mockReturnValueOnce(result.promise);
    const resolved = store.retryFailed('reset-retry', c);
    await flush();
    store.reset('reset-retry', c);
    result.resolve(analysis('security', { summary: 'Late result' }));
    await resolved;
    expect(store.getState('reset-retry').progress.security).toBeUndefined();

    await flush();
    c.analyzeReviewBoardPerspective.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await store.analyzeOne('reset-retry', 'security', c);
    const failure = deferred<PerspectiveAnalysis>();
    c.analyzeReviewBoardPerspective.mockReturnValueOnce(failure.promise);
    const rejected = store.retryFailed('reset-retry', c);
    await flush();
    store.reset('reset-retry', c);
    failure.reject(new Error('late failure'));
    await rejected;
    expect(store.getState('reset-retry').progress.security).toBeUndefined();
  });
});
