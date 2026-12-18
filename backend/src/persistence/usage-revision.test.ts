import { describe, it, expect } from 'vitest';
import { createDatabase } from './db/connection.js';
import { createUsageRevision } from './usage-revision.js';
import { createUsageRepo } from './usage-repo.js';
import { createSessionRepo } from './session-repo.js';
import { createRetainedUsageRepo } from './retained-usage-repo.js';
import { createUsageAttributionRepo } from './usage-attribution-repo.js';
import { createAggregateRepo } from './aggregate-repo.js';
import { createCachedAggregateReader } from '../aggregation/cached-aggregate-reader.js';
import { aggregationDefaults } from '../aggregation/config.js';
import type { Session } from '../session/session-contract.js';
import type { StoredUsage } from '../usage/usage-repo-port.js';

function turn(turnIndex: number, credits: number): StoredUsage {
  return {
    sessionId: 's1',
    featureId: 'f1',
    turnIndex,
    kind: 'dev',
    provider: 'copilot',
    requestedModel: 'auto',
    resolvedModel: 'gpt',
    operation: 'chat',
    inputTokens: 1,
    outputTokens: 2,
    reasoningOutputTokens: 0,
    cost: credits,
    credits,
    nanoAiu: 100,
    serviceRequestId: null,
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: '2025-01-01T00:00:01.000Z',
  };
}

const session: Session = {
  id: 's1',
  featureId: 'f1',
  name: null,
  provider: 'copilot',
  requestedModel: 'auto',
  resolvedModel: null,
  status: 'running',
  kind: 'dev',
  scope: 'feature',
  prompt: 'p',
  usageFilePath: 'usage/s1.jsonl',
  createdAt: '2025-01-01T00:00:00.000Z',
  startedAt: '2025-01-01T00:00:00.000Z',
  endedAt: null,
  exitCode: null,
};

function setup() {
  const db = createDatabase({ databasePath: ':memory:' });
  const revision = createUsageRevision(db);
  return { db, revision, sessions: createSessionRepo(db), usage: createUsageRepo(db) };
}

describe('usage-revision', () => {
  it('bumps on usage writes, moves, retention and session visibility changes only', () => {
    const { db, revision, sessions, usage } = setup();
    const seen = () => revision.current()!;
    let last = seen();
    const bumped = () => {
      const next = seen();
      const changed = next > last;
      last = next;
      return changed;
    };

    sessions.save(session);
    expect(bumped()).toBe(true);
    sessions.save({ ...session, status: 'completed', endedAt: '2025-01-01T00:01:00.000Z' });
    expect(bumped()).toBe(false);
    sessions.save({ ...session, scope: 'internal' });
    expect(bumped()).toBe(true);

    usage.saveAll([turn(0, 1)]);
    expect(bumped()).toBe(true);
    createUsageAttributionRepo(db).reassignSessionFeature('s1', 'f2');
    expect(bumped()).toBe(true);
    createRetainedUsageRepo(db).summarizeSession({
      sessionId: 's1', featureId: 'f2', featureName: 'F', sessionKind: 'dev', scope: 'feature',
      reason: 'session-deleted', retainedAt: '2025-01-02T00:00:00.000Z',
    });
    expect(bumped()).toBe(true);
    usage.deleteBySession('s1');
    expect(bumped()).toBe(true);
    sessions.delete('s1');
    expect(bumped()).toBe(true);

    const triggers = db.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'trigger' AND name LIKE '%meta_usage_records%'").all();
    expect(triggers).toHaveLength(3);
    db.close();
  });

  it('reports no revision while a transaction is open', () => {
    const { db, revision } = setup();
    db.exec('BEGIN');
    expect(revision.current()).toBeNull();
    db.exec('ROLLBACK');
    expect(revision.current()).toBe(0);
    db.close();
  });

  it('keeps cached rollups identical to fresh reads across writes', () => {
    const { db, revision, sessions, usage } = setup();
    const fresh = createAggregateRepo(db, aggregationDefaults);
    const cached = createCachedAggregateReader({ reader: fresh, revision, maxEntries: 10 });
    sessions.save(session);
    usage.saveAll([turn(0, 1)]);
    expect(cached.featureTotals('f1')).toEqual(fresh.featureTotals('f1'));
    expect(cached.workspaceTotals()).toEqual(fresh.workspaceTotals());
    usage.saveAll([turn(1, 2)]);
    expect(cached.featureTotals('f1').credits).toBe(3);
    expect(cached.workspaceTotals()).toEqual(fresh.workspaceTotals());
    sessions.save({ ...session, scope: 'internal' });
    expect(cached.workspaceTotals().sessions).toBe(0);
    db.close();
  });
});
