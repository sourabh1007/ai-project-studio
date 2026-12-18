import { describe, it, expect } from 'vitest';
import { createUsageDetailService, usageDetailCursorOf, type UsageDetailPageQuery } from './usage-detail-service.js';
import { ValidationError } from '../kernel/error-types.js';
import type { StoredUsage } from '../usage/usage-repo-port.js';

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

function harness() {
  const calls: Array<{ scope: string; id: string; query: UsageDetailPageQuery }> = [];
  const row = usage('s1', 0, '2025-01-01T00:00:01.000Z');
  const service = createUsageDetailService({
    usage: { listBySession: (id) => (id === 's1' ? [row] : []) },
    reader: {
      pageByFeature: (id, query) => {
        calls.push({ scope: 'feature', id, query });
        return [row];
      },
      pageByRepo: (id, query) => {
        calls.push({ scope: 'repo', id, query });
        return [row];
      },
    },
    config: { defaultPageSize: 100, maxPageSize: 500 },
  });
  return { service, calls, row };
}

describe('usage-detail-service', () => {
  it('returns a session\'s per-turn usage unchanged', () => {
    const { service, row } = harness();
    expect(service.forSession('s1')).toEqual([row]);
    expect(service.forSession('other')).toEqual([]);
  });

  it('reads the first feature page with the default limit', () => {
    const { service, calls, row } = harness();
    expect(service.forFeature('f1')).toEqual([row]);
    expect(service.forFeature('f1', { limit: '', cursor: '' })).toEqual([row]);
    expect(calls).toEqual([
      { scope: 'feature', id: 'f1', query: { after: null, limit: 100 } },
      { scope: 'feature', id: 'f1', query: { after: null, limit: 100 } },
    ]);
  });

  it('decodes the cursor of the last row and clamps the limit for repo pages', () => {
    const { service, calls } = harness();
    const cursor = usageDetailCursorOf(usage('s9', 3, '2025-01-01T00:00:02.000Z'));
    service.forRepo('r1', { limit: '9999', cursor });
    service.forRepo('r1', { limit: '7' });
    expect(calls).toEqual([
      {
        scope: 'repo',
        id: 'r1',
        query: { after: { startedAt: '2025-01-01T00:00:02.000Z', sessionId: 's9', turnIndex: 3 }, limit: 500 },
      },
      { scope: 'repo', id: 'r1', query: { after: null, limit: 7 } },
    ]);
  });

  it.each(['0', '-1', '1.5', 'abc'])('rejects an invalid limit %s', (limit) => {
    const { service } = harness();
    expect(() => service.forFeature('f1', { limit })).toThrow(ValidationError);
  });

  it.each(['not json', '{}', '["a","b"]', '[1,"b",2]', '["a",2,2]', '["a","b",1.5]'])(
    'rejects a malformed cursor %s',
    (cursor) => {
      const { service } = harness();
      expect(() => service.forRepo('r1', { cursor })).toThrow(ValidationError);
    },
  );
});