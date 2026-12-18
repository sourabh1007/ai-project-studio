import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { aggregationDefaults } from '../aggregation/config.js';
import { featureTreeDefaults } from '../feature-tree/config.js';
import { createFeatureTreeService } from '../feature-tree/feature-tree-service.js';
import { createFeatureService } from '../feature/feature-service.js';
import { createClock } from '../kernel/clock.js';
import { createIdGenerator } from '../kernel/id-generator.js';
import { createAggregateRepo } from '../persistence/aggregate-repo.js';
import { createDatabase } from '../persistence/db/connection.js';
import { createFeatureGroupsRepo } from '../persistence/feature-groups-repo.js';
import { createFeatureRepo } from '../persistence/feature-repo.js';
import { createMcpUsageRepo } from '../persistence/mcp-usage-repo.js';
import { createRepoRepo } from '../persistence/repo-repo.js';
import { createSessionRepo } from '../persistence/session-repo.js';
import { createSkillUsageRepo } from '../persistence/skill-usage-repo.js';
import { createSqliteUnitOfWork } from '../persistence/sqlite-unit-of-work.js';
import { createUsageAttributionRepo } from '../persistence/usage-attribution-repo.js';
import { createUsageRepo } from '../persistence/usage-repo.js';
import { createRepoService } from '../repo/repo-service.js';
import type { Session } from '../session/session-contract.js';
import type { StoredUsage } from '../usage/usage-repo-port.js';

const now = Date.parse('2026-09-10T06:30:00.000Z');
const clock = createClock(() => now);

function session(id: string, featureId: string, overrides: Partial<Session> = {}): Session {
  return {
    id, featureId, name: null, provider: 'copilot', requestedModel: 'auto', resolvedModel: null,
    status: 'running', kind: 'dev', scope: 'feature', groupId: null, orderIndex: 0, prompt: 'p',
    usageFilePath: `usage/${id}.jsonl`, createdAt: new Date(now).toISOString(),
    startedAt: null, endedAt: null, exitCode: null, ...overrides,
  };
}

function turn(sessionId: string, featureId: string, turnIndex: number, nanoAiu: number): StoredUsage {
  return {
    sessionId, featureId, turnIndex, kind: 'dev', provider: 'copilot', requestedModel: 'auto',
    resolvedModel: 'gpt', operation: 'inference', inputTokens: 10, outputTokens: 5,
    reasoningOutputTokens: 0, cost: 0, credits: 1, nanoAiu, serviceRequestId: null,
    startedAt: '2026-09-10T06:00:00.000Z', endedAt: '2026-09-10T06:00:01.000Z',
  };
}

describe('usage history follows moved sessions, groups and features', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => {
    db?.close();
    db = null;
  });

  function harness() {
    db = createDatabase({ databasePath: ':memory:' });
    const unitOfWork = createSqliteUnitOfWork(db);
    let n = 0;
    const repos = createRepoService({ repo: createRepoRepo(db), ids: createIdGenerator(() => `repo-${(n += 1)}`), clock });
    const groups = createFeatureGroupsRepo(db);
    const features = createFeatureService({
      repo: createFeatureRepo(db), ids: createIdGenerator(() => `feature-${(n += 1)}`), clock, repos, groups, unitOfWork,
    });
    const sessions = createSessionRepo(db);
    const attribution = createUsageAttributionRepo(db);
    let failAttribution = false;
    const tree = createFeatureTreeService({
      groups, sessions, features, unitOfWork,
      usage: {
        reassignSessionFeature(sessionId, featureId) {
          attribution.reassignSessionFeature(sessionId, featureId);
          if (failAttribution) throw new Error('disk full');
        },
      },
      ids: createIdGenerator(() => `group-${(n += 1)}`), clock, config: featureTreeDefaults,
    });
    const repo = (name: string) => repos.create({
      provider: 'github', remoteUrl: `https://github.com/acme/${name}.git`, name, localPath: `C:\\work\\${name}`, defaultBranch: 'main',
    });
    return {
      db, features, sessions, tree, groups, repo,
      usage: createUsageRepo(db),
      mcp: createMcpUsageRepo(db),
      skills: createSkillUsageRepo(db),
      aggregates: createAggregateRepo(db, aggregationDefaults),
      failAttribution: () => { failAttribution = true; },
    };
  }

  it('moves a session\'s usage totals to its new feature without double counting', () => {
    const h = harness();
    const repoA = h.repo('a');
    const from = h.features.create({ name: 'From', description: '', repoId: repoA.id });
    const to = h.features.create({ name: 'To', description: '', repoId: repoA.id });
    h.sessions.save(session('s1', from.id));
    h.usage.saveAll([turn('s1', from.id, 0, 100), turn('s1', from.id, 1, 50)]);
    h.mcp.record({ featureId: from.id, sessionId: 's1', provider: 'copilot', server: 'x', calls: 1, inputBytes: 1, outputBytes: 1, durationMs: 1, recordedAt: '2026-09-10T06:00:00.000Z' });
    h.skills.record({ eventId: 'e1', featureId: from.id, sessionId: 's1', provider: 'copilot', repoId: repoA.id, identity: 'k', name: 'k', source: 'ide', kind: 'invocation', scope: 'feature', inputTokens: null, outputTokens: null, nanoAiu: null, recordedAt: '2026-09-10T06:00:00.000Z' });
    const before = h.aggregates.workspaceTotals();

    h.tree.moveNode({ type: 'session', id: 's1', targetFeatureId: to.id, targetParentGroupId: null, targetIndex: 0 });

    expect(h.aggregates.featureTotals(from.id)).toMatchObject({ sessions: 0, nanoAiu: 0 });
    expect(h.aggregates.featureTotals(to.id)).toMatchObject({ sessions: 1, nanoAiu: 150 });
    expect(h.aggregates.workspaceTotals()).toEqual(before);
    expect(h.db.prepare('SELECT feature_id FROM mcp_server_usage').get()).toEqual({ feature_id: to.id });
    expect(h.db.prepare('SELECT feature_id FROM skill_usage').get()).toEqual({ feature_id: to.id });

    // A live tailer still reports the launch-time feature: new and corrected
    // turns land on the session's current feature instead of the old one.
    h.usage.saveAll([turn('s1', from.id, 1, 60), turn('s1', from.id, 2, 10)]);
    h.mcp.record({ featureId: from.id, sessionId: 's1', provider: 'copilot', server: 'x', calls: 1, inputBytes: 1, outputBytes: 1, durationMs: 1, recordedAt: '2026-09-10T06:00:00.000Z' });
    expect(h.aggregates.featureTotals(from.id)).toMatchObject({ nanoAiu: 0 });
    expect(h.aggregates.featureTotals(to.id)).toMatchObject({ nanoAiu: 170 });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM mcp_server_usage WHERE feature_id = ?').get(to.id)).toEqual({ n: 2 });
  });

  it('rolls back the placement and every re-attributed row when a move fails', () => {
    const h = harness();
    const repoA = h.repo('a');
    const from = h.features.create({ name: 'From', description: '', repoId: repoA.id });
    const to = h.features.create({ name: 'To', description: '', repoId: repoA.id });
    h.sessions.save(session('s1', from.id));
    h.usage.saveAll([turn('s1', from.id, 0, 100)]);
    h.failAttribution();

    expect(() => h.tree.moveNode({ type: 'session', id: 's1', targetFeatureId: to.id, targetParentGroupId: null, targetIndex: 0 }))
      .toThrow('disk full');

    expect(h.sessions.get('s1')?.featureId).toBe(from.id);
    expect(h.aggregates.featureTotals(from.id)).toMatchObject({ nanoAiu: 100 });
    expect(h.aggregates.featureTotals(to.id)).toMatchObject({ nanoAiu: 0 });
  });

  it('re-homes nested features into the repository their parent feature moved to', () => {
    const h = harness();
    const repoA = h.repo('a');
    const repoB = h.repo('b');
    const parent = h.features.create({ name: 'Parent', description: '', repoId: repoA.id });
    const child = h.features.create({ name: 'Child', description: '', repoId: repoA.id, parentFeatureId: parent.id });
    const folder = h.tree.createGroup({ featureId: parent.id, kind: 'subcategory', name: 'Folder' });
    const inFolder = h.features.create({ name: 'In folder', description: '', repoId: repoA.id, parentGroupId: folder.id });
    const grandchild = h.features.create({ name: 'Grandchild', description: '', repoId: repoA.id, parentFeatureId: inFolder.id });
    const bystander = h.features.create({ name: 'Bystander', description: '', repoId: repoA.id });

    h.features.moveFeature({ id: parent.id, targetRepoId: repoB.id, targetIndex: 0 });

    for (const feature of [parent, child, inFolder, grandchild]) {
      expect(h.features.get(feature.id).repoId).toBe(repoB.id);
    }
    expect(h.features.get(child.id).parentFeatureId).toBe(parent.id);
    expect(h.features.get(inFolder.id).parentGroupId).toBe(folder.id);
    expect(h.features.get(bystander.id).repoId).toBe(repoA.id);
  });

  it('moves a folder\'s sessions, usage and nested features to a feature in another repository', () => {
    const h = harness();
    const repoA = h.repo('a');
    const repoB = h.repo('b');
    const source = h.features.create({ name: 'Source', description: '', repoId: repoA.id });
    const target = h.features.create({ name: 'Target', description: '', repoId: repoB.id });
    const folder = h.tree.createGroup({ featureId: source.id, kind: 'subcategory', name: 'Folder' });
    const nested = h.features.create({ name: 'Nested', description: '', repoId: repoA.id, parentGroupId: folder.id });
    h.sessions.save(session('s1', source.id, { groupId: folder.id }));
    h.usage.saveAll([turn('s1', source.id, 0, 40)]);

    h.tree.moveNode({ type: 'group', id: folder.id, targetFeatureId: target.id, targetParentGroupId: null, targetIndex: 0 });

    expect(h.aggregates.featureTotals(source.id)).toMatchObject({ nanoAiu: 0 });
    expect(h.aggregates.featureTotals(target.id)).toMatchObject({ nanoAiu: 40 });
    expect(h.features.get(nested.id).repoId).toBe(repoB.id);
  });
});
