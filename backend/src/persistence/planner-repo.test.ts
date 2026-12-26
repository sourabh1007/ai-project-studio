import { describe, it, expect } from 'vitest';
import { createDatabase } from './db/connection.js';
import { createPlannerRepo } from './planner-repo.js';
import type { PlannerTask } from '../planner/planner-contract.js';

function task(overrides: Partial<PlannerTask> = {}): PlannerTask {
  return {
    id: 't1',
    title: 'A task',
    notes: 'notes',
    priority: 'p2',
    status: 'open',
    kind: 'task',
    prUrl: '',
    date: '2026-02-10',
    repoId: null,
    launchKind: null,
    featureId: null,
    sessionId: null,
    launchLabel: null,
    backloggedAt: null,
    createdAt: '2026-02-10T08:00:00.000Z',
    updatedAt: '2026-02-10T08:00:00.000Z',
    ...overrides,
  };
}

describe('planner-repo', () => {
  it('bounds listing by an inclusive date range and limit through the date index', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);
    for (const [id, date] of [['a', '2026-01-01'], ['b', '2026-01-15'], ['c', '2026-02-01']]) repo.create(task({ id, date }));
    expect(repo.list({ from: '2026-01-01', to: '2026-01-31' }).map((t) => t.id)).toEqual(['b', 'a']);
    expect(repo.list({ limit: 1 }).map((t) => t.id)).toEqual(['c']);
    expect(repo.list({ from: null, to: null, limit: null }).map((t) => t.id)).toEqual(['c', 'b', 'a']);
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM planner_tasks t
      WHERE t.date >= '2026-01-01' AND t.date <= '2026-01-31' ORDER BY t.date DESC, t.created_at DESC, t.id LIMIT 10`)
      .all().map((row) => String((row as { detail: string }).detail)).join('\n');
    expect(plan).toContain('idx_planner_tasks_date');
    db.close();
  });
  it('creates, reads and lists tasks newest date first', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);

    repo.create(task({ id: 'old', date: '2025-01-01' }));
    repo.create(task({ id: 'new', date: '2026-05-05' }));
    repo.create(
      task({
        id: 'pr',
        kind: 'pr',
        prUrl: 'https://github.com/o/r/pull/9',
        date: '2026-05-05',
        createdAt: '2026-05-05T10:00:00.000Z',
      }),
    );

    expect(repo.get('old')).toEqual(task({ id: 'old', date: '2025-01-01' }));
    expect(repo.get('missing')).toBeNull();
    // Same date => most recently created first (pr created after new).
    expect(repo.list().map((t) => t.id)).toEqual(['pr', 'new', 'old']);
  });

  it('updates all mutable fields', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);
    repo.create(task());

    repo.update(
      task({
        title: 'changed',
        notes: 'new notes',
        priority: 'p0',
        status: 'done',
        kind: 'pr',
        prUrl: 'https://x/pull/1',
        date: '2024-12-31',
        repoId: 'repo-1',
        launchKind: 'session',
        featureId: 'feat-1',
        sessionId: 'sess-1',
        launchLabel: 'Fix the bug',
        backloggedAt: '2026-02-09',
        updatedAt: '2026-02-11T08:00:00.000Z',
      }),
    );

    expect(repo.get('t1')).toEqual(
      task({
        title: 'changed',
        notes: 'new notes',
        priority: 'p0',
        status: 'done',
        kind: 'pr',
        prUrl: 'https://x/pull/1',
        date: '2024-12-31',
        repoId: 'repo-1',
        launchKind: 'session',
        featureId: 'feat-1',
        sessionId: 'sess-1',
        launchLabel: 'Fix the bug',
        backloggedAt: '2026-02-09',
        updatedAt: '2026-02-11T08:00:00.000Z',
      }),
    );
  });

  it('round-trips the launch fields on create', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);
    repo.create(
      task({
        repoId: 'r1',
        launchKind: 'review',
        featureId: 'f1',
        sessionId: null,
        launchLabel: 'Review PR #9',
      }),
    );
    expect(repo.get('t1')).toEqual(
      task({
        repoId: 'r1',
        launchKind: 'review',
        featureId: 'f1',
        sessionId: null,
        launchLabel: 'Review PR #9',
      }),
    );
  });

  it('deletes a task', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);
    repo.create(task());
    repo.delete('t1');
    expect(repo.get('t1')).toBeNull();
  });

  it('clears the launch link of every task that opened a deleted feature', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);
    repo.create(
      task({ id: 'a', launchKind: 'agent', featureId: 'feat-1', launchLabel: 'Plan' }),
    );
    repo.create(
      task({
        id: 'b',
        launchKind: 'session',
        featureId: 'feat-1',
        sessionId: 'sess-1',
        launchLabel: 'Work',
      }),
    );
    repo.create(
      task({ id: 'c', launchKind: 'review', featureId: 'feat-2', launchLabel: 'Review' }),
    );

    repo.clearLaunchByFeature('feat-1');

    expect(repo.get('a')).toMatchObject({
      launchKind: null, featureId: null, sessionId: null, launchLabel: null,
    });
    expect(repo.get('b')).toMatchObject({
      launchKind: null, featureId: null, sessionId: null, launchLabel: null,
    });
    // An unrelated feature's task keeps its link.
    expect(repo.get('c')).toMatchObject({
      launchKind: 'review', featureId: 'feat-2', launchLabel: 'Review',
    });
  });

  it('clears the launch link of a task whose session was deleted', () => {
    const db = createDatabase({ databasePath: ':memory:' });
    const repo = createPlannerRepo(db);
    repo.create(
      task({
        id: 'a',
        launchKind: 'session',
        featureId: 'feat-1',
        sessionId: 'sess-1',
        launchLabel: 'Work',
      }),
    );
    repo.create(
      task({
        id: 'b',
        launchKind: 'session',
        featureId: 'feat-2',
        sessionId: 'sess-2',
        launchLabel: 'Other',
      }),
    );

    repo.clearLaunchBySession('sess-1');

    expect(repo.get('a')).toMatchObject({
      launchKind: null, featureId: null, sessionId: null, launchLabel: null,
    });
    expect(repo.get('b')).toMatchObject({
      launchKind: 'session', featureId: 'feat-2', sessionId: 'sess-2',
    });
  });
});
