import { describe, expect, it } from 'vitest';
import { foldActivityUsage } from './activity-usage.js';
import type { OperationUsageRow } from './usage-rollup-contract.js';

const row = (patch: Partial<OperationUsageRow>): OperationUsageRow => ({
  purpose: null, label: null, agentId: null, operations: 1, billed: 1, nanoAiu: 0, inputTokens: 1, outputTokens: 1, ...patch,
});

describe('foldActivityUsage', () => {
  it('groups labels under their activity prefix, falling back to agent, purpose, then other', () => {
    const result = foldActivityUsage([
      row({ purpose: 'review', label: 'Review board · lens', operations: 3, billed: 2, nanoAiu: 10 }),
      row({ purpose: 'review', label: 'Review board · lens', agentId: 'x', nanoAiu: 5 }),
      row({ purpose: 'review', label: 'Review board · final', nanoAiu: 20 }),
      row({ agentId: 'bug-bash', purpose: 'agent', nanoAiu: 1 }),
      row({ purpose: 'feature_summary', nanoAiu: 1 }),
      row({ label: '  ', nanoAiu: 0 }),
      row({ agentId: 'solo', nanoAiu: 0 }),
    ]);
    expect(result.map((a) => a.activity)).toEqual(['Review board', 'Bug bash', 'Feature summary', 'Other background work', 'Solo']);
    expect(result[0]).toMatchObject({ operations: 5, unavailable: 1, nanoAiu: 35, inputTokens: 3, outputTokens: 3 });
    expect(result[0]!.details).toEqual([
      { label: 'Review board · lens', operations: 4, unavailable: 1, nanoAiu: 15 },
      { label: 'Review board · final', operations: 1, unavailable: 0, nanoAiu: 20 },
    ].sort((a, b) => b.nanoAiu - a.nanoAiu));
    expect(result[1]!.details[0]!.label).toBe('Agent');
    expect(result[3]!.details[0]!.label).toBe('  ');
    expect(result[4]!.details[0]!.label).toBe('Solo');
  });

  it('breaks ties by operations then name', () => {
    expect(foldActivityUsage([row({ label: 'B' }), row({ label: 'A' }), row({ label: 'A · x' }), row({ label: 'C', operations: 2, billed: 2 })])
      .map((a) => a.activity)).toEqual(['A', 'C', 'B']);
  });
});
