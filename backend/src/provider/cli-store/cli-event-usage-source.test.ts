import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { createCliEventUsageSource, isTranscriptUsageCursor, preferTranscriptUsage } from './cli-event-usage-source.js';
import type { UsageCaptureRead } from '../../usage/usage-capture-contract.js';

const context = { featureId: 'f', provider: 'copilot', requestedModel: 'auto' };
const record = (id: string, usage: Record<string, unknown>): string =>
  JSON.stringify({ type: 'session.usage_record', id, timestamp: `2026-01-01T00:00:0${id.length}Z`, data: { usage } });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function source(files: Record<string, string | Error>, sizes: Record<string, number> = {}) {
  let now = 1_000;
  const readFile = vi.fn(async (path: string) => {
    const value = files[path]!;
    if (value instanceof Error) throw value;
    return value;
  });
  const usage = createCliEventUsageSource({
    sessionStateDir: 'state',
    size: async (path) => sizes[path] ?? (path in files ? 10 : null),
    readFile,
    now: () => now,
    refreshMs: 100,
    maxEntries: 2,
  });
  return { usage, readFile, advance: (ms: number) => { now += ms; } };
}

const path = (id: string): string => join('state', id, 'events.jsonl');
const ready = (read: UsageCaptureRead) => read as Extract<UsageCaptureRead, { status: 'ready' }>;

describe('createCliEventUsageSource', () => {
  it('loads transcript usage asynchronously and pages primary-agent requests', async () => {
    const { usage, readFile, advance } = source({ [path('s1')]: [
      record('a', { model: 'gpt', inputTokens: 10, outputTokens: 2, reasoningTokens: 1, initiator: 'user',
        copilotUsage: { totalNanoAiu: 2_000_000_000 } }),
      record('bb', { inputTokens: -1, outputTokens: 'x', initiator: 'agent' }),
      record('ccc', { initiator: 'sub-agent', copilotUsage: { totalNanoAiu: 9 } }),
      JSON.stringify({ type: 'x', 'session.usage_record': 1, id: 'd', timestamp: 't', data: { usage: {} } }),
      '{"type":"session.usage_record","broken',
      '{"type":"assistant.message"}',
      JSON.stringify({ type: 'session.usage_record', data: {} }),
      JSON.stringify({ type: 'session.usage_record', id: 1, timestamp: 't', data: { usage: {} } }),
      record('eeeee', { copilotUsage: { totalNanoAiu: -5 } }),
    ].join('\n') });
    expect(usage.readUsagePage('s1', context, null, 2)).toMatchObject({ status: 'retrying', reason: 'source-not-ready' });
    expect(usage.readUsagePage('s1', context, null, 2).status).toBe('retrying');
    await flush();
    expect(readFile).toHaveBeenCalledTimes(1);
    const first = ready(usage.readUsagePage('s1', context, null, 2));
    expect(first).toMatchObject({ status: 'ready', final: false, nextCursor: 'events:2', highWaterCursor: 'events:2' });
    expect(first.rows.map((row) => row.event)).toEqual([
      expect.objectContaining({ sessionId: 's1', turnIndex: 0, resolvedModel: 'gpt', inputTokens: 10, outputTokens: 2,
        reasoningOutputTokens: 1, cost: 2, nanoAiu: 2_000_000_000 }),
      expect.objectContaining({ turnIndex: 1, resolvedModel: 'auto', inputTokens: 0, outputTokens: 0, cost: null, nanoAiu: null }),
    ]);
    const second = ready(usage.readUsagePage('s1', context, 'events:2', 2));
    expect(second).toMatchObject({ nextCursor: null, highWaterCursor: 'events:3' });
    expect(second.rows[0].event).toMatchObject({ turnIndex: 2, nanoAiu: null });
    advance(100);
    expect(usage.readUsagePage('s1', context, null, 2).status).toBe('ready');
    await flush();
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it('reports missing, oversized and unreadable transcripts as retrying and rejects invalid input', async () => {
    const { usage } = source({ [path('big')]: '', [path('bad')]: new Error('EBUSY') }, { [path('big')]: 65 * 1024 * 1024 });
    for (const id of ['missing', 'big', 'bad']) usage.readUsagePage(id, context, null, 5);
    await flush();
    for (const id of ['big', 'bad']) {
      expect(usage.readUsagePage(id, context, null, 5)).toMatchObject({ status: 'retrying', reason: 'source-missing' });
    }
    // The cache holds two sessions, so the oldest was evicted and reloads.
    expect(usage.readUsagePage('missing', context, null, 5)).toMatchObject({ reason: 'source-not-ready' });
    for (const [id, cursor] of [['../x', null], ['s', '5'], ['s', 'events:-1'], ['s', 'events:x']] as const) {
      expect(usage.readUsagePage(id, context, cursor, 5)).toMatchObject({ status: 'unsupported', reason: 'invalid-capture-cursor' });
    }
    expect(isTranscriptUsageCursor(null)).toBe(false);
    const defaults = createCliEventUsageSource({ sessionStateDir: 'state', size: async () => null, readFile: async () => '', now: () => 0 });
    expect(defaults.readUsagePage('s', context, null, 1).status).toBe('retrying');
  });
});

describe('preferTranscriptUsage', () => {
  const page = (rows: number, sourceId: string): UsageCaptureRead => ({
    status: 'ready', sourceId, final: false, nextCursor: null, highWaterCursor: null,
    rows: Array.from({ length: rows }, () => ({ sourceKey: 'k', event: {} as never })),
  });
  it('uses transcript rows when present and the store otherwise, keeping each scan on its source', () => {
    const transcript = vi.fn((_s: string, _c: unknown, cursor: string | null) => (cursor === null ? page(1, 't') : page(0, 't')));
    const store = vi.fn(() => page(1, 'store'));
    const read = preferTranscriptUsage(transcript, store);
    expect(read('s', context, null, 5).sourceId).toBe('t');
    expect(read('s', context, 'events:1', 5).sourceId).toBe('t');
    expect(read('s', context, '7', 5).sourceId).toBe('store');
    expect(transcript).toHaveBeenCalledTimes(2);
    const empty = preferTranscriptUsage(() => page(0, 't'), store);
    expect(empty('s', context, null, 5).sourceId).toBe('store');
    const loading = preferTranscriptUsage(() => ({ status: 'retrying', sourceId: 't', reason: 'source-not-ready' }), store);
    expect(loading('s', context, null, 5).sourceId).toBe('store');
  });
});
