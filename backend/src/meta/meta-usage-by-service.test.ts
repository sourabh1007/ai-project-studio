import { describe, expect, it } from 'vitest';
import { aggregateMetaUsage, metaServiceName, type MetaUsageRow } from './meta-usage-by-service.js';

const row = (overrides: Partial<MetaUsageRow>): MetaUsageRow => ({
  purpose: null, label: null, agentId: null, state: 'completed', transport: 'warm-acp',
  inputTokens: 10, outputTokens: 2, credits: 0.5, startedAt: '2026-12-09T10:00:00.000Z', finishedAt: '2026-12-09T10:00:02.000Z',
  ...overrides,
});

describe('metaServiceName', () => {
  it('prefers the label prefix, then a specific purpose, then the agent', () => {
    expect(metaServiceName(row({ label: 'Review board · security', purpose: 'x' }))).toBe('Review board');
    expect(metaServiceName(row({ purpose: 'planner-work_tracking' }))).toBe('Planner work tracking');
    expect(metaServiceName(row({ purpose: 'general', agentId: 'review-board' }))).toBe('Review board');
    expect(metaServiceName(row({ label: '  ', purpose: '  ' }))).toBe('Other');
    expect(metaServiceName(row({ agentId: 'bug-bash' }))).toBe('Bug bash');
  });
});

describe('aggregateMetaUsage', () => {
  it('groups turns by service with failures, warm/cold split, tokens, credits and mean duration', () => {
    const summary = aggregateMetaUsage([
      row({ label: 'Review board · security' }),
      row({ label: 'Review board · testing', state: 'failed', transport: 'session', credits: 0.26, finishedAt: null }),
      row({ label: 'Review board', state: 'running', transport: 'unknown', startedAt: null }),
      row({ label: 'PR review · problem', state: 'interrupted', finishedAt: '2026-12-09T09:00:00.000Z' }),
      row({ label: 'Alpha', inputTokens: 1 }),
    ], 24);
    expect(summary.hours).toBe(24);
    expect(summary.services.map((service) => service.service)).toEqual(['Review board', 'Alpha', 'PR review']);
    expect(summary.services[0]).toEqual({
      service: 'Review board', turns: 3, failed: 1, running: 1, warm: 1, cold: 1,
      inputTokens: 30, outputTokens: 6, credits: 1.26, avgDurationMs: 2000,
    });
    expect(summary.services[2]).toMatchObject({ failed: 1, avgDurationMs: null });
    expect(summary.totals).toEqual({ turns: 5, failed: 2, running: 1, warm: 3, cold: 1, inputTokens: 41, outputTokens: 10, credits: 2.26 });
  });

  it('summarises nothing as empty', () => {
    expect(aggregateMetaUsage([], 1)).toEqual({ hours: 1, services: [],
      totals: { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 } });
  });
});
