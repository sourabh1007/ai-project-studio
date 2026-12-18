import { describe, it, expect } from 'vitest';
import { createDatabase } from './db/connection.js';
import { createFeatureRepo } from './feature-repo.js';
import { createSessionRepo } from './session-repo.js';
import { createUsageRepo } from './usage-repo.js';
import { createUsageDetailRepo } from './usage-detail-repo.js';
import type { Session } from '../session/session-contract.js';
import type { StoredUsage } from '../usage/usage-repo-port.js';
import type { UsageDetailCursor } from '../usage-detail/usage-detail-service.js';

function usage(sessionId: string, turnIndex: number, startedAt: string): StoredUsage {
  return {
    sessionId,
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
    cost: 0.1,
    credits: 0.1,
    nanoAiu: 100,
    serviceRequestId: null,
    startedAt,
    endedAt: startedAt,
  };
}

function session(id: string, featureId: string, scope: Session['scope'] = 'feature'): Session {
  return {
    id,
    featureId,
    name: null,
    provider: 'copilot',
    requestedModel: 'auto',
    resolvedModel: null,
    status: 'completed',
    kind: 'dev',
    scope,
    prompt: 'p',
    usageFilePath: `usage/${id}.jsonl`,
    createdAt: '2025-01-01T00:00:00.000Z',
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: '2025-01-01T00:01:00.000Z',
    exitCode: 0,
  };
}

function seed() {
  const db = createDatabase({ databasePath: ':memory:' });
  const features = createFeatureRepo(db);
  for (const [id, repoId] of [['fa', 'r1'], ['fb', 'r1'], ['fc', 'r2']] as const) {
    features.create({ id, name: id, description: '', createdAt: '2025-01-01T00:00:00.000Z', summary: null, repoId });
  }
  const sessions = createSessionRepo(db);
  sessions.save(session('sb', 'fa'));
  sessions.save(session('sa', 'fa'));
  sessions.save(session('sc', 'fb'));
  sessions.save(session('sd', 'fc'));
  sessions.save(session('si', 'fa', 'internal'));
  const t = '2025-01-01T00:00:01.000Z';
  createUsageRepo(db).saveAll([
    usage('sb', 0, t),
    usage('sa', 1, t),
    usage('sa', 0, t),
    usage('sa', 2, 'not-a-date'),
    usage('sb', 1, 'also-bad'),
    usage('sb', 2, '2025-01-01T00:00:00.500+00:00'),
    // Session moved to fb after recording; membership follows the session row.
    { ...usage('sc', 0, '2025-01-01T00:00:00.000Z'), featureId: 'fa' },
    usage('sd', 0, '2025-01-01T00:00:00.000Z'),
    usage('si', 0, '2025-01-01T00:00:00.000Z'),
  ]);
  return { db, reader: createUsageDetailRepo(db) };
}

const keys = (rows: StoredUsage[]) => rows.map((row) => `${row.sessionId}:${row.turnIndex}`);
const after = (row: StoredUsage): UsageDetailCursor => ({
  startedAt: row.startedAt,
  sessionId: row.sessionId,
  turnIndex: row.turnIndex,
});

describe('usage-detail-repo', () => {
  it('orders a feature by start time, session id and turn, unparseable times last', () => {
    const { db, reader } = seed();
    const rows = reader.pageByFeature('fa', { after: null, limit: 100 });
    expect(keys(rows)).toEqual(['sb:2', 'sa:0', 'sa:1', 'sb:0', 'sa:2', 'sb:1']);
    expect(rows[0]).toEqual({ ...usage('sb', 2, '2025-01-01T00:00:00.500+00:00'), featureId: 'fa' });
    db.close();
  });

  it('pages a feature with a keyset cursor', () => {
    const { db, reader } = seed();
    const pages: string[][] = [];
    let cursor: UsageDetailCursor | null = null;
    for (;;) {
      const page: StoredUsage[] = reader.pageByFeature('fa', { after: cursor, limit: 4 });
      pages.push(keys(page));
      if (page.length < 4) break;
      cursor = after(page[page.length - 1]!);
    }
    expect(pages).toEqual([['sb:2', 'sa:0', 'sa:1', 'sb:0'], ['sa:2', 'sb:1']]);
    db.close();
  });

  it('expands a repo through its features and current session placement', () => {
    const { db, reader } = seed();
    expect(keys(reader.pageByRepo('r1', { after: null, limit: 3 }))).toEqual(['sc:0', 'sb:2', 'sa:0']);
    const rest = reader.pageByRepo('r1', {
      after: { startedAt: '2025-01-01T00:00:01.000Z', sessionId: 'sa', turnIndex: 0 },
      limit: 100,
    });
    expect(keys(rest)).toEqual(['sa:1', 'sb:0', 'sa:2', 'sb:1']);
    expect(reader.pageByRepo('r2', { after: null, limit: 100 }).map((row) => row.sessionId)).toEqual(['sd']);
    expect(reader.pageByRepo('none', { after: null, limit: 100 })).toEqual([]);
    db.close();
  });
});
