import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, inLongRequestLane, type StreamHooks } from '../../lib/api.js';
import { createRequestLane } from '../../lib/request-lane.js';
import type { PerspectiveAnalysis, ReviewBoard, ReviewBoardPerspectiveEvent } from '../../lib/types.js';
import { createReviewBoardRunStore } from './review-board-run-store.js';

type Emit = (event: ReviewBoardPerspectiveEvent) => void;

function runningBoard(featureId: string): ReviewBoard {
  const perspective = { id: 'security', name: 'Security', why: 'why', source: 'core' as const, status: 'approved' as const,
    risk: 'low' as const, findings: [] };
  return {
    featureId, repoId: 'r1', pull: { number: 7, title: 'Harden approvals', url: 'https://github.com/acme/app/pull/7', headSha: 'sha' },
    worktreePath: 'C:\\repo', baseBranch: 'main', changedFiles: 0,
    model: { projectType: 'web', projectTypeConfidence: 1, primaryLanguages: [], secondaryLanguages: [], changedComponents: [],
      changedModules: [], changedRuntimePaths: [], configurationSystems: [], testSignals: [], deploymentModel: 'desktop',
      contracts: [], blastRadiusDimensions: [], confidence: 1, evidence: [] },
    perspectives: [perspective, { ...perspective, id: 'testing', name: 'Testing' }],
    recommendation: 'approve', summary: { open: 0, blocking: 0, warnings: 0, suggestions: 0 },
    reviewUpdatedAt: '2026-01-01T00:01:00.000Z', generatedAt: '2026-01-01T00:02:00.000Z',
    run: { id: 'run-1', revision: 1, status: 'running', options: {}, providerId: 'cli', model: 'auto',
      perspectiveIds: ['security', 'testing'], headSha: 'sha', graphGeneratedAt: 'graph', startedAt: '2026-01-01',
      failures: {}, context: { fingerprint: 'context', skills: [], businessRequirements: '', evidence: '', warnings: [] } },
  };
}

function analysis(id: string, transport?: 'warm' | 'cold'): PerspectiveAnalysis {
  return { perspectiveId: id, runId: 'run-1', perspective: { ...runningBoard('x').perspectives[0], id }, skipped: false,
    skipReason: null, summary: 'Checked.', rationale: [], checks: [], ...(transport ? { transport } : {}) };
}

function client(saved: ReviewBoard) {
  return {
    getReviewBoard: vi.fn(async () => structuredClone(saved)),
    getPrReview: vi.fn(),
    analyzeReviewBoardPerspective: vi.fn(),
    analyzeReviewBoardPerspectives: vi.fn(async (_id: string, _emit: Emit, _signal?: AbortSignal, _hooks?: StreamHooks) => {}),
    streamReviewBoardRun: vi.fn(async (_id: string, _emit: Emit, _signal?: AbortSignal, _hooks?: StreamHooks) => {}),
    pullLatestPrReview: vi.fn(),
  };
}

const untilAborted = (signal?: AbortSignal) => new Promise<void>((_resolve, reject) =>
  signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));

describe('review board run store: server-owned runs', () => {
  afterEach(() => vi.useRealTimers());

  it('reattaches with backoff after a lost connection, applying the replay instead of failing perspectives', async () => {
    vi.useFakeTimers();
    const saved = runningBoard('reconnect');
    const c = client(saved);
    c.analyzeReviewBoardPerspectives.mockImplementation(async (_id, emit) => {
      emit({ type: 'analyzing', perspectiveId: 'security' });
      throw new TypeError('Failed to fetch');
    });
    c.streamReviewBoardRun
      .mockRejectedValueOnce(new ApiError(503, 'Service unavailable'))
      .mockImplementationOnce(async (_id, emit) => {
        emit({ type: 'heartbeat', at: 'now' });
        emit({ type: 'phase', phase: 'reviewing' });
        emit({ type: 'analyzed', analysis: analysis('security', 'cold') });
        emit({ type: 'retrying', perspectiveId: 'testing', attempt: 2, error: 'busy', failureClass: 'capacity', transport: 'cold' });
        saved.run!.status = 'completed';
        emit({ type: 'done', status: 'completed' });
      });
    const store = createReviewBoardRunStore();
    const run = store.analyze('reconnect', c, { waitForGraph: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState('reconnect').reconnecting).toEqual({ attempt: 1, since: expect.any(Number) });
    expect(store.getState('reconnect').progress.security.status).toBe('analyzing');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.getState('reconnect').reconnecting?.attempt).toBe(2);
    expect(store.getState('reconnect').progress.security.status).toBe('analyzing');
    const retrying = new Promise<void>((resolve) => {
      const off = store.subscribe('reconnect', () => {
        if (store.getState('reconnect').progress.testing?.status === 'retrying') { off(); resolve(); }
      });
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await retrying;
    await run;
    const state = store.getState('reconnect');
    expect(c.streamReviewBoardRun).toHaveBeenCalledTimes(2);
    expect(state.reconnecting).toBeNull();
    expect(state.running).toBe(false);
    expect(state.progress.security).toMatchObject({ status: 'done', transport: 'cold' });
    expect(state.progress.testing.error).toBe('The review stream ended without a result for this perspective. Retry the review.');
    expect(c.getReviewBoard.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('treats a silent stream as lost and reports an interrupted run without a raw transport error', async () => {
    vi.useFakeTimers();
    const saved = runningBoard('quiet');
    const c = client(saved);
    c.analyzeReviewBoardPerspectives.mockImplementation((_id, _emit, signal, hooks) => {
      hooks!.onSent();
      hooks!.onResponse();
      return untilAborted(signal);
    });
    c.streamReviewBoardRun.mockImplementationOnce(async (_id, emit) => {
      saved.run!.status = 'interrupted';
      emit({ type: 'done', status: 'interrupted' });
    });
    const store = createReviewBoardRunStore();
    const run = store.analyze('quiet', c, { waitForGraph: false });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(store.getState('quiet').reconnecting).toBeNull();
    await vi.advanceTimersByTimeAsync(1_001);
    await run;
    expect(store.getState('quiet').progress.security.error).toBe(
      'The review was interrupted before this perspective finished. Retry the review to resume it.');
  });

  it('still starts a review whose start request waits in a full request lane past the idle window', async () => {
    vi.useFakeTimers();
    const saved = runningBoard('queued');
    const raw = client(saved);
    raw.analyzeReviewBoardPerspectives.mockImplementation(async (_id, emit, _signal, hooks) => {
      hooks!.onSent();
      hooks!.onResponse();
      emit({ type: 'analyzed', analysis: analysis('security') });
      emit({ type: 'analyzed', analysis: analysis('testing') });
      saved.run!.status = 'completed';
      emit({ type: 'done', status: 'completed' });
    });
    const lane = createRequestLane(1);
    let free!: () => void;
    void lane.run(() => new Promise<void>((resolve) => { free = resolve; }));
    const c = inLongRequestLane(raw, ['analyzeReviewBoardPerspectives', 'streamReviewBoardRun'], lane);
    const store = createReviewBoardRunStore();
    const run = store.analyze('queued', c, { waitForGraph: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(raw.analyzeReviewBoardPerspectives).not.toHaveBeenCalled();
    expect(store.getState('queued').reconnecting).toBeNull();
    free();
    await vi.advanceTimersByTimeAsync(0);
    await run;
    expect(raw.analyzeReviewBoardPerspectives).toHaveBeenCalledOnce();
    expect(raw.streamReviewBoardRun).not.toHaveBeenCalled();
    expect(store.getState('queued').progress).toMatchObject({ security: { status: 'done' }, testing: { status: 'done' } });
  });

  it('retries the start POST instead of reattaching when it never reached the server', async () => {
    vi.useFakeTimers();
    const saved = runningBoard('unsent');
    const c = client(saved);
    c.analyzeReviewBoardPerspectives
      .mockImplementationOnce(async (_id, _emit, _signal, hooks) => {
        hooks!.onSent();
        throw new TypeError('Failed to fetch');
      })
      .mockImplementationOnce(async (_id, _emit, _signal, hooks) => {
        hooks!.onSent();
        hooks!.onResponse();
        throw new TypeError('network changed');
      });
    c.streamReviewBoardRun.mockImplementationOnce(async (_id, emit) => {
      emit({ type: 'analyzed', analysis: analysis('security') });
      emit({ type: 'analyzed', analysis: analysis('testing') });
      saved.run!.status = 'completed';
      emit({ type: 'done', status: 'completed' });
    });
    const store = createReviewBoardRunStore();
    const run = store.analyze('unsent', c, { waitForGraph: false });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(c.analyzeReviewBoardPerspectives).toHaveBeenCalledTimes(2);
    expect(c.streamReviewBoardRun).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await run;
    expect(c.streamReviewBoardRun).toHaveBeenCalledOnce();
    expect(store.getState('unsent').progress.testing.status).toBe('done');
  });

  it('shows capacity waits, classified failures and transports, and a cancelled end', async () => {
    const saved = runningBoard('capacity');
    const c = client(saved);
    const seen: Array<unknown> = [];
    const store = createReviewBoardRunStore();
    c.analyzeReviewBoardPerspectives.mockImplementation(async (_id, emit) => {
      emit({ type: 'capacity', state: 'waiting', ready: 0, starting: 2, target: 4, waitedMs: 0 });
      seen.push(store.getState('capacity').capacity);
      emit({ type: 'capacity', state: 'ready', ready: 1, starting: 1, target: 4, waitedMs: 1 });
      seen.push(store.getState('capacity').capacity);
      emit({ type: 'retrying', perspectiveId: 'security', attempt: 2, error: 'busy', failureClass: 'capacity', transport: 'cold' });
      emit({ type: 'analyzing', perspectiveId: 'security' });
      seen.push(store.getState('capacity').progress.security.transport);
      emit({ type: 'analyzing', perspectiveId: 'testing' });
      seen.push(store.getState('capacity').progress.testing.transport);
      emit({ type: 'failed', perspectiveId: 'security', error: 'Provider timed out', failureClass: 'timeout' });
      emit({ type: 'retrying', perspectiveId: 'testing', attempt: 2, error: 'x', failureClass: 'provider' });
      seen.push(store.getState('capacity').progress.testing.transport);
      saved.run!.status = 'cancelled';
      emit({ type: 'done', status: 'cancelled' });
    });
    await store.analyze('capacity', c, { waitForGraph: false });
    expect(seen).toEqual([expect.objectContaining({ state: 'waiting', starting: 2 }), null, 'cold', null, null]);
    const state = store.getState('capacity');
    expect(state.progress.security).toMatchObject({ status: 'error', failureClass: 'timeout' });
    expect(state.progress.testing.error).toBe('Review cancelled before this perspective completed.');
    expect(state.capacity).toBeNull();
  });

  it('reports a genuine start failure on every waiting perspective without reconnecting', async () => {
    const saved = runningBoard('start');
    saved.run!.status = 'interrupted';
    const c = client(saved);
    c.analyzeReviewBoardPerspectives.mockRejectedValue(new ApiError(400, 'Prepare a new review before retrying.'));
    const store = createReviewBoardRunStore();
    await store.analyze('start', c, { waitForGraph: false });
    expect(store.getState('start').progress.security.error).toBe('Prepare a new review before retrying.');
    expect(c.streamReviewBoardRun).not.toHaveBeenCalled();
  });

  it('follows a run the backend is already executing when the board loads, once per idle revision', async () => {
    const saved = runningBoard('watch');
    saved.run!.failures = { testing: 'No warm metasession became ready.' };
    saved.run!.failureClasses = { testing: 'capacity' };
    saved.analyses = { security: analysis('security', 'warm') };
    const c = client(saved);
    c.streamReviewBoardRun.mockImplementationOnce(async (_id, emit) => {
      emit({ type: 'analyzed', analysis: analysis('security', 'warm') });
      emit({ type: 'done', status: 'running' });
    });
    const store = createReviewBoardRunStore();
    await store.load('watch', c);
    await vi.waitFor(() => expect(store.getState('watch').running).toBe(false));
    await vi.waitFor(() => expect(c.getReviewBoard).toHaveBeenCalledTimes(2));
    expect(store.getState('watch').progress.testing).toMatchObject({ status: 'error', failureClass: 'capacity' });
    expect(store.getState('watch').progress.security).toMatchObject({ status: 'done', transport: 'warm' });
    await store.load('watch', c);
    expect(c.streamReviewBoardRun).toHaveBeenCalledOnce();
    saved.run!.revision = 2;
    c.streamReviewBoardRun.mockRejectedValueOnce(new Error('boom'));
    await store.load('watch', c);
    await vi.waitFor(() => expect(store.getState('watch').running).toBe(false));
    expect(c.streamReviewBoardRun).toHaveBeenCalledTimes(2);
    const lean = { ...client(saved), streamReviewBoardRun: undefined };
    saved.run!.revision = 3;
    await store.load('watch', lean);
    expect(store.getState('watch').running).toBe(false);
  });

  it('stops reconnecting once the run is reset', async () => {
    vi.useFakeTimers();
    const saved = runningBoard('reset');
    const c = client(saved);
    c.analyzeReviewBoardPerspectives.mockRejectedValue(new TypeError('Failed to fetch'));
    const store = createReviewBoardRunStore();
    const run = store.analyze('reset', c, { waitForGraph: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState('reset').reconnecting?.attempt).toBe(1);
    saved.run!.status = 'cancelled';
    store.reset('reset', c);
    await vi.advanceTimersByTimeAsync(1_000);
    await run;
    expect(c.streamReviewBoardRun).not.toHaveBeenCalled();
  });

  it('ignores a stream that settles after the run was reset', async () => {
    const saved = runningBoard('late');
    const c = client(saved);
    let finish!: () => void;
    c.analyzeReviewBoardPerspectives.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    c.analyzeReviewBoardPerspectives.mockImplementationOnce((_id, _emit, signal) => untilAborted(signal));
    const store = createReviewBoardRunStore();
    const first = store.analyze('late', c, { waitForGraph: false });
    await vi.waitFor(() => expect(c.analyzeReviewBoardPerspectives).toHaveBeenCalledTimes(1));
    saved.run!.status = 'cancelled';
    store.reset('late', c);
    finish();
    await first;
    saved.run!.status = 'running';
    const second = store.analyze('late', c, { waitForGraph: false });
    await vi.waitFor(() => expect(c.analyzeReviewBoardPerspectives).toHaveBeenCalledTimes(2));
    saved.run!.status = 'cancelled';
    store.reset('late', c);
    await second;
    expect(c.streamReviewBoardRun).not.toHaveBeenCalled();
  });

  it('starts following a resumed run with every unreported perspective pending', async () => {
    const saved = runningBoard('resumed');
    const c = client(saved);
    const seen: string[] = [];
    const store = createReviewBoardRunStore();
    c.streamReviewBoardRun.mockImplementationOnce(async (_id, emit) => {
      seen.push(store.getState('resumed').progress.testing.status);
      emit({ type: 'analyzed', analysis: analysis('security') });
      emit({ type: 'analyzed', analysis: analysis('testing') });
      saved.run!.status = 'completed';
      emit({ type: 'done', status: 'completed' });
    });
    await store.load('resumed', c);
    await vi.waitFor(() => expect(store.getState('resumed').running).toBe(false));
    expect(seen).toEqual(['pending']);
    expect(store.getState('resumed').progress.testing).toMatchObject({ status: 'done', transport: null });
  });
});
