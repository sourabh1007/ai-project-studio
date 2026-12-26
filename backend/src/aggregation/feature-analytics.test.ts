import { describe, it, expect } from 'vitest';
import {
  createFeatureAnalytics,
  sessionActiveMs,
  type GroupLister,
  type SessionLister,
} from './feature-analytics.js';
import { createClock } from '../kernel/clock.js';
import type { Session } from '../session/session-contract.js';
import type { TreeGroup } from '../feature-tree/feature-tree-contract.js';
import type {
  AggregateReader,
  SessionUsage,
  UsageTotals,
  WarmAgentSession,
} from './aggregation-contract.js';

const NOW = Date.parse('2025-01-01T01:00:00.000Z');

function session(overrides: Partial<Session>): Session {
  return {
    id: 's',
    featureId: 'f1',
    name: null,
    provider: 'copilot',
    requestedModel: 'auto',
    resolvedModel: null,
    status: 'running',
    kind: 'dev',
    scope: 'feature',
    prompt: 'p',
    usageFilePath: '/tmp/u.jsonl',
    createdAt: '2025-01-01T00:00:00.000Z',
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: null,
    exitCode: null,
    ...overrides,
  };
}

const zero: UsageTotals = {
  sessions: 0,
  inputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
  cost: 0,
  credits: 0,
  nanoAiu: 0,
};

function usage(sessionId: string, overrides: Partial<SessionUsage> = {}): SessionUsage {
  return {
    sessionId,
    sessions: 1,
    inputTokens: 100,
    outputTokens: 20,
    reasoningOutputTokens: 5,
    cost: 0.5,
    credits: 0.5,
    nanoAiu: 1000,
    ...overrides,
  };
}

function group(overrides: Partial<TreeGroup> = {}): TreeGroup {
  return {
    id: 'g1',
    featureId: 'f1',
    parentGroupId: null,
    kind: 'subcategory',
    name: 'Group 1',
    prNumber: null,
    prUrl: null,
    orderIndex: 0,
    createdAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function harness(opts: {
  members: Session[];
  usages: SessionUsage[];
  agents?: WarmAgentSession[];
  all?: Session[];
  groups?: TreeGroup[];
  retained?: UsageTotals;
}) {
  const reader: AggregateReader = {
    featureTotals: () => ({ ...zero, sessions: 1, credits: 9, nanoAiu: 42 }),
    byModel: () => [{ model: 'm', ...zero }],
    byProvider: () => [{ provider: 'github', ...zero }],
    byDay: () => [{ day: '2025-01-01', ...zero }],
    bySession: () => opts.usages,
    warmAgentSessions: () => opts.agents ?? [],
    byMcpServer: () => [],
    retainedTotals: () => opts.retained ?? zero,
    workspaceTotals: () => ({ ...zero, credits: 77 }),
  };
  const sessions: SessionLister = {
    listByFeatureAll: () => opts.members,
    countVisible: () => {
      const visible = (opts.all ?? opts.members).filter((session) => session.scope !== 'internal');
      return { total: visible.length, running: visible.filter((session) => session.status === 'running').length };
    },
  };
  const groups: GroupLister = {
    listByFeature: () => opts.groups ?? [],
  };
  const clock = createClock(() => NOW);
  return createFeatureAnalytics({ reader, sessions, groups, clock });
}

describe('sessionActiveMs', () => {
  it('marks sessions without usage rows as unrecorded placeholders but not measured zeros', () => {
    const result = harness({
      members: [session({ id: 'none' }), session({ id: 'zero' })],
      usages: [usage('zero', { inputTokens: 0, outputTokens: 0, credits: 0, nanoAiu: 0 })],
    }).forFeature('f1');
    expect(result.bySession.find((s) => s.sessionId === 'none')?.usageRecorded).toBe(false);
    expect(result.bySession.find((s) => s.sessionId === 'zero')).not.toHaveProperty('usageRecorded');
  });
  it('counts deleted-session retained usage in totals and exposes it only when present', () => {
    const retained = { ...zero, sessions: 2, credits: 4 };
    const withRetained = harness({ members: [session({})], usages: [usage('s')], retained }).forFeature('f1');
    expect(withRetained.totals.sessions).toBe(3);
    expect(withRetained.retained).toEqual(retained);
    const without = harness({ members: [session({})], usages: [usage('s')] }).forFeature('f1');
    expect(without.totals.sessions).toBe(1);
    expect(without).not.toHaveProperty('retained');
  });
  it('passes separate USD estimates through session analytics without converting missing native units', () => {
    const result = harness({
      members: [session({})],
      usages: [usage('s', { cost: null, credits: null, nanoAiu: null, usdEstimate: 3 })],
    }).forFeature('f1');
    expect(result.bySession[0]).toMatchObject({ cost: null, credits: null, nanoAiu: null, usdEstimate: 3 });
  });
  it('returns 0 when startedAt is null', () => {
    expect(sessionActiveMs(null, null, NOW)).toBe(0);
  });

  it('returns 0 when startedAt is unparseable', () => {
    expect(sessionActiveMs('not-a-date', null, NOW)).toBe(0);
  });

  it('uses endedAt when present', () => {
    expect(
      sessionActiveMs(
        '2025-01-01T00:00:00.000Z',
        '2025-01-01T00:30:00.000Z',
        NOW,
      ),
    ).toBe(30 * 60 * 1000);
  });

  it('falls back to now while running', () => {
    expect(sessionActiveMs('2025-01-01T00:00:00.000Z', null, NOW)).toBe(
      60 * 60 * 1000,
    );
  });

  it('falls back to now when endedAt is unparseable', () => {
    expect(
      sessionActiveMs('2025-01-01T00:00:00.000Z', 'bad', NOW),
    ).toBe(60 * 60 * 1000);
  });

  it('never returns a negative duration', () => {
    expect(
      sessionActiveMs(
        '2025-01-01T02:00:00.000Z',
        '2025-01-01T00:00:00.000Z',
        NOW,
      ),
    ).toBe(0);
  });
});

describe('createFeatureAnalytics', () => {
  it('joins usage with sessions, overrides count, and sums timing', () => {
    const members = [
      session({ id: 'b', startedAt: '2025-01-01T00:10:00.000Z', endedAt: null }),
      session({
        id: 'a',
        startedAt: '2025-01-01T00:00:00.000Z',
        endedAt: '2025-01-01T00:30:00.000Z',
        status: 'completed',
        groupId: 'g1',
      }),
      session({
        id: 'c',
        startedAt: null,
        createdAt: '2025-01-01T00:20:00.000Z',
        provider: 'agency',
        kind: 'meta',
      }),
    ];
    const analytics = harness({
      members,
      usages: [usage('a')],
      groups: [group({ id: 'g1', name: 'Backend' })],
    });
    const result = analytics.forFeature('f1');

    expect(result.bySession.map((s) => s.sessionId)).toEqual(['a', 'b', 'c']);
    expect(result.totals.sessions).toBe(3);
    expect(result.totals.credits).toBe(9);

    const [a, b, c] = result.bySession;
    expect(a.inputTokens).toBe(100);
    expect(a.activeMs).toBe(30 * 60 * 1000);
    expect(a.groupId).toBe('g1');
    expect(a.origin).toBe('user');
    expect(b.inputTokens).toBe(0);
    expect(b.activeMs).toBe(50 * 60 * 1000);
    expect(b.groupId).toBeNull();
    expect(c.provider).toBe('agency');
    expect(c.kind).toBe('meta');
    expect(c.origin).toBe('ide');
    expect(c.activeMs).toBe(0);

    expect(result.groups).toEqual([
      { id: 'g1', name: 'Backend', kind: 'subcategory', parentGroupId: null },
    ]);

    expect(result.timing.totalActiveMs).toBe(
      30 * 60 * 1000 + 50 * 60 * 1000,
    );
    expect(result.byModel).toEqual([{ model: 'm', ...zero }]);
    expect(result.byProvider).toEqual([{ provider: 'github', ...zero }]);
    expect(result.byDay).toEqual([{ day: '2025-01-01', ...zero }]);
  });

  it('tags IDE metasessions and nests PR groups', () => {
    const members = [
      session({ id: 'meta', kind: 'meta', scope: 'internal', groupId: 'pr1' }),
    ];
    const analytics = harness({
      members,
      usages: [],
      groups: [
        group({
          id: 'pr1',
          name: 'PR #42',
          kind: 'pr',
          parentGroupId: 'root',
        }),
      ],
    });
    const result = analytics.forFeature('f1');
    expect(result.bySession[0].origin).toBe('ide');
    expect(result.bySession[0].groupId).toBe('pr1');
    expect(result.groups).toEqual([
      { id: 'pr1', name: 'PR #42', kind: 'pr', parentGroupId: 'root' },
    ]);
  });

  it('orders sessions with unparseable start dates last', () => {
    const members = [
      session({ id: 'bad', startedAt: 'not-a-date', createdAt: 'also-bad' }),
      session({ id: 'good', startedAt: '2025-01-01T00:00:00.000Z' }),
    ];
    const analytics = harness({ members, usages: [] });
    const result = analytics.forFeature('f1');
    expect(result.bySession.map((s) => s.sessionId)).toEqual(['good', 'bad']);
  });

  it('surfaces warm-ACP agent runs that have no persisted session', () => {
    const agents: WarmAgentSession[] = [
      {
        sessionId: 'acp-1',
        provider: 'copilot',
        label: 'Bug bash · Tester 3',
        capturedAt: '2025-01-01T00:10:00.000Z',
      },
    ];
    const analytics = harness({
      members: [],
      usages: [usage('acp-1', { inputTokens: 2000, outputTokens: 300, credits: 0, nanoAiu: 0 })],
      agents,
    });
    const result = analytics.forFeature('f1');
    expect(result.totals.sessions).toBe(1);
    const [row] = result.bySession;
    expect(row.sessionId).toBe('acp-1');
    expect(row.origin).toBe('agent');
    expect(row.kind).toBe('meta');
    expect(row.status).toBe('completed');
    expect(row.label).toBe('Bug bash · Tester 3');
    expect(row.inputTokens).toBe(2000);
    expect(row.outputTokens).toBe(300);
  });

  it('does not double-count an agent run that is also a persisted session', () => {
    const members = [session({ id: 'acp-dup', kind: 'meta' })];
    const agents: WarmAgentSession[] = [
      {
        sessionId: 'acp-dup',
        provider: 'copilot',
        label: 'Agent run',
        capturedAt: '2025-01-01T00:10:00.000Z',
      },
    ];
    const analytics = harness({ members, usages: [usage('acp-dup')], agents });
    const result = analytics.forFeature('f1');
    expect(result.bySession.map((s) => s.sessionId)).toEqual(['acp-dup']);
    expect(result.totals.sessions).toBe(1);
  });

  it('delegates workspace totals to the reader', () => {
    const analytics = harness({ members: [], usages: [] });
    expect(analytics.workspaceTotals().credits).toBe(77);
  });

  it('reports workspace stats with active and total session counts', () => {
    const all = [
      session({ id: 'r1', status: 'running' }),
      session({ id: 'r2', status: 'running' }),
      session({ id: 'done', status: 'completed' }),
      session({ id: 'analysis', status: 'running', scope: 'internal', kind: 'meta' }),
    ];
    const analytics = harness({ members: [], usages: [], all });
    const stats = analytics.workspaceStats();
    expect(stats.totals.credits).toBe(77);
    expect(stats.activeSessions).toBe(2);
    expect(stats.totalSessions).toBe(3);
  });
});
