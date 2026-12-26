import { describe, it, expect } from 'vitest';
import { createSessionReconciler } from './session-reconciler.js';
import { createClock } from '../kernel/clock.js';
import type { Session, SessionStatus } from './session-contract.js';
import type { SessionRepo } from './session-repo-port.js';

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
    prompt: 'p',
    usageFilePath: '/tmp/u.jsonl',
    createdAt: '2025-01-01T00:00:00.000Z',
    startedAt: '2025-01-01T00:00:01.000Z',
    endedAt: null,
    exitCode: null,
    ...overrides,
  };
}

function fakeRepo(initial: Session[]): {
  repo: SessionRepo;
  saved: Session[];
} {
  const store = new Map(initial.map((s) => [s.id, s]));
  const saved: Session[] = [];
  const repo: SessionRepo = {
    save(s) {
      store.set(s.id, s);
      saved.push(s);
    },
    get: (id) => store.get(id) ?? null,
    listByFeature: (featureId) =>
      [...store.values()].filter((s) => s.featureId === featureId),
    listByFeatureAll: (featureId) =>
      [...store.values()].filter((s) => s.featureId === featureId),
    listAll: () => [...store.values()],
    listByStatus: (statuses) => [...store.values()].filter((s) => statuses.includes(s.status)),
    countVisible: () => ({ total: store.size, running: 0 }),
    updatePlacement: () => {},
    delete: (id) => {
      store.delete(id);
    },
    deleteByFeature: (featureId) => {
      for (const [id, s] of store) {
        if (s.featureId === featureId) {
          store.delete(id);
        }
      }
    },
    rename: (id, name) => {
      const s = store.get(id);
      if (s) {
        store.set(id, { ...s, name });
      }
    },
    setWorktree: (id, worktree) => {
      const s = store.get(id);
      if (s) {
        store.set(id, { ...s, worktreePath: worktree.path, branch: worktree.branch });
      }
    },
  };
  return { repo, saved };
}

const NOW = '2025-06-01T12:00:00.000Z';
const clock = createClock(() => Date.parse(NOW));

describe('session-reconciler', () => {
  it('saves the full stored row, never the prompt preview a list returns, and skips rows deleted meanwhile', () => {
    const { repo, saved } = fakeRepo([
      session({ id: 'running', status: 'running', prompt: 'full prompt' }),
      session({ id: 'meta', kind: 'meta', status: 'completed', prompt: 'full meta prompt' }),
      session({ id: 'gone', status: 'running' }),
    ]);
    const listed = repo.listAll().map((s) => ({ ...s, prompt: 'preview' }));
    const previewRepo: SessionRepo = {
      ...repo, listAll: () => listed, listByStatus: (statuses) => listed.filter((s) => statuses.includes(s.status)),
      get: (id) => (id === 'gone' ? null : repo.get(id)),
    };
    const reconciler = createSessionReconciler({ sessions: previewRepo, clock });
    expect(reconciler.reconcileOrphans()).toBe(1);
    expect(reconciler.hideBackgroundMetaSessions()).toBe(1);
    expect(saved.map((s) => [s.id, s.prompt])).toEqual([['running', 'full prompt'], ['meta', 'full meta prompt']]);
  });

  it('cancels running and created orphans, stamping an end time', () => {
    const { repo, saved } = fakeRepo([
      session({ id: 'running', status: 'running', endedAt: null }),
      session({ id: 'created', status: 'created', startedAt: null, endedAt: null }),
    ]);
    const count = createSessionReconciler({ sessions: repo, clock }).reconcileOrphans();
    expect(count).toBe(2);
    expect(repo.get('running')?.status).toBe('cancelled');
    expect(repo.get('running')?.endedAt).toBe(NOW);
    expect(repo.get('created')?.status).toBe('cancelled');
    expect(repo.get('created')?.endedAt).toBe(NOW);
    expect(saved).toHaveLength(2);
  });

  it('preserves an existing end time when present', () => {
    const existing = '2025-05-30T00:00:00.000Z';
    const { repo } = fakeRepo([
      session({ id: 'running', status: 'running', endedAt: existing }),
    ]);
    createSessionReconciler({ sessions: repo, clock }).reconcileOrphans();
    expect(repo.get('running')?.endedAt).toBe(existing);
  });

  it('skips a listed live session that ended before it was re-read', () => {
    const { repo, saved } = fakeRepo([session({ id: 'raced', status: 'running' })]);
    const raced: SessionRepo = { ...repo, get: (id) => ({ ...repo.get(id)!, status: 'completed' }) };
    expect(createSessionReconciler({ sessions: raced, clock }).reconcileOrphans()).toBe(0);
    expect(saved).toHaveLength(0);
  });

  it('leaves terminal sessions untouched', () => {
    const terminal: SessionStatus[] = ['completed', 'failed', 'cancelled'];
    const { repo, saved } = fakeRepo(
      terminal.map((status, i) => session({ id: `t${i}`, status })),
    );
    const count = createSessionReconciler({ sessions: repo, clock }).reconcileOrphans();
    expect(count).toBe(0);
    expect(saved).toHaveLength(0);
  });

  describe('hideBackgroundMetaSessions', () => {
    it('re-scopes feature-scoped meta sessions to internal', () => {
      const { repo, saved } = fakeRepo([
        session({ id: 'meta-feature', kind: 'meta', scope: 'feature', status: 'completed' }),
        session({ id: 'meta-default', kind: 'meta', status: 'completed' }),
      ]);
      const count = createSessionReconciler({
        sessions: repo,
        clock,
      }).hideBackgroundMetaSessions();
      expect(count).toBe(2);
      expect(repo.get('meta-feature')?.scope).toBe('internal');
      expect(repo.get('meta-default')?.scope).toBe('internal');
      expect(saved).toHaveLength(2);
    });

    it('leaves dev sessions and already-internal meta sessions untouched', () => {
      const { repo, saved } = fakeRepo([
        session({ id: 'dev', kind: 'dev', scope: 'feature', status: 'completed' }),
        session({
          id: 'meta-internal',
          kind: 'meta',
          scope: 'internal',
          status: 'completed',
        }),
      ]);
      const count = createSessionReconciler({
        sessions: repo,
        clock,
      }).hideBackgroundMetaSessions();
      expect(count).toBe(0);
      expect(repo.get('dev')?.scope).toBe('feature');
      expect(saved).toHaveLength(0);
    });
  });
});
