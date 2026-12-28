import { describe, expect, it } from 'vitest';
import { createDatabase } from './db/connection.js';
import { createUsageRepo } from './usage-repo.js';
import { createMetaUsageRepo } from './meta-usage-repo.js';
import { createSessionRepo } from './session-repo.js';
import { createUsageRollupRepo } from './usage-rollup-repo.js';
import { createMcpUsageRepo } from './mcp-usage-repo.js';
import { ideUsageDefaults } from '../ide-usage/config.js';
import type { StoredUsage } from '../usage/usage-repo-port.js';
import type { Session } from '../session/session-contract.js';

function usage(overrides: Partial<StoredUsage>): StoredUsage {
  return {
    sessionId: 's1',
    featureId: 'f1',
    turnIndex: 0,
    kind: 'dev',
    provider: 'github',
    requestedModel: 'auto',
    resolvedModel: 'gpt-5.4',
    operation: 'chat',
    inputTokens: 100,
    outputTokens: 20,
    reasoningOutputTokens: 5,
    cost: 0.3,
    credits: 1,
    nanoAiu: 1000,
    serviceRequestId: 'req',
    startedAt: '2026-01-01T00:00:02.000Z',
    endedAt: '2026-01-01T00:00:03.000Z',
    ...overrides,
  };
}

it('pages a single indexed UTC day with live, deleted and unknown-billing sessions and excludes IDE/provider records', () => {
  const db = createDatabase({ databasePath: ':memory:' });
  try {
    const repo = createUsageRollupRepo(db, ideUsageDefaults);
    createSessionRepo(db).save(session('a-live', 'feature', 'dev'));
    createSessionRepo(db).save(session('c-ide', 'internal', 'meta'));
    createUsageRepo(db).saveAll([
      usage({ sessionId: 'a-live' }), usage({ sessionId: 'a-live', turnIndex: 1 }),
      usage({ sessionId: 'c-ide' }), usage({ sessionId: 'd-agency', provider: 'agency' }),
      usage({ sessionId: 'old', startedAt: '2025-12-31T23:59:59.999Z' }),
      usage({ sessionId: 'new', startedAt: '2026-01-02T00:00:00.000Z' }),
    ]);
    insertRetained(db, { id: 'keep', session_id: 'b-gone', day: '2026-01-01', nano_aiu: null });
    insertRetained(db, { id: 'ide', session_id: 'e-ide', day: '2026-01-01', scope: 'internal' });
    insertRetained(db, { id: 'agency', session_id: 'f-agency', day: '2026-01-01', provider: 'agency' });
    const query = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z', after: null, limit: 1, excludeProviderId: 'agency' };
    const first = repo.workspaceSessions(query);
    expect(first).toMatchObject({ items: [{ sessionId: 'a-live', available: true, retained: false, inputTokens: 200, nanoAiu: 2000 }], nextCursor: 'a-live' });
    const last = repo.workspaceSessions({ ...query, after: first.nextCursor });
    expect(last).toMatchObject({ items: [{ sessionId: 'b-gone', available: false, retained: true, nanoAiu: null }], nextCursor: null });
    expect(repo.workspaceSessions({ ...query, after: 'z' })).toEqual({ items: [], nextCursor: null });
    expect(repo.workspaceSessions({ ...query, excludeProviderId: undefined, limit: 100 }).items.map((item) => item.sessionId))
      .toEqual(['a-live', 'b-gone', 'd-agency', 'f-agency']);
  } finally { db.close(); }
});

it('bounds all day sources by an exclusive UTC window and preserves retained billing', () => {
  const db = createDatabase({ databasePath: ':memory:' });
  try {
    const repo = createUsageRollupRepo(db, ideUsageDefaults);
    createUsageRepo(db).saveAll([usage({}), usage({ turnIndex: 1, startedAt: '2026-02-01T00:00:00.000Z' })]);
    insertRetained(db, { id: 'keep', day: '2026-01-02' });
    insertRetained(db, { id: 'old', day: '2025-12-01' });
    insertRetained(db, { id: 'internal', day: '2026-01-03', source: 'meta', scope: 'internal' });
    const window = { from: '2026-01-01', to: '2026-02-01' };
    expect(repo.workspaceDays(window).map((row) => row.day)).toEqual(['2026-01-01', '2026-01-02']);
    expect(repo.featureDays('f1', window).map((row) => row.day)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(repo.ideDays(window).map((row) => row.day)).toEqual(['2026-01-03']);
    expect(repo.featureDays('missing', window)).toEqual([]);
    const mcp = createMcpUsageRepo(db);
    for (const scope of ['feature', 'internal'] as const) for (const at of ['2025-12-31', '2026-01-02', '2026-02-01']) {
      mcp.recordObserved({ featureId: 'f1', sessionId: 'mcp-session', provider: 'copilot', server: 'tools', tool: 'read',
        callId: `${scope}/${at}`, origin: 'configured', scope, recordedAt: `${at}T00:00:00.000Z` });
    }
    expect(repo.workspaceMcpServers(window)).toMatchObject([{ calls: 1, tools: [{ calls: 1 }] }]);
    expect(repo.ideMcpServers(window)).toMatchObject([{ calls: 1, tools: [{ calls: 1 }] }]);
    expect(repo.featureMcpServers('f1', window)).toMatchObject([{ calls: 2, tools: [{ calls: 2 }] }]);
  } finally { db.close(); }
});

function session(id: string, scope: Session['scope'], kind: Session['kind']): Session {
  return {
    id,
    featureId: 'f1',
    name: null,
    provider: 'github',
    requestedModel: 'auto',
    resolvedModel: null,
    status: 'completed',
    kind,
    scope,
    prompt: 'p',
    usageFilePath: `usage/${id}.jsonl`,
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:01:00.000Z',
    exitCode: 0,
  };
}

function insertRetained(
  db: ReturnType<typeof createDatabase>,
  overrides: Record<string, unknown>,
): void {
  const cols = {
    id: 'r1',
    feature_id: 'f1',
    feature_name: 'Gone',
    session_id: 'deleted',
    session_kind: 'dev',
    scope: 'feature',
    source: 'cli',
    reason: 'feature-deleted',
    provider: 'github',
    resolved_model: 'gpt-5.4',
    day: '2025-12-01',
    sessions: 1,
    input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    cost: 0,
    credits: 7,
    nano_aiu: 0,
    purpose: null,
    label: null,
    retained_at: '2025-12-02T00:00:00.000Z',
    ...overrides,
  };
  db.prepare(
    `INSERT INTO retained_usage (
      id, feature_id, feature_name, session_id, session_kind, scope, source,
      reason, provider, resolved_model, day, sessions, input_tokens,
      output_tokens, reasoning_output_tokens, cost, credits, nano_aiu,
      purpose, label, retained_at
    ) VALUES (
      $id, $feature_id, $feature_name, $session_id, $session_kind, $scope, $source,
      $reason, $provider, $resolved_model, $day, $sessions, $input_tokens,
      $output_tokens, $reasoning_output_tokens, $cost, $credits, $nano_aiu,
      $purpose, $label, $retained_at
    )`,
  ).run(cols);
}

function insertMcp(
  db: ReturnType<typeof createDatabase>,
  overrides: Record<string, unknown>,
): void {
  const cols = {
    feature_id: 'f1',
    session_id: 's1',
    provider: 'github',
    server: 'srv',
    calls: 1,
    input_bytes: 10,
    output_bytes: 20,
    duration_ms: 5,
    recorded_at: '2026-01-01T00:00:04.000Z',
    ...overrides,
  };
  db.prepare(
    `INSERT INTO mcp_server_usage (
      feature_id, session_id, provider, server, calls,
      input_bytes, output_bytes, duration_ms, recorded_at
    ) VALUES (
      $feature_id, $session_id, $provider, $server, $calls,
      $input_bytes, $output_bytes, $duration_ms, $recorded_at
    )`,
  ).run(cols);
}

function seed() {
  const db = createDatabase({ databasePath: ':memory:' });
  const sessions = createSessionRepo(db);
  sessions.save(session('s1', 'feature', 'dev'));
  sessions.save(session('s5', 'internal', 'meta'));
  createUsageRepo(db).saveAll([
    usage({ sessionId: 's1', credits: 1 }),
    usage({ sessionId: 's5', kind: 'meta', credits: 500, startedAt: '2026-01-02T00:00:00.000Z' }),
  ]);
  createMetaUsageRepo(db).save({
    sessionId: 'warm-1',
    featureId: 'f1',
    providerId: 'copilot',
    requestedModel: 'auto',
    resolvedModel: 'gpt-5.4',
    transport: 'warm-acp',
    providerSessionId: 'p1',
    purpose: 'review',
    label: null,
    inputTokens: 1,
    outputTokens: 1,
    nanoAiu: 42,
    credits: 3,
    capturedAt: '2026-01-03T00:00:00.000Z',
  });
  insertRetained(db, { id: 'r-cli', source: 'cli', scope: 'feature', credits: 7 });
  insertRetained(db, { id: 'r-meta', source: 'meta', scope: 'internal', credits: 9, session_id: 'del2' });
  // MCP tool-call I/O: a dev-session server, a meta-session server, and an
  // unattributed (NULL session) server — to exercise the scope predicates.
  insertMcp(db, { session_id: 's1', server: 'github', calls: 2 });
  insertMcp(db, { session_id: 's5', server: 'azure', calls: 5 });
  insertMcp(db, { session_id: null, server: 'ambient', calls: 1 });
  return { db, reader: createUsageRollupRepo(db, ideUsageDefaults) };
}

function totalCredits(rows: { credits: number | null }[]): number {
  return rows.reduce((sum, row) => sum + (row.credits ?? 0), 0);
}

describe('createUsageRollupRepo', () => {
  it('workspace excludes internal + meta but keeps retained feature usage', () => {
    const { db, reader } = seed();
    const rows = reader.workspaceDays();
    // s1 (1) + retained cli feature (7); NOT s5 internal (500), NOT meta records/retained-meta.
    expect(totalCredits(rows)).toBeCloseTo(8);
    db.close();
  });

  it('ide includes meta-kind turns, all warm-ACP records and retained IDE usage', () => {
    const { db, reader } = seed();
    const rows = reader.ideDays();
    // s5 meta turn (500) + warm record (3) + retained meta (9).
    expect(totalCredits(rows)).toBeCloseTo(512);
    db.close();
  });

  it('keeps the known partial AIC of a day with an unavailable warm charge', () => {
    const { db, reader } = seed();
    createMetaUsageRepo(db).save({
      sessionId: 'warm-2', featureId: 'f1', providerId: 'copilot', requestedModel: 'auto', resolvedModel: 'gpt-5.4',
      transport: 'warm-acp', providerSessionId: 'p2', purpose: 'review', label: null, inputTokens: 1, outputTokens: 1,
      nanoAiu: null, credits: null, capturedAt: '2026-01-03T00:00:00.000Z',
    });
    const day = reader.ideDays().find((row) => row.day === '2026-01-03')!;
    expect(day).toMatchObject({ credits: null, knownCredits: 3, knownNanoAiu: 42, unavailableCharges: 1 });
    expect(reader.ideDays().find((row) => row.day === '2026-01-02')).not.toHaveProperty('unavailableCharges');
    db.close();
  });

  it('feature rolls up every source attributed to the feature', () => {
    const { db, reader } = seed();
    const rows = reader.featureDays('f1');
    // s1 (1) + s5 (500) + warm record (3) + retained cli (7). retained-meta belongs
    // to a different (deleted) session but same feature_id f1, so +9.
    expect(totalCredits(rows)).toBeCloseTo(520);
    expect(reader.featureDays('other')).toEqual([]);
    db.close();
  });

  it('workspace MCP keeps non-internal + unattributed servers, drops meta', () => {
    const { db, reader } = seed();
    const rows = reader.workspaceMcpServers();
    // github (dev session s1) + ambient (NULL session); NOT azure (meta session s5).
    expect(rows.map((r) => r.server)).toEqual(['ambient', 'github']);
    expect(rows.reduce((n, r) => n + r.calls, 0)).toBe(3);
    db.close();
  });

  it('ide MCP keeps only servers driven by metasessions', () => {
    const { db, reader } = seed();
    const rows = reader.ideMcpServers();
    // azure (meta session s5) only; s1 is a dev turn, ambient has no session.
    expect(rows.map((r) => r.server)).toEqual(['azure']);
    expect(rows[0].calls).toBe(5);
    db.close();
  });

  it('feature MCP rolls up every server tagged with the feature id', () => {
    const { db, reader } = seed();
    expect(reader.featureMcpServers('f1').map((r) => r.server)).toEqual([
      'ambient',
      'azure',
      'github',
    ]);
    expect(reader.featureMcpServers('other')).toEqual([]);
    db.close();
  });

  it('merges observed and proxy calls within workspace and legacy meta scopes', () => {
    const { db, reader } = seed();
    const repo = createMcpUsageRepo(db);
    const base = {
      featureId: 'f1', provider: 'github', tool: '', callId: 'call-1',
      origin: 'configured' as const, recordedAt: '2026-01-01T00:00:00.000Z',
    };
    repo.recordObserved({ ...base, sessionId: 's1', server: 'github', scope: 'feature' });
    repo.recordObserved({ ...base, sessionId: 's5', server: 'azure', scope: 'internal' });
    repo.recordObserved({
      ...base, sessionId: 'warm-provider', server: 'azure', scope: 'internal',
      origin: 'built-in',
    });
    expect(reader.workspaceMcpServers().find((row) => row.server === 'github')).toMatchObject({
      provider: 'github', origin: 'configured', calls: 2,
      inputBytes: 10, outputBytes: 20, durationMs: 5,
      inputTokens: null, outputTokens: null, nanoAiu: null, credits: null,
      attribution: 'unavailable',
    });
    expect(reader.ideMcpServers()).toEqual([{
      provider: 'github', server: 'azure', origin: 'unknown', calls: 6,
      inputBytes: 10, outputBytes: 20, durationMs: 5,
      inputTokens: null, outputTokens: null, nanoAiu: null, credits: null,
      attribution: 'unavailable', tools: [],
      firstCallAt: '2026-01-01T00:00:00.000Z', lastCallAt: '2026-01-01T00:00:04.000Z',
    }]);
    expect(reader.featureMcpServers('f1').find((row) => row.server === 'azure')?.calls).toBe(6);
    db.close();
  });
});

it('groups background operations by purpose, label and agent with known AIC and unbilled counts', () => {
  const db = createDatabase({ databasePath: ':memory:' });
  try {
    const insert = db.prepare(`INSERT INTO meta_operations (operation_id, correlation_json, feature_id, outcome, purpose, label, usage_json, created_at, updated_at)
      VALUES (?, ?, 'f', ?, ?, ?, ?, ?, ?)`);
    const at = '2026-01-02T00:00:00.000Z';
    insert.run('o1', '{"agentId":"review-board"}', 'returned', 'review', 'Review board · lens', '{"nanoAiu":5,"inputTokens":2,"outputTokens":3}', at, at);
    insert.run('o2', '{"agentId":"review-board"}', 'returned', 'review', 'Review board · lens', null, at, at);
    insert.run('o3', null, 'not-dispatched', 'review', 'Review board · lens', null, at, at);
    insert.run('o4', null, 'returned', 'summary', null, '{"nanoAiu":1}', '2025-01-01T00:00:00.000Z', at);
    const rows = createUsageRollupRepo(db, ideUsageDefaults).ideOperations({ from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' });
    expect(rows).toEqual([{ purpose: 'review', label: 'Review board · lens', agentId: 'review-board', operations: 2, billed: 1, nanoAiu: 5, inputTokens: 2, outputTokens: 3 }]);
  } finally {
    db.close();
  }
});
