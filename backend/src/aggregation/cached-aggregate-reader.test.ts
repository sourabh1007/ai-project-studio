import { describe, it, expect, vi } from 'vitest';
import { createCachedAggregateReader } from './cached-aggregate-reader.js';
import type { AggregateReader, UsageTotals } from './aggregation-contract.js';

const totals = (credits: number): UsageTotals => ({
  sessions: 1, inputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0, cost: credits, credits, nanoAiu: 1,
});

function harness(maxEntries = 10) {
  let credits = 1;
  const reader: AggregateReader = {
    featureTotals: vi.fn(() => totals(credits)),
    byModel: vi.fn(() => [{ model: 'm', ...totals(credits) }]),
    byProvider: vi.fn(() => []),
    byDay: vi.fn(() => []),
    bySession: vi.fn(() => []),
    warmAgentSessions: vi.fn(() => []),
    byMcpServer: vi.fn(() => []),
    retainedTotals: vi.fn(() => totals(0)),
    workspaceTotals: vi.fn(() => totals(credits)),
  };
  let revision: number | null = 0;
  const cached = createCachedAggregateReader({ reader, revision: { current: () => revision }, maxEntries });
  return {
    reader,
    cached,
    write: (next: number) => {
      credits = next;
      revision = (revision ?? 0) + 1;
    },
    openTransaction: () => { revision = null; },
  };
}

describe('cached-aggregate-reader', () => {
  it('serves identical copies until the usage revision changes', () => {
    const { reader, cached, write } = harness();
    const first = cached.workspaceTotals();
    first.credits = 999;
    expect(cached.workspaceTotals()).toEqual(totals(1));
    expect(reader.workspaceTotals).toHaveBeenCalledTimes(1);
    write(5);
    expect(cached.workspaceTotals()).toEqual(totals(5));
    expect(reader.workspaceTotals).toHaveBeenCalledTimes(2);
  });

  it('caches each per-feature method by feature id and always reads MCP through', () => {
    const { reader, cached } = harness(20);
    for (let i = 0; i < 2; i += 1) {
      for (const id of ['f1', 'f2']) {
        cached.featureTotals(id);
        cached.byModel(id);
        cached.byProvider(id);
        cached.byDay(id);
        cached.bySession(id);
        cached.warmAgentSessions(id);
        cached.retainedTotals(id);
        cached.byMcpServer(id);
      }
    }
    for (const method of ['featureTotals', 'byModel', 'byProvider', 'byDay', 'bySession', 'warmAgentSessions', 'retainedTotals'] as const) {
      expect(reader[method]).toHaveBeenCalledTimes(2);
    }
    expect(reader.byMcpServer).toHaveBeenCalledTimes(4);
    expect(reader.byModel).toHaveBeenCalledWith('f2');
  });

  it('evicts the least recently used entry beyond the bound', () => {
    const { reader, cached } = harness(2);
    cached.featureTotals('a');
    cached.featureTotals('b');
    cached.featureTotals('a');
    cached.featureTotals('c');
    cached.featureTotals('a');
    expect(reader.featureTotals).toHaveBeenCalledTimes(3);
    cached.featureTotals('b');
    expect(reader.featureTotals).toHaveBeenCalledTimes(4);
  });

  it('reads through while a transaction is open', () => {
    const { reader, cached, openTransaction } = harness();
    openTransaction();
    cached.workspaceTotals();
    cached.workspaceTotals();
    expect(reader.workspaceTotals).toHaveBeenCalledTimes(2);
  });
});
