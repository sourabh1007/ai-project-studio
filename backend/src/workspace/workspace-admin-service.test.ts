import { describe, it, expect } from 'vitest';
import { createWorkspaceAdmin, type WorkspaceQuiescence } from './workspace-admin-service.js';
import { NotFoundError } from '../kernel/error-types.js';
import type { Feature } from '../feature/feature-contract.js';
import type { Session } from '../session/session-contract.js';
import type { UnitOfWork } from '../persistence/unit-of-work.js';

function feature(id = 'f1', parentFeatureId: string | null = null): Feature {
  return {
    id,
    name: 'Login',
    description: 'Build login',
    createdAt: '2025-01-01T00:00:00.000Z',
    summary: null,
    parentFeatureId,
  };
}

function session(
  id: string,
  featureId = 'f1',
  extra: Partial<Session> = {},
): Session {
  return {
    id,
    featureId,
    name: null,
    provider: 'copilot',
    requestedModel: 'auto',
    resolvedModel: null,
    status: 'completed',
    kind: 'dev',
    prompt: 'do it',
    usageFilePath: `usage/${id}.jsonl`,
    createdAt: '2025-01-01T00:00:00.000Z',
    startedAt: null,
    endedAt: null,
    exitCode: null,
    ...extra,
  };
}

function harness(
  featureSessions: Session[] = [],
  options: {
    withPrReviews?: boolean;
    withContext?: boolean;
    withWorktrees?: boolean;
    worktreeFails?: boolean;
    reviewWorktreePath?: string;
    withSessionWorktrees?: boolean;
    sessionWorktreeFails?: boolean;
    withReadBranch?: boolean;
    withoutLiveUsage?: boolean;
    withCaptureCleanup?: boolean;
    withMetaUsageCleanup?: boolean;
    withMetaOperationsCleanup?: boolean;
    withMcpUsageCleanup?: boolean;
    withSessionSummaries?: boolean;
    withOwnedAutomationCleanup?: boolean;
    withOwnedSubagentCleanup?: boolean;
    withOwnedAgentCleanup?: boolean;
    withPlannerLinks?: boolean;
    withRetention?: boolean;
    childFeatures?: Feature[];
    withoutBackground?: boolean;
    featureCheckoutPath?: string;
    quiescence?: WorkspaceQuiescence;
    unitOfWork?: UnitOfWork;
  } = {},
) {
  const calls: string[] = [];
  const retained: unknown[] = [];
  const deferred: Array<() => Promise<void>> = [];
  const known = new Map<string, Session>(
    featureSessions.map((s) => [s.id, s]),
  );
  const admin = createWorkspaceAdmin({
    unitOfWork: options.unitOfWork,
    quiescence: options.quiescence ?? {
      feature: async () => {},
      session: async () => {},
    },
    features: {
      get: (id) => {
        if (id !== 'f1') {
          throw new NotFoundError(`Unknown feature: ${id}`);
        }
        calls.push(`feature.get:${id}`);
        return { ...feature(id), checkoutPath: options.featureCheckoutPath };
      },
      list: () => [feature('f1'), ...(options.childFeatures ?? [])],
      rename: (id, name) => {
        calls.push(`feature.rename:${id}:${name}`);
        return { ...feature(id), name };
      },
      remove: (id) => calls.push(`feature.remove:${id}`),
    },
    sessions: {
      get: (id) => known.get(id) ?? null,
      listByFeatureAll: (featureId) => {
        calls.push(`sessions.listByFeatureAll:${featureId}`);
        return featureSessions.filter((s) => s.featureId === featureId);
      },
      rename: (id, name) => {
        calls.push(`sessions.rename:${id}:${name ?? ''}`);
        const existing = known.get(id);
        if (existing) {
          known.set(id, { ...existing, name });
        }
      },
      delete: (id) => calls.push(`sessions.delete:${id}`),
      deleteByFeature: (featureId) =>
        calls.push(`sessions.deleteByFeature:${featureId}`),
    },
    usage: {
      deleteBySession: (id) => calls.push(`usage.deleteBySession:${id}`),
    },
    usageCaptures: options.withCaptureCleanup
      ? {
          deleteBySession: (id) => calls.push(`usageCaptures.deleteBySession:${id}`),
        }
      : undefined,
    metaUsage: options.withMetaUsageCleanup
      ? {
          deleteByFeature: (id) => calls.push(`metaUsage.deleteByFeature:${id}`),
          deleteBySession: (id) => calls.push(`metaUsage.deleteBySession:${id}`),
        }
      : undefined,
    metaOperations: options.withMetaOperationsCleanup
      ? {
          deleteByFeature: (id) => { calls.push(`metaOperations.deleteByFeature:${id}`); },
          deleteBySession: (id) => { calls.push(`metaOperations.deleteBySession:${id}`); },
        }
      : undefined,
    mcpUsage: options.withMcpUsageCleanup
      ? {
          deleteByFeature: (id) => { calls.push(`mcpUsage.deleteByFeature:${id}`); },
          deleteBySession: (id) => { calls.push(`mcpUsage.deleteBySession:${id}`); },
        }
      : undefined,
    transcripts: {
      delete: async (id) => {
        calls.push(`transcripts.delete:${id}`);
      },
    },
    summaries: {
      delete: (featureId) => calls.push(`summaries.delete:${featureId}`),
    },
    sessionSummaries: options.withSessionSummaries
      ? {
          delete: (id) => calls.push(`sessionSummaries.delete:${id}`),
        }
      : undefined,
    sessionFiles: {
      deleteBySession: (id) => calls.push(`sessionFiles.deleteBySession:${id}`),
    },
    terminals: {
      close: (id) => calls.push(`terminals.close:${id}`),
    },
    liveUsage: options.withoutLiveUsage
      ? undefined
      : {
          release: (id) => calls.push(`liveUsage.release:${id}`),
        },
    prReviews: options.withPrReviews
      ? { removeForFeature: (id) => calls.push(`prReviews.removeForFeature:${id}`) }
      : undefined,
    worktrees: options.withWorktrees
      ? {
          pathForFeature: () => options.reviewWorktreePath ?? null,
          removeForFeature: async (id) => {
            calls.push(`worktrees.removeForFeature:${id}`);
            if (options.worktreeFails) {
              throw new Error('worktree gone');
            }
          },
        }
      : undefined,
    sessionWorktrees: options.withSessionWorktrees
      ? {
          remove: async (path) => {
            calls.push(`sessionWorktrees.remove:${path}`);
            if (options.sessionWorktreeFails) {
              throw new Error('session worktree gone');
            }
          },
        }
      : undefined,
    readBranch: options.withReadBranch
      ? async (path) => {
          calls.push(`readBranch:${path}`);
          return `branch-of:${path}`;
        }
      : undefined,
    sharedContext: options.withContext
      ? { remove: (scope, id) => calls.push(`context.remove:${scope}:${id}`) }
      : undefined,
    ownedAutomations: options.withOwnedAutomationCleanup
      ? {
          deleteByFeature: (id) => { calls.push(`ownedAutomations.deleteByFeature:${id}`); },
          deleteBySession: (id) => { calls.push(`ownedAutomations.deleteBySession:${id}`); },
        }
      : undefined,
    ownedSubagents: options.withOwnedSubagentCleanup
      ? {
          deleteByFeature: (id) => calls.push(`ownedSubagents.deleteByFeature:${id}`),
          deleteBySession: (id) => calls.push(`ownedSubagents.deleteBySession:${id}`),
        }
      : undefined,
    ownedAgents: options.withOwnedAgentCleanup
      ? {
          deleteByFeature: (id) => calls.push(`ownedAgents.deleteByFeature:${id}`),
        }
      : undefined,
    plannerLinks: options.withPlannerLinks
      ? {
          clearLaunchByFeature: (id) => calls.push(`plannerLinks.clearLaunchByFeature:${id}`),
          clearLaunchBySession: (id) => calls.push(`plannerLinks.clearLaunchBySession:${id}`),
        }
      : undefined,
    retainedUsage: options.withRetention
      ? {
          summarizeSession: (input) => {
            calls.push(`retainedUsage.summarizeSession:${input.sessionId}`);
            retained.push(input);
          },
        }
      : undefined,
    clock: options.withRetention
      ? { isoNow: () => '2026-02-02T00:00:00.000Z' }
      : undefined,
    background: options.withoutBackground
      ? undefined
      : (task) => {
          deferred.push(task);
        },
  });
  const flush = async (): Promise<void> => {
    for (const task of deferred.splice(0)) {
      await task();
    }
  };
  return { admin, calls, retained, flush };
}

describe('workspace-admin-service', () => {
  it('purges durable meta operations by session and then feature after quiescence', async () => {
    const { admin, calls } = harness([session('s1')], { withMetaOperationsCleanup: true });
    await admin.deleteFeature('f1');
    expect(calls).toEqual(expect.arrayContaining([
      'metaOperations.deleteBySession:s1',
      'metaOperations.deleteByFeature:f1',
    ]));
    expect(calls.indexOf('metaOperations.deleteBySession:s1'))
      .toBeLessThan(calls.indexOf('metaOperations.deleteByFeature:f1'));
  });

  it('purges proxy-measured MCP usage by session and then feature after quiescence', async () => {
    const { admin, calls } = harness([session('s1')], { withMcpUsageCleanup: true });
    await admin.deleteFeature('f1');
    expect(calls).toEqual(expect.arrayContaining([
      'mcpUsage.deleteBySession:s1',
      'mcpUsage.deleteByFeature:f1',
    ]));
    expect(calls.indexOf('mcpUsage.deleteBySession:s1'))
      .toBeLessThan(calls.indexOf('mcpUsage.deleteByFeature:f1'));
  });

  it('clears Planner launch links by session and feature when a feature is deleted', async () => {
    const { admin, calls } = harness([session('s1')], { withPlannerLinks: true });
    await admin.deleteFeature('f1');
    expect(calls).toEqual(expect.arrayContaining([
      'plannerLinks.clearLaunchBySession:s1',
      'plannerLinks.clearLaunchByFeature:f1',
    ]));
  });

  it('clears the Planner launch link of a single deleted session', async () => {
    const { admin, calls } = harness([session('s1')], { withPlannerLinks: true });
    await admin.deleteSession('s1');
    expect(calls).toContain('plannerLinks.clearLaunchBySession:s1');
    expect(calls).not.toContain('plannerLinks.clearLaunchByFeature:f1');
  });

  it('does not purge a session until its producers and final persistence have drained', async () => {
    let finish!: () => void;
    const { admin, calls } = harness([session('s1')], {
      quiescence: {
        feature: async () => {},
        session: () => new Promise<void>((resolve) => { finish = resolve; }),
      },
    });
    const deleting = admin.deleteSession('s1');
    await Promise.resolve();
    expect(calls).toEqual([]);
    finish();
    await deleting;
    expect(calls).toContain('sessions.delete:s1');
    expect(calls.indexOf('sessions.delete:s1')).toBeLessThan(calls.indexOf('transcripts.delete:s1'));
  });

  it('retains every artifact when feature quiescence is unconfirmed', async () => {
    const error = new Error('process exit unconfirmed');
    const { admin, calls } = harness([session('s1')], {
      quiescence: {
        feature: async () => { throw error; },
        session: async () => {},
      },
    });
    await expect(admin.deleteFeature('f1')).rejects.toBe(error);
    expect(calls).toEqual(['feature.get:f1']);
  });

  it('purges internal-session captures, usage, summaries and transcripts with their feature', async () => {
    const internal: Session = { ...session('internal'), scope: 'internal', kind: 'meta' };
    const { admin, calls } = harness([session('s1'), internal], {
      withCaptureCleanup: true, withMetaUsageCleanup: true, withSessionSummaries: true,
    });
    await admin.deleteFeature('f1');
    expect(calls).toEqual(expect.arrayContaining([
      'sessions.listByFeatureAll:f1',
      'usageCaptures.deleteBySession:internal',
      'metaUsage.deleteBySession:internal',
      'usage.deleteBySession:internal',
      'sessionSummaries.delete:internal',
      'transcripts.delete:internal',
    ]));
  });

  it('renames a feature via the feature service', () => {
    const { admin, calls } = harness();
    const result = admin.renameFeature('f1', 'Sign in');
    expect(result.name).toBe('Sign in');
    expect(calls).toEqual(['feature.rename:f1:Sign in']);
  });

  it('renames a session, trimming and returning the updated record', () => {
    const { admin, calls } = harness([session('s1')]);
    const result = admin.renameSession('s1', '  Auth spike  ');
    expect(result.name).toBe('Auth spike');
    expect(calls).toEqual(['sessions.rename:s1:Auth spike']);
  });

  it('clears a session name to null when given blank input', () => {
    const { admin, calls } = harness([session('s1')]);
    const result = admin.renameSession('s1', '   ');
    expect(result.name).toBeNull();
    expect(calls).toEqual(['sessions.rename:s1:']);
  });

  it('clears a session name to null when given null', () => {
    const { admin } = harness([session('s1')]);
    expect(admin.renameSession('s1', null).name).toBeNull();
  });

  it('throws NotFound when renaming an unknown session', () => {
    const { admin } = harness([session('s1')]);
    expect(() => admin.renameSession('ghost', 'x')).toThrow(NotFoundError);
  });

  it('removes attached agents when a feature is deleted', async () => {
    const { admin, calls } = harness([session('s1')], {
      withOwnedAgentCleanup: true,
    });
    await admin.deleteFeature('f1');
    expect(calls).toContain('ownedAgents.deleteByFeature:f1');
  });

  it('cascades feature deletion across sessions, usage, transcripts and summary', async () => {
    const { admin, calls } = harness([session('s1'), session('s2')], {
      withCaptureCleanup: true,
      withMetaUsageCleanup: true,
      withSessionSummaries: true,
      withOwnedAutomationCleanup: true,
      withOwnedSubagentCleanup: true,
    });
    await admin.deleteFeature('f1');
    expect(calls).toEqual([
      'feature.get:f1',
      'ownedAutomations.deleteByFeature:f1',
      'sessions.listByFeatureAll:f1',
      'ownedAutomations.deleteBySession:s1',
      'ownedAutomations.deleteBySession:s2',
      'ownedSubagents.deleteBySession:s1',
      'liveUsage.release:s1',
      'terminals.close:s1',
      'ownedSubagents.deleteBySession:s2',
      'liveUsage.release:s2',
      'terminals.close:s2',
      'ownedSubagents.deleteByFeature:f1',
      'usageCaptures.deleteBySession:s1',
      'metaUsage.deleteBySession:s1',
      'usage.deleteBySession:s1',
      'sessionFiles.deleteBySession:s1',
      'sessionSummaries.delete:s1',
      'usageCaptures.deleteBySession:s2',
      'metaUsage.deleteBySession:s2',
      'usage.deleteBySession:s2',
      'sessionFiles.deleteBySession:s2',
      'sessionSummaries.delete:s2',
      'sessions.deleteByFeature:f1',
      'metaUsage.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
      'transcripts.delete:s1',
      'transcripts.delete:s2',
    ]);
  });

  it('quiesces every session of a feature subtree concurrently and deletes rows in one transaction', async () => {
    const releases: Array<() => void> = [];
    let transactions = 0;
    const child = { ...feature('c1', 'f1') };
    const { admin, calls } = harness([session('s1'), session('s2'), session('s3', 'c1')], {
      childFeatures: [child],
      unitOfWork: { run: (fn) => { transactions += 1; calls.push('tx:begin'); const out = fn(); calls.push('tx:commit'); return out; }, nested: false, poisoned: false },
      quiescence: {
        feature: async () => {},
        session: () => new Promise<void>((resolve) => { releases.push(resolve); }),
      },
    });
    const deleting = admin.deleteFeature('f1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    // All three sessions are draining at the same time, not one after another.
    expect(releases).toHaveLength(3);
    releases.forEach((release) => release());
    await deleting;
    expect(transactions).toBe(1);
    const begin = calls.indexOf('tx:begin');
    const commit = calls.indexOf('tx:commit');
    for (const call of ['usage.deleteBySession:s3', 'feature.remove:c1', 'usage.deleteBySession:s1', 'feature.remove:f1']) {
      expect(calls.indexOf(call)).toBeGreaterThan(begin);
      expect(calls.indexOf(call)).toBeLessThan(commit);
    }
    expect(calls.indexOf('feature.remove:c1')).toBeLessThan(calls.indexOf('feature.remove:f1'));
  });

  it('deletes a feature with no sessions', async () => {
    const { admin, calls } = harness();
    await admin.deleteFeature('f1');
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
    ]);
  });

  it('purges a feature shared-context document when a remover is wired', async () => {
    const { admin, calls } = harness([], { withContext: true });
    await admin.deleteFeature('f1');
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'context.remove:feature:f1',
      'feature.remove:f1',
    ]);
  });

  it('purges a feature PR review when a remover is wired', async () => {
    const { admin, calls, flush } = harness([], { withPrReviews: true });
    await admin.deleteFeature('f1');
    await flush();
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
      'prReviews.removeForFeature:f1',
    ]);
  });

  it('removes a feature worktree before purging its review row when wired', async () => {
    const { admin, calls, flush } = harness([], { withWorktrees: true, withPrReviews: true });
    await admin.deleteFeature('f1');
    await flush();
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
      'worktrees.removeForFeature:f1',
      'prReviews.removeForFeature:f1',
    ]);
  });

  it('deletes the feature record before its worktree so the UI is never blocked', async () => {
    const { admin, calls, flush } = harness([], { withWorktrees: true });
    await admin.deleteFeature('f1');
    // Record removal is synchronous; the slow worktree teardown is deferred.
    expect(calls).toContain('feature.remove:f1');
    expect(calls).not.toContain('worktrees.removeForFeature:f1');
    await flush();
    expect(calls).toContain('worktrees.removeForFeature:f1');
  });

  it('keeps feature deletion responsive but reports deferred cleanup failure', async () => {
    const { admin, calls, flush } = harness([], { withWorktrees: true, worktreeFails: true });
    await admin.deleteFeature('f1');
    await expect(flush()).rejects.toThrow('worktree cleanup failed');
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
      'worktrees.removeForFeature:f1',
    ]);
  });

  it('runs worktree teardown inline when no background scheduler is wired', async () => {
    const { admin, calls } = harness([], { withWorktrees: true, withoutBackground: true });
    await admin.deleteFeature('f1');
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
      'worktrees.removeForFeature:f1',
    ]);
  });

  it("removes each descendant session's own worktree when its feature is deleted", async () => {
    const { admin, calls, flush } = harness(
      [session('s1', 'f1', { worktreePath: '/wt/s1' })],
      { withSessionWorktrees: true },
    );
    await admin.deleteFeature('f1');
    await flush();
    expect(calls).toContain('sessionWorktrees.remove:/wt/s1');
    // The record is removed synchronously; the worktree teardown is deferred.
    expect(calls.indexOf('feature.remove:f1')).toBeLessThan(
      calls.indexOf('sessionWorktrees.remove:/wt/s1'),
    );
  });

  it('skips sessions without a worktree and reports removal failure', async () => {
    const { admin, calls, flush } = harness(
      [
        session('s1', 'f1', { worktreePath: '/wt/s1' }),
        session('s2', 'f1'),
      ],
      { withSessionWorktrees: true, sessionWorktreeFails: true },
    );
    await admin.deleteFeature('f1');
    await expect(flush()).rejects.toThrow('worktree cleanup failed');
    expect(calls).toContain('sessionWorktrees.remove:/wt/s1');
    expect(calls).not.toContain('sessionWorktrees.remove:undefined');
    // A failed removal does not abort deletion.
    expect(calls).toContain('feature.remove:f1');
  });

  it('removes a shared PR checkout only once and retains recovery data on failure', async () => {
    const { admin, calls, flush } = harness([
      session('s1', 'f1', { worktreePath: '/wt/pr-1' }),
      session('s2', 'f1', { worktreePath: '/wt/pr-1' }),
      session('s3', 'f1', { worktreePath: '/wt/session-3' }),
      session('s4', 'f1', { worktreePath: '/wt/session-3' }),
    ], {
      withWorktrees: true, withSessionWorktrees: true, withPrReviews: true,
      reviewWorktreePath: '/wt/pr-1', worktreeFails: true,
    });
    await admin.deleteFeature('f1');
    await expect(flush()).rejects.toThrow('worktree cleanup failed');
    expect(calls.filter((call) => call === 'worktrees.removeForFeature:f1')).toHaveLength(1);
    expect(calls).not.toContain('sessionWorktrees.remove:/wt/pr-1');
    expect(calls.filter((call) => call === 'sessionWorktrees.remove:/wt/session-3')).toHaveLength(1);
    // The review row is a DB record, so it is purged even when the worktree
    // teardown fails — otherwise the deleted review resurrects after a restart.
    expect(calls).toContain('prReviews.removeForFeature:f1');
  });

  it.each(['win32', 'linux', 'darwin'])('deduplicates session checkouts with %s path casing', async (platform) => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    try {
      const { admin, calls, flush } = harness([
        session('s1', 'f1', { worktreePath: '/wt/Shared' }),
        session('s2', 'f1', { worktreePath: '/wt/shared' }),
        session('s3', 'f1', { worktreePath: '/wt/shared' }),
      ], { withSessionWorktrees: true });
      await admin.deleteFeature('f1');
      await flush();
      expect(calls.filter((call) => call.startsWith('sessionWorktrees.remove:'))).toEqual(
        platform === 'win32'
          ? ['sessionWorktrees.remove:/wt/shared']
          : ['sessionWorktrees.remove:/wt/Shared', 'sessionWorktrees.remove:/wt/shared'],
      );
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  });

  it('never removes a session worktree when only the session is deleted', async () => {
    const { admin, calls, flush } = harness(
      [session('s1', 'f1', { worktreePath: '/wt/s1' })],
      { withSessionWorktrees: true },
    );
    await admin.deleteSession('s1');
    await flush();
    expect(calls).toContain('sessions.delete:s1');
    expect(calls).not.toContain('sessionWorktrees.remove:/wt/s1');
  });

  it('previews the session and PR-checkout worktrees a deletion would remove', async () => {
    const { admin } = harness(
      [
        session('s1', 'f1', { worktreePath: '/wt/s1', branch: 'feature/x' }),
        session('s2', 'f1'),
      ],
      { withReadBranch: true, featureCheckoutPath: '/repo/.ai-worktrees/pr' },
    );
    const worktrees = await admin.previewFeatureDeletion('f1');
    expect(worktrees).toEqual([
      {
        featureId: 'f1',
        sessionId: null,
        path: '/repo/.ai-worktrees/pr',
        branch: 'branch-of:/repo/.ai-worktrees/pr',
      },
      {
        featureId: 'f1',
        sessionId: 's1',
        path: '/wt/s1',
        branch: 'feature/x',
      },
    ]);
  });

  it('previews with a null branch when no branch reader is wired', async () => {
    const { admin } = harness(
      [session('s1', 'f1', { worktreePath: '/wt/s1' })],
      { featureCheckoutPath: '/repo/.ai-worktrees/pr' },
    );
    const worktrees = await admin.previewFeatureDeletion('f1');
    expect(worktrees).toEqual([
      { featureId: 'f1', sessionId: null, path: '/repo/.ai-worktrees/pr', branch: null },
      { featureId: 'f1', sessionId: 's1', path: '/wt/s1', branch: null },
    ]);
  });

  it("previews descendant worktrees even when a child feature can't be read", async () => {
    // The child's `get` throws (unknown feature) — the preview must swallow it
    // and still list the child's own session worktrees, children before parent.
    const { admin } = harness(
      [session('c1', 'pr-1', { worktreePath: '/wt/c1', branch: 'pr/x' })],
      { childFeatures: [feature('pr-1', 'f1')] },
    );
    const worktrees = await admin.previewFeatureDeletion('f1');
    expect(worktrees).toEqual([
      { featureId: 'pr-1', sessionId: 'c1', path: '/wt/c1', branch: 'pr/x' },
    ]);
  });

  it('cascades to child PR features and removes each worktree when a bulk review is deleted', async () => {
    const { admin, calls, flush } = harness([], {
      withWorktrees: true,
      withPrReviews: true,
      childFeatures: [feature('pr-1', 'f1'), feature('pr-2', 'f1')],
    });
    await admin.deleteFeature('f1');
    await flush();
    // Child records are removed (children before parent), then every worktree
    // is torn down in the background.
    expect(calls).toEqual([
      'feature.get:f1',
      'sessions.listByFeatureAll:pr-1',
      'sessions.listByFeatureAll:pr-2',
      'sessions.listByFeatureAll:f1',
      'sessions.deleteByFeature:pr-1',
      'summaries.delete:pr-1',
      'feature.remove:pr-1',
      'sessions.deleteByFeature:pr-2',
      'summaries.delete:pr-2',
      'feature.remove:pr-2',
      'sessions.deleteByFeature:f1',
      'summaries.delete:f1',
      'feature.remove:f1',
      'worktrees.removeForFeature:pr-1',
      'prReviews.removeForFeature:pr-1',
      'worktrees.removeForFeature:pr-2',
      'prReviews.removeForFeature:pr-2',
      'worktrees.removeForFeature:f1',
      'prReviews.removeForFeature:f1',
    ]);
  });

  it('cascades through nested descendants without revisiting a cycle', async () => {
    const { admin, calls, flush } = harness([], {
      withWorktrees: true,
      // grandchild under pr-1, plus a self-referential cycle that must not loop.
      childFeatures: [
        feature('pr-1', 'f1'),
        feature('grand', 'pr-1'),
        feature('loop', 'loop'),
      ],
    });
    await admin.deleteFeature('f1');
    await flush();
    const removed = calls.filter((c) => c.startsWith('worktrees.removeForFeature:'));
    expect(removed).toEqual([
      'worktrees.removeForFeature:grand',
      'worktrees.removeForFeature:pr-1',
      'worktrees.removeForFeature:f1',
    ]);
  });

  it('propagates NotFound when deleting an unknown feature', async () => {
    const { admin } = harness();
    await expect(admin.deleteFeature('nope')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('deletes a single session and tears down its terminal and data', async () => {
    const { admin, calls } = harness([session('s1')], {
      withCaptureCleanup: true,
      withMetaUsageCleanup: true,
      withSessionSummaries: true,
      withOwnedAutomationCleanup: true,
      withOwnedSubagentCleanup: true,
    });
    await admin.deleteSession('s1');
    expect(calls).toEqual([
      'ownedAutomations.deleteBySession:s1',
      'ownedSubagents.deleteBySession:s1',
      'liveUsage.release:s1',
      'terminals.close:s1',
      'usageCaptures.deleteBySession:s1',
      'metaUsage.deleteBySession:s1',
      'usage.deleteBySession:s1',
      'sessionFiles.deleteBySession:s1',
      'sessionSummaries.delete:s1',
      'sessions.delete:s1',
      'transcripts.delete:s1',
    ]);
  });

  it('throws NotFound when deleting an unknown session', async () => {
    const { admin } = harness([session('s1')]);
    await expect(admin.deleteSession('ghost')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('summarizes a deleted session into the retention ledger before purging its live usage', async () => {
    const { admin, calls, retained } = harness([session('s1')], { withRetention: true });
    await admin.deleteSession('s1');
    expect(retained).toEqual([
      {
        sessionId: 's1',
        featureId: 'f1',
        featureName: 'Login',
        sessionKind: 'dev',
        scope: 'feature',
        reason: 'session-deleted',
        retainedAt: '2026-02-02T00:00:00.000Z',
      },
    ]);
    expect(calls.indexOf('retainedUsage.summarizeSession:s1'))
      .toBeLessThan(calls.indexOf('usage.deleteBySession:s1'));
  });

  it('retains a deleted feature\'s internal session with a null feature name once the feature is gone', async () => {
    const orphan: Session = { ...session('meta1', 'ghost'), scope: 'internal', kind: 'meta' };
    const { admin, retained } = harness([orphan], { withRetention: true });
    await admin.deleteSession('meta1');
    expect(retained).toEqual([
      {
        sessionId: 'meta1',
        featureId: 'ghost',
        featureName: null,
        sessionKind: 'meta',
        scope: 'internal',
        reason: 'session-deleted',
        retainedAt: '2026-02-02T00:00:00.000Z',
      },
    ]);
  });

  it('tags whole-feature deletions with the feature-deleted retention reason', async () => {
    const { admin, retained } = harness([session('s1')], { withRetention: true });
    await admin.deleteFeature('f1');
    expect(retained).toEqual([
      expect.objectContaining({ sessionId: 's1', reason: 'feature-deleted' }),
    ]);
  });

  it('deletes a session when no live-usage releaser is wired', async () => {
    const { admin, calls } = harness([session('s1')], {
      withoutLiveUsage: true,
    });
    await admin.deleteSession('s1');
    expect(calls).toEqual([
      'terminals.close:s1',
      'usage.deleteBySession:s1',
      'sessionFiles.deleteBySession:s1',
      'sessions.delete:s1',
      'transcripts.delete:s1',
    ]);
  });
});
