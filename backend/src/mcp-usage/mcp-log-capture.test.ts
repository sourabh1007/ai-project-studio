import { describe, expect, it, vi } from 'vitest';
import { createMcpLogCapture, mcpCallFromEvent, mcpCompletionFromEvent, type McpLogCaptureDeps, type McpLogCheckpoint, type McpLogPage, type McpLogSource } from './mcp-log-capture.js';
import { MCP_USAGE_NAMESPACE, mcpUsageConfigSchema, mcpUsageDefaults } from './config.js';

const timestamp = '2026-09-26T10:00:00.000Z';
const event = (data: Record<string, unknown> = {}) => ({
  type: 'tool.execution_start', timestamp,
  data: { toolCallId: 'call-1', mcpServerName: 'ado', ...data },
});
const file = { size: 42, mtimeMs: 1, fileId: '1:1' };
const page = (lines = [JSON.stringify(event())]): McpLogPage => ({
  lines, cursor: { offset: 42, skipping: false, fileId: '1:1' }, oversized: false, file,
});
const source = { key: 'agency:s', provider: 'agency', sessionId: 's' };
function memoryCheckpoints(initial: Record<string, McpLogCheckpoint> = {}) {
  const rows = new Map(Object.entries(initial));
  const sources = new Map<string, McpLogSource>();
  return {
    rows,
    get: vi.fn((key: string) => rows.get(key) ?? null),
    save: vi.fn((owner: McpLogSource, checkpoint: McpLogCheckpoint) => {
      rows.set(owner.key, checkpoint);
      sources.set(owner.key, owner);
    }),
    listComplete: vi.fn((after: string, limit: number) => [...rows.entries()]
      .filter(([key, row]) => row.complete && key > after).sort(([a], [b]) => a.localeCompare(b))
      .slice(0, limit).map(([key]) => sources.get(key) ?? { key, provider: 'agency', sessionId: key.split(':')[1] })),
  };
}
function fixture(overrides: Partial<McpLogCaptureDeps> = {}) {
  let clock = 0;
  const deps: McpLogCaptureDeps = {
    owners: {
      listActive: vi.fn().mockReturnValue([source]),
      listPending: vi.fn().mockReturnValue([]),
      resolve: vi.fn().mockReturnValue({ featureId: 'f', sessionId: 's', scope: 'feature' }),
    },
    reader: { read: vi.fn().mockResolvedValue(page()), stat: vi.fn().mockResolvedValue(file) },
    checkpoints: memoryCheckpoints(),
    usage: { recordObserved: vi.fn(), recordCompletion: vi.fn() },
    logger: { warn: vi.fn(), debug: vi.fn() },
    now: () => clock,
    yieldToEventLoop: vi.fn().mockResolvedValue(undefined),
    sourcesPerTick: 2, bytesPerSource: 4096, completedSweepIntervalMs: 60000, completedSweepPerTick: 2,
    ...overrides,
  };
  return { deps, capture: createMcpLogCapture(deps), advance: (ms: number) => { clock += ms; } };
}
describe('explicit CLI MCP event identification', () => {
  it.each([
    ['builtin', 'built-in'], ['user', 'configured'], ['workspace', 'configured'],
    ['plugin', 'configured'], ['managed', 'unknown'], [undefined, 'unknown'], ['future', 'unknown'],
  ])('uses only explicit provenance %s', (mcpConfigSource, origin) => {
    expect(mcpCallFromEvent(event({ mcpConfigSource }))).toEqual({
      server: 'ado', tool: '', callId: 'call-1', recordedAt: timestamp, origin,
    });
  });
  it('captures the public tool name without reading arguments or results', () => {
    expect(mcpCallFromEvent(event({ toolName: 'repo_pull_request' }))).toEqual({
      server: 'ado', tool: 'repo_pull_request', callId: 'call-1', recordedAt: timestamp, origin: 'unknown',
    });
    expect(mcpCallFromEvent(event({ toolName: 7 }))?.tool).toBe('');
  });
  it('prefers config identity over display name and never reads billing/arguments', () => {
    expect(mcpCallFromEvent(event({
      mcpConfigServerName: 'my-server', arguments: { secret: 'not retained' },
      inputTokens: 10, nanoAiu: 200,
    }))).toEqual({ server: 'my-server', tool: '', callId: 'call-1', recordedAt: timestamp, origin: 'unknown' });
  });
  it.each([
    null, [], 1, 'text', {}, { type: 'tool.execution_complete' },
    { type: 'tool.execution_start', data: null }, { type: 'tool.execution_start', data: [] },
    event({ toolCallId: '' }), event({ toolCallId: 7 }), event({ toolCallId: 'a\nb' }),
    event({ toolCallId: 'x'.repeat(513) }), event({ mcpServerName: undefined, toolName: 'mcp_ado_tool' }),
    event({ mcpConfigServerName: '' }), event({ mcpServerName: '  ' }),
    { ...event(), timestamp: 'invalid' }, { ...event(), timestamp: 1 },
  ])('ignores non-MCP or invalid records without name guessing: %j', (value) => {
    expect(mcpCallFromEvent(value)).toBeNull();
  });
});

describe('MCP completion timing', () => {
  const complete = (data: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    type: 'tool.execution_complete', timestamp, data: { toolCallId: 'call-1', success: true, ...data }, ...extra,
  });
  it('captures explicit failure without retaining result payloads', () => {
    expect(mcpCompletionFromEvent(complete({ result: 'secret', success: false }))).toEqual({
      callId: 'call-1', completedAt: timestamp, outcome: 'failed',
    });
  });
  it.each([[true, 'succeeded'], [undefined, 'unknown'], ['false', 'unknown']])(
    'does not infer outcomes from missing or nonboolean success flags: %s', (success, outcome) => {
      expect(mcpCompletionFromEvent(complete({ success, result: { isError: false } }))?.outcome).toBe(outcome);
    },
  );
  it.each([
    null, [], 'text', { type: 'tool.execution_start', data: { toolCallId: 'call-1' } },
    { type: 'tool.execution_complete', data: null }, complete({ toolCallId: '' }),
    complete({ toolCallId: 7 }), { ...complete(), timestamp: 'invalid' }, { ...complete(), timestamp: 2 },
  ])('ignores non-completion or invalid records: %j', (value) => {
    expect(mcpCompletionFromEvent(value)).toBeNull();
  });
});

describe('bounded MCP log reconciliation', () => {
  it('delivers parsed events to generic telemetry observers without a second reader', async () => {
    const observeEvent = vi.fn();
    const { deps, capture } = fixture({ observeEvent });
    await capture.tick();
    expect(observeEvent).toHaveBeenCalledWith(event(), source);
    expect(deps.reader.read).toHaveBeenCalledOnce();
  });
  it('stores only observed identity, checks ownership after reading and resumes from the checkpoint', async () => {
    const { deps, capture } = fixture();
    await capture.tick();
    expect(deps.usage.recordObserved).toHaveBeenCalledWith({
      featureId: 'f', sessionId: 's', provider: 'agency', server: 'ado', tool: '',
      callId: '["s","call-1"]', origin: 'unknown', scope: 'feature', recordedAt: timestamp,
    });
    expect(deps.reader.read).toHaveBeenCalledWith('s', { offset: 0, skipping: false, fileId: null }, 4096);
    await capture.tick();
    expect(deps.reader.read).toHaveBeenLastCalledWith('s', { offset: 42, skipping: false, fileId: '1:1' }, 4096);
    expect(deps.owners.listActive).toHaveBeenLastCalledWith('', 2);
  });
  it('stamps durations from completion events without re-resolving ownership', async () => {
    const { deps, capture } = fixture();
    const completion = {
      type: 'tool.execution_complete', timestamp: '2026-09-26T10:00:02.000Z',
      data: { toolCallId: 'call-1', success: true },
    };
    vi.mocked(deps.reader.read).mockResolvedValue(page([JSON.stringify(event()), JSON.stringify(completion)]));
    await capture.tick();
    expect(deps.usage.recordObserved).toHaveBeenCalledOnce();
    expect(deps.usage.recordCompletion).toHaveBeenCalledWith({
      provider: 'agency', callId: '["s","call-1"]', completedAt: '2026-09-26T10:00:02.000Z', outcome: 'succeeded',
    });
    // A completion is timing-only: it never counts as an unattributed owner.
    expect(deps.logger.warn).not.toHaveBeenCalled();
  });
  it('pages live sources round-robin and yields between sources', async () => {
    const { deps, capture } = fixture({ sourcesPerTick: 1 });
    await capture.tick();
    await capture.tick();
    expect(deps.owners.listActive).toHaveBeenLastCalledWith('agency:s', 1);
    vi.mocked(deps.owners.listActive).mockReturnValueOnce([]);
    await capture.tick();
    await capture.tick();
    expect(deps.owners.listActive).toHaveBeenLastCalledWith('', 1);
    expect(deps.yieldToEventLoop).toHaveBeenCalledTimes(3);
  });
  it('defaults to yielding with setImmediate', async () => {
    const { deps } = fixture();
    const capture = createMcpLogCapture({ ...deps, yieldToEventLoop: undefined });
    await capture.tick();
    expect(deps.reader.read).toHaveBeenCalledOnce();
  });
  it('resumes from durable checkpoints after a restart instead of re-reading from offset 0', async () => {
    const { deps, capture } = fixture();
    await capture.tick();
    const restarted = createMcpLogCapture(deps);
    await restarted.tick();
    expect(vi.mocked(deps.reader.read).mock.calls.map(([, cursor]) => cursor.offset)).toEqual([0, 42]);
  });
  it('does not rewrite an unchanged checkpoint', async () => {
    const { deps, capture } = fixture();
    await capture.tick();
    await capture.tick();
    expect(deps.checkpoints.save).toHaveBeenCalledOnce();
  });
  it('drains an ended source to the end of its log, marks it complete and stops reading it', async () => {
    const { deps, capture } = fixture();
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    vi.mocked(deps.owners.listPending).mockReturnValueOnce([source]);
    await capture.tick();
    expect(deps.checkpoints.get(source.key)).toMatchObject({ complete: true, file });
    await capture.tick();
    await capture.tick();
    expect(deps.reader.read).toHaveBeenCalledOnce();
    expect(deps.owners.listPending).toHaveBeenCalledOnce();
  });
  it('keeps live sources incomplete even at the end of the log', async () => {
    const { deps, capture } = fixture();
    await capture.tick();
    expect(deps.checkpoints.get(source.key)?.complete).toBe(false);
  });
  it.each([
    ['absent log', { lines: [], cursor: { offset: 0, skipping: false, fileId: null }, oversized: false, file: null }, true],
    ['unterminated final record', { lines: [], cursor: { offset: 0, skipping: false, fileId: null }, oversized: false, file: { ...file, size: 9 } }, true],
    ['remaining bytes', { ...page(), file: { ...file, size: 100 } }, false],
    ['oversized record', { lines: [], cursor: { offset: 0, skipping: true, fileId: null }, oversized: true, file }, false],
    ['replaced file', { lines: [], cursor: { offset: 0, skipping: false, fileId: '2:2' }, oversized: false, file: { ...file, size: 9 } }, false],
  ] as [string, McpLogPage, boolean][])('settles ended sources only without further progress: %s', async (_name, result, complete) => {
    const { deps, capture } = fixture();
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    vi.mocked(deps.owners.listPending).mockReturnValueOnce([source]);
    vi.mocked(deps.reader.read).mockResolvedValue(result);
    await capture.tick();
    expect(deps.checkpoints.get(source.key)?.complete).toBe(complete);
  });
  it('keeps scanning the pending backlog while pages are full, then stops', async () => {
    const { deps, capture } = fixture({ sourcesPerTick: 1 });
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    vi.mocked(deps.owners.listPending).mockReturnValueOnce([source]).mockReturnValueOnce([]);
    await capture.tick();
    await capture.tick();
    await capture.tick();
    expect(vi.mocked(deps.owners.listPending).mock.calls).toEqual([['', 1], ['agency:s', 1]]);
  });
  it('drains a live source as soon as it ends', async () => {
    const { deps, capture } = fixture();
    await capture.tick();
    await capture.tick();
    expect(deps.owners.listPending).toHaveBeenCalledOnce();
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    await capture.tick();
    expect(deps.owners.listPending).toHaveBeenCalledTimes(2);
  });
  it('tracks live sources across pages without guessing which ended', async () => {
    const { deps, capture } = fixture({ sourcesPerTick: 1 });
    await capture.tick();
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    await capture.tick();
    await capture.tick();
    expect(deps.owners.listPending).toHaveBeenCalledTimes(2);
  });
  it('stat-checks completed sources on an infrequent, paged sweep and reopens changed ones', async () => {
    const done = (offset: number): McpLogCheckpoint => ({
      cursor: { offset, skipping: false, fileId: '1:1' }, file: { ...file, size: offset }, complete: true, partialReported: false,
    });
    const checkpoints = memoryCheckpoints({ 'agency:a': done(42), 'agency:b': done(10), 'agency:c': done(42) });
    const { deps, capture, advance } = fixture({ checkpoints, completedSweepPerTick: 2 });
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    await capture.tick();
    expect(deps.reader.stat).not.toHaveBeenCalled();
    advance(60000);
    await capture.tick();
    expect(vi.mocked(deps.reader.stat).mock.calls).toEqual([['a'], ['b']]);
    expect(checkpoints.rows.get('agency:a')?.complete).toBe(true);
    expect(checkpoints.rows.get('agency:b')?.complete).toBe(false);
    await capture.tick();
    expect(vi.mocked(deps.reader.stat).mock.calls).toHaveLength(3);
    expect(deps.owners.listPending).toHaveBeenCalledTimes(2);
    await capture.tick();
    expect(deps.reader.stat).toHaveBeenCalledTimes(3);
    advance(60000);
    await capture.tick();
    expect(deps.reader.stat).toHaveBeenCalledTimes(5);
  });
  it('ignores completed sources removed or reopened during a sweep and reports stat failures', async () => {
    const { deps, capture, advance } = fixture({ completedSweepIntervalMs: 60000 });
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    vi.mocked(deps.checkpoints.listComplete).mockReturnValue([source, { ...source, key: 'agency:t', sessionId: 't' }]);
    vi.mocked(deps.reader.stat).mockRejectedValueOnce(new Error('secret')).mockResolvedValueOnce(null);
    advance(60000);
    await capture.tick();
    expect(deps.checkpoints.save).not.toHaveBeenCalled();
    expect(deps.logger.warn).toHaveBeenCalledWith('MCP usage log unavailable; capture will retry', { source: 'agency:s' });
    expect(JSON.stringify(vi.mocked(deps.logger.warn).mock.calls)).not.toContain('secret');
  });
  it('reports malformed, oversized and removed/ambiguous owners without retaining content', async () => {
    const { deps, capture } = fixture();
    vi.mocked(deps.reader.read).mockResolvedValue({ ...page(['secret-invalid-json', '{}', JSON.stringify(event())]), oversized: true });
    vi.mocked(deps.owners.resolve).mockReturnValue(null);
    await capture.tick();
    expect(deps.usage.recordObserved).not.toHaveBeenCalled();
    expect(deps.logger.warn).toHaveBeenCalledWith('MCP usage log capture is partial', {
      source: 'agency:s', oversized: true, malformed: 1, unattributed: 1,
    });
    expect(JSON.stringify(vi.mocked(deps.logger.warn).mock.calls)).not.toContain('secret');
  });
  it.each(['oversized', 'malformed', 'unattributed'])('reports each partial source independently: %s', async (kind) => {
    const { deps, capture } = fixture();
    vi.mocked(deps.reader.read).mockResolvedValue({
      ...page(kind === 'malformed' ? ['bad json'] : [JSON.stringify(event())]),
      oversized: kind === 'oversized',
    });
    if (kind === 'unattributed') vi.mocked(deps.owners.resolve).mockReturnValue(null);
    await capture.tick();
    expect(deps.logger.warn).toHaveBeenCalledOnce();
  });
  it('warns once per partial source ever, including across restarts', async () => {
    const { deps, capture } = fixture();
    const oversized = { ...page([JSON.stringify(event())]), oversized: true };
    vi.mocked(deps.reader.read)
      .mockResolvedValueOnce(oversized) // enters partial -> warns once
      .mockResolvedValueOnce(oversized) // still partial -> debug only
      .mockResolvedValueOnce(page()) // clean read -> does NOT re-arm
      .mockResolvedValueOnce(oversized); // after restart -> still debug only
    await capture.tick();
    await capture.tick();
    await capture.tick();
    await createMcpLogCapture(deps).tick();
    const partialWarnings = vi.mocked(deps.logger.warn).mock.calls
      .filter(([message]) => message === 'MCP usage log capture is partial');
    expect(partialWarnings).toHaveLength(1);
    expect(deps.logger.debug).toHaveBeenCalledTimes(2);
  });
  it('retries from the last checkpoint after a sink failure, allowing durable deduplication', async () => {
    const { deps, capture } = fixture();
    vi.mocked(deps.usage.recordObserved).mockImplementationOnce(() => { throw new Error('secret'); });
    await capture.tick();
    await capture.tick();
    expect(deps.reader.read).toHaveBeenLastCalledWith('s', { offset: 0, skipping: false, fileId: null }, 4096);
    expect(deps.usage.recordObserved).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(deps.logger.warn).mock.calls)).not.toContain('secret');
  });
  it('logs source enumeration failures and remains retryable', async () => {
    const { deps, capture } = fixture();
    vi.mocked(deps.owners.listActive).mockImplementationOnce(() => { throw new Error('failure'); });
    await capture.tick();
    expect(deps.logger.warn).toHaveBeenCalledWith('MCP usage source enumeration failed; capture will retry');
    await capture.tick();
    expect(deps.usage.recordObserved).toHaveBeenCalledOnce();
  });
  it('does not overlap ticks or write after shutdown during IO', async () => {
    const { deps, capture } = fixture();
    let resolve!: (value: McpLogPage) => void;
    vi.mocked(deps.reader.read).mockReturnValue(new Promise((done) => { resolve = done; }));
    const pending = capture.tick();
    await capture.tick();
    expect(deps.reader.read).toHaveBeenCalledOnce();
    capture.stop();
    resolve(page());
    await pending;
    await capture.tick();
    expect(deps.usage.recordObserved).not.toHaveBeenCalled();
    expect(deps.checkpoints.save).not.toHaveBeenCalled();
    expect(deps.owners.listPending).not.toHaveBeenCalled();
  });
  it('stops before reading the next source', async () => {
    const { deps, capture } = fixture();
    vi.mocked(deps.owners.listActive).mockImplementation(() => {
      capture.stop();
      return [source];
    });
    await capture.tick();
    expect(deps.reader.read).not.toHaveBeenCalled();
  });
  it('stops a sweep between completed sources', async () => {
    const { deps, capture, advance } = fixture();
    vi.mocked(deps.owners.listActive).mockReturnValue([]);
    vi.mocked(deps.checkpoints.listComplete).mockImplementation(() => {
      capture.stop();
      return [source];
    });
    advance(60000);
    await capture.tick();
    expect(deps.reader.stat).not.toHaveBeenCalled();
  });
});

describe('MCP usage limits', () => {
  it('exposes bounded defaults', () => {
    expect(MCP_USAGE_NAMESPACE).toBe('mcpUsage');
    expect(mcpUsageConfigSchema.parse(mcpUsageDefaults)).toEqual(mcpUsageDefaults);
  });
  it.each([
    { pollIntervalMs: 0 }, { pollIntervalMs: 60001 }, { sourcesPerTick: 0 },
    { sourcesPerTick: 17 }, { bytesPerSource: 4095 }, { bytesPerSource: 1048577 },
    { completedSweepIntervalMs: 59999 }, { completedSweepPerTick: 0 }, { completedSweepPerTick: 1001 },
  ])('rejects invalid limits %j', (values) => {
    expect(() => mcpUsageConfigSchema.parse({ ...mcpUsageDefaults, ...values })).toThrow();
  });
});