import { describe, expect, it } from 'vitest';
import type { PrReview, PrReviewStepStatus, RepositoryContext, Session, StoredUsage, Automation, Subagent } from './types.js';
import {
  applyStreamEvent,
  featureSessionRevision,
  initialLiveState,
  liveSignal,
  mergeLive,
  parseServerEvent,
  resolveSessionMetrics,
  reviewBoardActivityLines,
  sessionLiveTotals,
  usageKey,
  workspaceLiveTotals,
  MAX_LIVE_CACHE_ENTRIES,
  MAX_LIVE_CACHE_CHARACTERS,
  type LiveState,
} from './stream.js';

it('invalidates persisted summaries for meta usage without adding duplicate session usage', () => {
  const event = parseServerEvent('meta.usage.updated', '{"featureId":"f","operationId":"op"}');
  expect(event).toEqual({ type: 'meta.usage.updated', featureId: 'f', operationId: 'op' });
  const next = applyStreamEvent(initialLiveState, event!);
  expect(liveSignal(next)).toBe(liveSignal(initialLiveState) + 1);
  expect(next.usageByKey).toBe(initialLiveState.usageByKey);
  expect(parseServerEvent('meta.usage.updated', '{"featureId":"f"}')).toBeNull();
});

function session(id: string): Session {
  return {
    id,
    featureId: 'f1',
    name: null,
    provider: 'copilot',
    requestedModel: 'auto',
    resolvedModel: null,
    status: 'running',
    kind: 'dev',
    prompt: 'p',
    usageFilePath: 'u.jsonl',
    createdAt: '2025-01-01T00:00:00Z',
    startedAt: '2025-01-01T00:00:00Z',
    endedAt: null,
    exitCode: null,
  };
}

function usage(sessionId: string, turnIndex: number): StoredUsage {
  return {
    sessionId,
    featureId: 'f1',
    turnIndex,
    kind: 'dev',
    provider: 'copilot',
    requestedModel: 'auto',
    resolvedModel: 'gpt-5.4',
    operation: 'chat',
    serviceRequestId: null,
    startedAt: '2025-01-01T00:00:00Z',
    endedAt: '2025-01-01T00:00:01Z',
    sessions: 1,
    inputTokens: 10,
    outputTokens: 20,
    reasoningOutputTokens: 5,
    cost: 0.5,
    credits: 1,
    nanoAiu: 100,
  };
}

it('keeps mixed-provider missing charges unknown across live totals and late corrections', () => {
  const unavailable = { ...usage('s', 0), provider: 'claude', nanoAiu: null, cost: null, credits: null };
  let state = applyStreamEvent(initialLiveState, { type: 'usage.recorded', usage: unavailable });
  state = applyStreamEvent(state, { type: 'usage.recorded', usage: usage('s', 1) });
  expect(sessionLiveTotals(state, 's')).toMatchObject({ nanoAiu: null, cost: null, credits: null, inputTokens: 20 });
  expect(workspaceLiveTotals(state)).toMatchObject({ nanoAiu: null, cost: null, credits: null, turns: 2 });
  expect(resolveSessionMetrics({ nanoAiu: null, inputTokens: 20, outputTokens: 40 }, sessionLiveTotals(state, 's'))).toMatchObject({ nanoAiu: null });
  state = applyStreamEvent(state, { type: 'usage.recorded', usage: { ...unavailable, inputTokens: 30 } });
  expect(sessionLiveTotals(state, 's')).toMatchObject({ nanoAiu: null, inputTokens: 40, turns: 2 });
  expect(workspaceLiveTotals(state)).toMatchObject({ nanoAiu: null, inputTokens: 40, turns: 2 });
});

it('does not count cumulative session charge snapshots as inference requests', () => {
  let state = applyStreamEvent(initialLiveState, { type: 'usage.recorded', usage: usage('s', 0) });
  const snapshot = {
    ...usage('s', 1), operation: 'session-charge-estimate',
    inputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0,
    cost: null, credits: null, nanoAiu: null, usdEstimate: 3,
  };
  state = applyStreamEvent(state, { type: 'usage.recorded', usage: snapshot });
  expect(sessionLiveTotals(state, 's')).toMatchObject({ turns: 1, inputTokens: 10, outputTokens: 20 });
  expect(workspaceLiveTotals(state)).toMatchObject({ turns: 1, inputTokens: 10, outputTokens: 20 });
  state = applyStreamEvent(state, { type: 'usage.recorded', usage: { ...snapshot, usdEstimate: 4 } });
  expect(sessionLiveTotals(state, 's').turns).toBe(1);
  expect(workspaceLiveTotals(state).turns).toBe(1);
});

function repositoryContext(status: RepositoryContext['status']): RepositoryContext {
  return {
    repositoryId: 'r1',
    status,
    content: status === 'ready' ? 'summary' : null,
    sourceRevision: 'abc123',
    timestamps: {
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:01Z',
      generationStartedAt: null,
      generatedAt: status === 'ready' ? '2025-01-01T00:00:01Z' : null,
    },
    steps: [],
    failure: null,
  };
}

function prReview(status: PrReviewStepStatus): PrReview {
  const step = {
    status,
    metaSessionId: status === 'pending' ? null : 'meta1',
    usage: null,
    failure: null,
    activity: [],
    generatedAt: status === 'ready' ? '2025-01-01T00:00:01Z' : null,
  };
  return {
    featureId: 'f1',
    repoId: 'r1',
    pull: { number: 7, title: 'Add retry', url: 'https://example.com/pr/7' },
    worktreePath: 'C:\\wt',
    headSha: null,
    baseBranch: 'main',
    description: 'Adds retry to the client.',
    problemStatement: {
      ...step,
      content: status === 'ready' ? 'Requests are not retried.' : null,
      sufficient: true,
    },
    changeGraph: {
      ...step,
      projects:
        status === 'ready'
          ? [{ id: 'src/App.csproj', name: 'App', path: 'src/App.csproj' }]
          : [],
      nodes:
        status === 'ready'
          ? [
              {
                path: 'src/client.ts',
                projectId: 'src/App.csproj',
                module: 'Core',
                category: 'code',
                kind: 'changed',
                changeKind: 'modified',
                diff: '',
                whatItDoes: 'HTTP client wrapper.',
                whatChanged: 'Adds retry logic.',
                review: ['Looks correct.'],
              },
            ]
          : [],
      edges: [],
    },
    changedFiles: status === 'ready' ? 3 : null,
    timestamps: {
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:01Z',
    },
  };
}

describe('usageKey', () => {
  it('joins session id and turn index', () => {
    expect(usageKey('s1', 3)).toBe('s1:3');
  });
});

describe('parseServerEvent', () => {
  it('drops a frame that is not JSON instead of throwing at the listener', () => {
    // This runs inside an EventSource handler, where a throw is an unhandled
    // error that skips the dispatch and reports nothing.
    expect(() => parseServerEvent('session.started', '<html>')).not.toThrow();
    expect(parseServerEvent('session.started', '<html>')).toBeNull();
    expect(parseServerEvent('session.started', '')).toBeNull();
  });

  it('drops a frame whose payload is valid JSON but not an object', () => {
    for (const data of ['null', '7', '"text"', '[]', 'true']) {
      expect(parseServerEvent('session.started', data)).toBeNull();
    }
  });

  it('drops identifier-carrying frames that omit the identifier', () => {
    // Previously these produced an event carrying `undefined` as an id, which
    // then addressed the wrong session or silently did nothing.
    expect(parseServerEvent('session.file', '{}')).toBeNull();
    expect(parseServerEvent('session.file', '{"sessionId":7}')).toBeNull();
    expect(parseServerEvent('automation.removed', '{}')).toBeNull();
    expect(parseServerEvent('session.notice', '{"sessionId":"s1"}')).toBeNull();
    expect(parseServerEvent('session.notice', '{"message":"hi"}')).toBeNull();
  });

  it('parses session.started', () => {
    const event = parseServerEvent(
      'session.started',
      JSON.stringify(session('s1')),
    );
    expect(event).toEqual({ type: 'session.started', session: session('s1') });
  });

  it('parses session.ended', () => {
    const event = parseServerEvent(
      'session.ended',
      JSON.stringify(session('s1')),
    );
    expect(event?.type).toBe('session.ended');
  });

  it('parses session.updated', () => {
    const updated = { ...session('s1'), resolvedModel: 'claude-opus-4.8' };
    const event = parseServerEvent('session.updated', JSON.stringify(updated));
    expect(event).toEqual({ type: 'session.updated', session: updated });
  });

  it('parses session.file', () => {
    const event = parseServerEvent(
      'session.file',
      JSON.stringify({ sessionId: 's1' }),
    );
    expect(event).toEqual({ type: 'session.file', sessionId: 's1' });
  });

  it('parses an error session.notice', () => {
    const event = parseServerEvent(
      'session.notice',
      JSON.stringify({ sessionId: 's1', level: 'error', message: 'boom' }),
    );
    expect(event).toEqual({
      type: 'session.notice',
      sessionId: 's1',
      level: 'error',
      message: 'boom',
    });
  });

  it('defaults an unknown session.notice level to info', () => {
    const event = parseServerEvent(
      'session.notice',
      JSON.stringify({ sessionId: 's1', message: 'fyi' }),
    );
    expect(event).toEqual({
      type: 'session.notice',
      sessionId: 's1',
      level: 'info',
      message: 'fyi',
    });
  });

  it('ignores legacy stdout output frames received from older backends', () => {
    const event = parseServerEvent(
      'session.output',
      JSON.stringify({ sessionId: 's1', event: { type: 'stdout', line: 'hi' } }),
    );
    expect(event).toBeNull();
  });

  it('ignores legacy stderr output frames received from older backends', () => {
    const event = parseServerEvent(
      'session.output',
      JSON.stringify({ sessionId: 's1', event: { type: 'stderr', line: 'oops' } }),
    );
    expect(event).toBeNull();
  });

  it('does not parse unused output payloads', () => {
    const event = parseServerEvent(
      'session.output',
      'not JSON',
    );
    expect(event).toBeNull();
  });

  it('ignores non-output frames like exit', () => {
    const event = parseServerEvent(
      'session.output',
      JSON.stringify({ sessionId: 's1', event: { type: 'exit' } }),
    );
    expect(event).toBeNull();
  });

  it('parses usage.recorded', () => {
    const event = parseServerEvent(
      'usage.recorded',
      JSON.stringify(usage('s1', 0)),
    );
    expect(event?.type).toBe('usage.recorded');
  });

  it('parses repository context updates', () => {
    const context = repositoryContext('generating');
    expect(
      parseServerEvent('repository.context.updated', JSON.stringify(context)),
    ).toEqual({ type: 'repository.context.updated', context });
  });

  it('parses PR review updates', () => {
    const review = prReview('generating');
    expect(
      parseServerEvent('pr.review.updated', JSON.stringify(review)),
    ).toEqual({ type: 'pr.review.updated', review });
  });

  it('returns null for unknown event names', () => {
    expect(parseServerEvent('mystery', '{}')).toBeNull();
  });
});

describe('applyStreamEvent', () => {
  it('bounds live usage while keeping corrections and authoritative credited totals separate', () => {
    let state = initialLiveState;
    for (let turn = 0; turn < MAX_LIVE_CACHE_ENTRIES + 20; turn++) {
      state = applyStreamEvent(state, { type: 'usage.recorded', usage: usage('s1', turn) });
    }
    expect(Object.keys(state.usageByKey)).toHaveLength(MAX_LIVE_CACHE_ENTRIES);
    expect(state.liveCacheTruncated).toBe(true);
    expect(state.usageHistoryTruncated).toBe(true);
    expect(state.cacheCharacters?.usageByKey).toBeLessThanOrEqual(MAX_LIVE_CACHE_CHARACTERS);
    const revision = liveSignal(state);
    state = applyStreamEvent(state, { type: 'usage.recorded', usage: { ...usage('s1', 30), credits: 900 } });
    expect(state.usageByKey['s1:30'].credits).toBe(900);
    expect(liveSignal(state)).toBe(revision + 1);
    expect(state.sessionRevision).toBe(0);
    const live = sessionLiveTotals(state, 's1');
    expect(live.complete).toBe(false);
    expect(workspaceLiveTotals(state).complete).toBe(false);
    expect(resolveSessionMetrics(undefined, live)).toBeNull();
    const persisted = { nanoAiu: 987654321, inputTokens: 1234, outputTokens: 4567 };
    expect(resolveSessionMetrics(persisted, live)).toEqual(persisted);
  });

  it('bounds serialized cache size, rejects oversized entries and accounts for seeded rows', () => {
    let state: LiveState = { ...initialLiveState, sessions: { first: session('first') } };
    const previous = state;
    state = applyStreamEvent(state, {
      type: 'session.updated', session: { ...session('large'), prompt: 'x'.repeat(MAX_LIVE_CACHE_CHARACTERS - 1000) },
    });
    state = applyStreamEvent(state, {
      type: 'session.updated', session: { ...session('second'), prompt: 'x'.repeat(2000) },
    });
    expect(state.sessions.first).toBeUndefined();
    expect(state.sessions.large).toBeUndefined();
    expect(state.sessions.second).toBeDefined();
    expect(previous.sessions.first).toBeDefined();
    state = applyStreamEvent(state, {
      type: 'session.updated', session: { ...session('second'), prompt: 'x'.repeat(MAX_LIVE_CACHE_CHARACTERS + 1) },
    });
    expect(state.sessions).toEqual({});
    expect(state.cacheCharacters?.sessions).toBe(0);
    expect(state.liveCacheTruncated).toBe(true);
    expect(state.usageHistoryTruncated).toBe(false);
  });

  it('resynchronizes authoritatively after an interruption instead of staying degraded forever', () => {
    let state = applyStreamEvent(initialLiveState, { type: 'session.started', session: session('s1') });
    state = applyStreamEvent(state, { type: 'usage.recorded', usage: usage('s1', 0) });
    state = applyStreamEvent(state, { type: 'stream.interrupted' });
    expect(state.streamInterrupted).toBe(true);
    // While interrupted, stale live data must not overwrite persisted state.
    const persisted = { ...session('s1'), status: 'completed' as const };
    expect(mergeLive(persisted, state)).toBe(persisted);
    expect(resolveSessionMetrics(undefined, sessionLiveTotals(state, 's1'))).toBeNull();

    const revision = liveSignal(state);
    const sessionRevision = state.sessionRevision;
    state = applyStreamEvent(state, { type: 'stream.reconnected' });
    // The bump is what drives consumers to refetch authoritative persisted state.
    expect(liveSignal(state)).toBe(revision + 1);
    expect(state.sessionRevision).toBe(sessionRevision! + 1);
    // The stale overlay is dropped and the view is no longer degraded, which
    // leaves it exactly where a fresh load starts rather than frozen.
    expect(state.streamInterrupted).toBeUndefined();
    expect(state.usageHistoryTruncated).toBeUndefined();
    expect(state.liveCacheTruncated).toBeUndefined();
    expect(state.sessions).toEqual({});
    expect(state.usageByKey).toEqual({});
    expect(sessionLiveTotals(state, 's1').complete).toBeUndefined();

    // Live updates apply again once the stream is healthy.
    state = applyStreamEvent(state, { type: 'session.updated', session: persisted });
    expect(mergeLive(session('s1'), state)).toMatchObject({ status: 'completed' });
  });

  it('leaves a healthy stream untouched when opening without a preceding interruption', () => {
    const state = applyStreamEvent(initialLiveState, { type: 'session.started', session: session('s1') });
    // The first EventSource `open` must not discard live data or force a refetch.
    const reconnected = applyStreamEvent(state, { type: 'stream.reconnected' });
    expect(reconnected).toBe(state);
    expect(reconnected.sessions.s1).toBeDefined();
  });

  it('does not mistake reconnecting for replay and invalidates saved statistics on interruptions', () => {
    let state = applyStreamEvent(initialLiveState, { type: 'session.started', session: session('s1') });
    state = applyStreamEvent(state, { type: 'stream.interrupted' });
    expect(state.streamInterrupted).toBe(true);
    const persisted = { ...session('s1'), status: 'completed' as const };
    expect(mergeLive(persisted, state)).toBe(persisted);
    expect(resolveSessionMetrics(undefined, sessionLiveTotals(state, 's1'))).toBeNull();
    expect(applyStreamEvent(initialLiveState, { type: 'stream.truncated' }))
      .toMatchObject({ liveCacheTruncated: true, usageHistoryTruncated: true });
  });

  it('does not re-fetch statistics for high-frequency activity and file notifications', () => {
    let state = applyStreamEvent(initialLiveState, { type: 'session.file', sessionId: 's1' });
    state = applyStreamEvent(state, {
      type: 'review.board.activity',
      activity: { featureId: 'f1', perspectiveId: 'p1', sessionId: 's1', line: 'working' },
    });
    expect(liveSignal(state)).toBe(0);
    expect(state.sessionRevision).toBe(0);
  });

  it('records a started session', () => {
    const state = applyStreamEvent(initialLiveState, {
      type: 'session.started',
      session: session('s1'),
    });
    expect(state.sessions['s1']).toBeDefined();
  });

  it('records an ended session', () => {
    const state = applyStreamEvent(initialLiveState, {
      type: 'session.ended',
      session: session('s1'),
    });
    expect(state.sessions['s1']).toBeDefined();
  });

  it('overwrites a session on session.updated (e.g. resolved model)', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'session.started',
      session: session('s1'),
    });
    state = applyStreamEvent(state, {
      type: 'session.updated',
      session: { ...session('s1'), resolvedModel: 'claude-opus-4.8' },
    });
    expect(state.sessions['s1'].resolvedModel).toBe('claude-opus-4.8');
  });

  it('counts session.file events per session (live Files refresh signal)', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'session.file',
      sessionId: 's1',
    });
    expect(state.fileChangesBySession['s1']).toBe(1);
    state = applyStreamEvent(state, { type: 'session.file', sessionId: 's1' });
    state = applyStreamEvent(state, { type: 'session.file', sessionId: 's2' });
    expect(state.fileChangesBySession['s1']).toBe(2);
    expect(state.fileChangesBySession['s2']).toBe(1);
  });

  it('leaves live state unchanged for a session.notice (status-bar only)', () => {
    const state = applyStreamEvent(initialLiveState, {
      type: 'session.notice',
      sessionId: 's1',
      level: 'error',
      message: 'boom',
    });
    expect(state).toBe(initialLiveState);
  });

  it('dedupes usage by session and turn', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'usage.recorded',
      usage: usage('s1', 0),
    });
    state = applyStreamEvent(state, {
      type: 'usage.recorded',
      usage: { ...usage('s1', 0), credits: 99 },
    });
    expect(Object.keys(state.usageByKey)).toHaveLength(1);
    expect(state.usageByKey['s1:0'].credits).toBe(99);
  });

  it('keeps the latest repository context by repository id', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'repository.context.updated',
      context: repositoryContext('generating'),
    });
    state = applyStreamEvent(state, {
      type: 'repository.context.updated',
      context: repositoryContext('ready'),
    });
    expect(state.repositoryContexts['r1'].status).toBe('ready');
  });

  it('keeps the latest PR review by feature id', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'pr.review.updated',
      review: prReview('generating'),
    });
    state = applyStreamEvent(state, {
      type: 'pr.review.updated',
      review: prReview('ready'),
    });
    expect(state.prReviews['f1'].changeGraph.status).toBe('ready');
  });

  it('tracks the latest context-status phase per scope target', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'context.status',
      status: { scope: 'feature', scopeId: 'f1', phase: 'generating' },
    });
    expect(state.contextStatus['feature:f1']).toBe('generating');
    state = applyStreamEvent(state, {
      type: 'context.status',
      status: { scope: 'feature', scopeId: 'f1', phase: 'idle' },
    });
    expect(state.contextStatus['feature:f1']).toBe('idle');
  });

  it('parses a context.status frame', () => {
    const parsed = parseServerEvent(
      'context.status',
      JSON.stringify({ scope: 'feature', scopeId: 'f1', phase: 'sharing' }),
    );
    expect(parsed).toEqual({
      type: 'context.status',
      status: { scope: 'feature', scopeId: 'f1', phase: 'sharing' },
    });
  });

  it('parses and applies automation.updated then automation.removed', () => {
    const automation: Automation = {
      id: 'a1',
      name: 'Watch',
      mode: 'long',
      status: 'active',
      origin: { sessionId: null, featureId: null },
      check: { type: 'shell', command: 'echo' },
      condition: { type: 'always' },
      action: { type: 'report', prompt: 'go' },
      intervalMs: 60000,
      maxRuns: null,
      runCount: 0,
      progress: null,
      plannedSteps: [],
      lastOccurrenceKey: null,
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
      lastCheckedAt: null,
      nextRunAt: null,
      failure: null,
    };
    const parsed = parseServerEvent(
      'automation.updated',
      JSON.stringify(automation),
    );
    expect(parsed).toEqual({ type: 'automation.updated', automation });
    let state = applyStreamEvent(initialLiveState, {
      type: 'automation.updated',
      automation,
    });
    expect(state.automations['a1']).toEqual(automation);
    const removed = parseServerEvent(
      'automation.removed',
      JSON.stringify({ id: 'a1' }),
    );
    expect(removed).toEqual({ type: 'automation.removed', id: 'a1' });
    state = applyStreamEvent(state, { type: 'automation.removed', id: 'a1' });
    expect(state.automations['a1']).toBeUndefined();
  });

  it('parses and applies subagent.updated', () => {
    const subagent: Subagent = {
      id: 'g1',
      automationId: 'a1',
      origin: { sessionId: null, featureId: null },
      task: 'Analyze',
      status: 'running',
      progress: null,
      result: null,
      sessionId: null,
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    };
    const parsed = parseServerEvent(
      'subagent.updated',
      JSON.stringify(subagent),
    );
    expect(parsed).toEqual({ type: 'subagent.updated', subagent });
    const state = applyStreamEvent(initialLiveState, {
      type: 'subagent.updated',
      subagent,
    });
    expect(state.subagents['g1']).toEqual(subagent);
  });

  it('parses and accumulates review-board activity, resetting on a new session', () => {
    const parsed = parseServerEvent(
      'review.board.activity',
      JSON.stringify({
        featureId: 'f1',
        perspectiveId: 'security',
        sessionId: 'm1',
        line: 'Reading svc/cache.cs…',
      }),
    );
    expect(parsed).toEqual({
      type: 'review.board.activity',
      activity: {
        featureId: 'f1',
        perspectiveId: 'security',
        sessionId: 'm1',
        line: 'Reading svc/cache.cs…',
      },
    });
    let state = applyStreamEvent(initialLiveState, parsed!);
    state = applyStreamEvent(state, {
      type: 'review.board.activity',
      activity: {
        featureId: 'f1',
        perspectiveId: 'security',
        sessionId: 'm1',
        line: 'Assessing BuildKey…',
      },
    });
    // Same session id → lines accumulate in order.
    expect(reviewBoardActivityLines(state, 'f1', 'security')).toEqual([
      'Reading svc/cache.cs…',
      'Assessing BuildKey…',
    ]);
    // A different perspective keeps its own independent buffer.
    expect(reviewBoardActivityLines(state, 'f1', 'impact')).toEqual([]);
    // A new metasession id (fresh run/attempt) resets the buffer.
    state = applyStreamEvent(state, {
      type: 'review.board.activity',
      activity: {
        featureId: 'f1',
        perspectiveId: 'security',
        sessionId: 'm2',
        line: 'Restarting review…',
      },
    });
    expect(reviewBoardActivityLines(state, 'f1', 'security')).toEqual([
      'Restarting review…',
    ]);
  });

  it('caps accumulated activity lines to the trailing window', () => {
    let state = initialLiveState;
    for (let i = 0; i < 80; i += 1) {
      state = applyStreamEvent(state, {
        type: 'review.board.activity',
        activity: {
          featureId: 'f1',
          perspectiveId: 'security',
          sessionId: 'm1',
          line: `line ${i}`,
        },
      });
    }
    const lines = reviewBoardActivityLines(state, 'f1', 'security');
    expect(lines).toHaveLength(60);
    expect(lines[0]).toBe('line 20');
    expect(lines[59]).toBe('line 79');
  });
});

describe('sessionLiveTotals', () => {
  it('returns zeros when nothing is recorded', () => {
    expect(sessionLiveTotals(initialLiveState, 's1')).toEqual({
      credits: 0,
      cost: 0,
      inputTokens: 0,
      outputTokens: 0,
      nanoAiu: 0,
      turns: 0,
    });
  });

  it('sums only the matching session usage', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'usage.recorded',
      usage: usage('s1', 0),
    });
    state = applyStreamEvent(state, {
      type: 'usage.recorded',
      usage: usage('s1', 1),
    });
    state = applyStreamEvent(state, {
      type: 'usage.recorded',
      usage: usage('s2', 0),
    });
    expect(sessionLiveTotals(state, 's1')).toEqual({
      credits: 2,
      cost: 1,
      inputTokens: 20,
      outputTokens: 40,
      nanoAiu: 200,
      turns: 2,
    });
  });
});

describe('resolveSessionMetrics', () => {

  it('counts repeated meta usage per feature and survives a reconnect without an epoch', () => {
    let state = applyStreamEvent(initialLiveState, { type: 'meta.usage.updated', featureId: 'f', operationId: 'a' });
    state = applyStreamEvent(state, { type: 'meta.usage.updated', featureId: 'f', operationId: 'b' });
    expect(state.metaUsageByFeature).toEqual({ f: 2 });
    const gap = applyStreamEvent({ ...initialLiveState, streamInterrupted: true }, { type: 'stream.reconnected' });
    expect(gap.streamEpoch).toBe(1);
  });
  describe('unrecorded placeholder rows', () => {
    const placeholder = { nanoAiu: 0, inputTokens: 0, outputTokens: 0, usageRecorded: false };
    const live = (over: object = {}) => ({ nanoAiu: 0, inputTokens: 0, outputTokens: 0, credits: 0, cost: 0, turns: 0, ...over });
    it('lets live usage win over the no-usage placeholder', () => {
      expect(resolveSessionMetrics(placeholder, live({ turns: 1, nanoAiu: 500, inputTokens: 3 })))
        .toEqual({ nanoAiu: 500, inputTokens: 3, outputTokens: 0 });
      expect(resolveSessionMetrics(placeholder, live({ turns: 1 }))).toEqual({ nanoAiu: 0, inputTokens: 0, outputTokens: 0 });
      expect(resolveSessionMetrics(placeholder, live({ nanoAiu: null }))).toEqual({ nanoAiu: null, inputTokens: 0, outputTokens: 0 });
      expect(resolveSessionMetrics(placeholder, live({ outputTokens: 2 }))?.outputTokens).toBe(2);
      expect(resolveSessionMetrics(placeholder, { nanoAiu: 0, inputTokens: 1, outputTokens: 0 })?.inputTokens).toBe(1);
    });
    it('keeps the placeholder zero when nothing was observed live', () => {
      expect(resolveSessionMetrics(placeholder, live())).toEqual({ nanoAiu: 0, inputTokens: 0, outputTokens: 0 });
      expect(resolveSessionMetrics(placeholder, { nanoAiu: 0, inputTokens: 0, outputTokens: 0 })).toEqual({ nanoAiu: 0, inputTokens: 0, outputTokens: 0 });
    });
    it('reports unknown when the live cache is incomplete, and keeps measured zero persisted rows', () => {
      expect(resolveSessionMetrics(placeholder, live({ complete: false }))).toBeNull();
      const measuredZero = { nanoAiu: 0, inputTokens: 0, outputTokens: 0, usageRecorded: true };
      expect(resolveSessionMetrics(measuredZero, live({ turns: 2, nanoAiu: 9 }))).toEqual({ nanoAiu: 0, inputTokens: 0, outputTokens: 0 });
      expect(resolveSessionMetrics({ nanoAiu: 0, inputTokens: 0, outputTokens: 0 }, live({ turns: 2, nanoAiu: 9 }))?.nanoAiu).toBe(0);
    });
  });  const liveTotals = {
    credits: 5,
    cost: 2,
    inputTokens: 11,
    outputTokens: 22,
    nanoAiu: 999,
    turns: 3,
  };

  it('prefers the persisted rollup so rows match the persisted status bar', () => {
    const persisted = { nanoAiu: 200, inputTokens: 20, outputTokens: 40 };
    expect(resolveSessionMetrics(persisted, liveTotals)).toEqual({
      nanoAiu: 200,
      inputTokens: 20,
      outputTokens: 40,
    });
  });

  it('prefers persisted even when live totals have been observed', () => {
    // Regression: previously live SSE totals (incomplete after a reconnect)
    // were preferred over the authoritative rollup, so the explorer AIC drifted
    // away from the status-bar footer. Persisted must always win when present.
    const persisted = { nanoAiu: 200, inputTokens: 20, outputTokens: 40 };
    expect(resolveSessionMetrics(persisted, liveTotals)?.nanoAiu).toBe(200);
  });

  it('falls back to live totals for brand-new sessions without a rollup', () => {
    expect(resolveSessionMetrics(undefined, liveTotals)).toEqual({
      nanoAiu: 999,
      inputTokens: 11,
      outputTokens: 22,
    });
  });
});

describe('workspaceLiveTotals', () => {
  it('returns zeros when nothing is recorded', () => {
    expect(workspaceLiveTotals(initialLiveState)).toEqual({
      credits: 0,
      cost: 0,
      inputTokens: 0,
      outputTokens: 0,
      nanoAiu: 0,
      turns: 0,
    });
  });

  it('sums usage across every session', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'usage.recorded',
      usage: usage('s1', 0),
    });
    state = applyStreamEvent(state, {
      type: 'usage.recorded',
      usage: usage('s2', 0),
    });
    expect(workspaceLiveTotals(state)).toEqual({
      credits: 2,
      cost: 1,
      inputTokens: 20,
      outputTokens: 40,
      nanoAiu: 200,
      turns: 2,
    });
  });
});

describe('liveSignal', () => {
  it('is zero for the initial state', () => {
    expect(liveSignal(initialLiveState)).toBe(0);
  });

  it('increases as sessions and usage are observed', () => {
    let state = applyStreamEvent(initialLiveState, {
      type: 'session.started',
      session: session('s1'),
    });
    expect(liveSignal(state)).toBe(1);
    state = applyStreamEvent(state, {
      type: 'usage.recorded',
      usage: usage('s1', 0),
    });
    expect(liveSignal(state)).toBe(2);
  });
});

describe('mergeLive', () => {
  it.each(['Renamed hotfix', null])('keeps persisted names authoritative over stale live metadata (%s)', (name) => {
    const persisted = { ...session('s1'), name, status: 'created' as const };
    const live = {
      ...initialLiveState,
      sessions: { s1: { ...persisted, name: 'Hotfix creation', status: 'running' as const } },
    };
    expect(mergeLive(persisted, live)).toMatchObject({ name, status: 'running' });
  });

  it('overlays live status/model updates onto the persisted session', () => {
    const persisted = session('s1');
    const live = {
      ...initialLiveState,
      sessions: {
        s1: {
          ...persisted,
          status: 'completed' as const,
          resolvedModel: 'gpt-5.4',
        },
      },
    };
    const merged = mergeLive(persisted, live);
    expect(merged.status).toBe('completed');
    expect(merged.resolvedModel).toBe('gpt-5.4');
  });

  it('returns the original object unchanged when there is no live entry', () => {
    const persisted = session('s1');
    expect(mergeLive(persisted, initialLiveState)).toBe(persisted);
  });
});

describe('featureSessionRevision', () => {
  it('changes only for the feature a session belongs to or left, and for every feature after a stream gap', () => {
    const started = applyStreamEvent(initialLiveState, { type: 'session.started', session: session('s1') });
    expect(featureSessionRevision(started, 'f1')).not.toBe(featureSessionRevision(initialLiveState, 'f1'));
    expect(featureSessionRevision(started, 'f2')).toBe(featureSessionRevision(initialLiveState, 'f2'));
    const moved = applyStreamEvent(started, { type: 'session.updated', session: { ...session('s1'), featureId: 'f2' } });
    expect(featureSessionRevision(moved, 'f1')).not.toBe(featureSessionRevision(started, 'f1'));
    expect(featureSessionRevision(moved, 'f2')).not.toBe(featureSessionRevision(started, 'f2'));
    const file = applyStreamEvent(moved, { type: 'session.file', sessionId: 's1' });
    expect(file.sessionRevisionByFeature).toBe(moved.sessionRevisionByFeature);
    const gap = applyStreamEvent(file, { type: 'stream.interrupted' });
    expect(featureSessionRevision(gap, 'f3')).not.toBe(featureSessionRevision(file, 'f3'));
  });
});