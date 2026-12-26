import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../persistence/db/connection.js';
import { createMcpLogOwners } from '../persistence/mcp-log-owners.js';
import { createMcpLogCheckpointRepo } from '../persistence/mcp-log-checkpoint-repo.js';
import { createMcpUsageRepo } from '../persistence/mcp-usage-repo.js';
import { createMcpLogCapture, type McpLogReader } from './mcp-log-capture.js';
import { mcpUsageDefaults } from './config.js';

const dbs: ReturnType<typeof createDatabase>[] = [];
afterEach(() => dbs.splice(0).forEach((db) => db.close()));

/**
 * Measurement: after a restart over N completed sources, per-tick work follows
 * the live sources only. Before durable checkpoints every source was re-read
 * (and every line re-parsed) from offset 0 after each restart.
 */
describe('MCP log capture restart cost', () => {
  it('does O(live) work after a restart over a large completed history', async () => {
    const completed = 2000;
    const live = 3;
    const db = createDatabase({ databasePath: ':memory:' });
    dbs.push(db);
    const insert = db.prepare(`INSERT INTO sessions (id, feature_id, provider, requested_model, status, kind,
      scope, prompt, usage_file_path, created_at) VALUES (?, 'f', 'copilot', 'auto', ?, 'chat', 'feature', '', '', '2026-12-01')`);
    db.exec('BEGIN');
    for (let index = 0; index < completed + live; index += 1) {
      insert.run(`s${String(index).padStart(5, '0')}`, index < completed ? 'completed' : 'running');
    }
    db.exec('COMMIT');
    const line = (id: string) => JSON.stringify({
      type: 'tool.execution_start', timestamp: '2026-12-01T00:00:00.000Z',
      data: { toolCallId: `call-${id}`, mcpServerName: 'ado' },
    });
    const file = (id: string) => ({ size: line(id).length + 1, mtimeMs: 1, fileId: `1:${id}` });
    const reader: McpLogReader = {
      read: vi.fn(async (id, cursor) => {
        const current = file(id);
        return cursor.offset >= current.size
          ? { lines: [], cursor, oversized: false, file: current }
          : { lines: [line(id)], cursor: { offset: current.size, skipping: false, fileId: current.fileId }, oversized: false, file: current };
      }),
      stat: vi.fn(async (id) => file(id)),
    };
    const parse = vi.spyOn(JSON, 'parse');
    let clock = 0;
    const deps = {
      ...mcpUsageDefaults,
      owners: createMcpLogOwners(db), checkpoints: createMcpLogCheckpointRepo(db), reader,
      usage: createMcpUsageRepo(db), logger: { warn: vi.fn(), debug: vi.fn() },
      now: () => clock, yieldToEventLoop: async () => {},
    };
    // First run: the one-time backfill drains and completes every ended source.
    const first = createMcpLogCapture(deps);
    let ticks = 0;
    while (db.prepare('SELECT COUNT(*) AS n FROM mcp_log_checkpoints WHERE complete = 1').get()!.n !== completed) {
      await first.tick();
      ticks += 1;
    }
    first.stop();
    expect(ticks).toBeLessThanOrEqual(Math.ceil(completed / mcpUsageDefaults.sourcesPerTick) + 2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mcp_observed_calls').get()!.n).toBe(completed + live);

    vi.mocked(reader.read).mockClear();
    parse.mockClear();
    const restarted = createMcpLogCapture(deps);
    const restartTicks = 20;
    const started = performance.now();
    for (let tick = 0; tick < restartTicks; tick += 1) {
      await restarted.tick();
      clock += mcpUsageDefaults.pollIntervalMs;
    }
    const elapsedMs = performance.now() - started;
    restarted.stop();
    // Only live sources are read; completed history is neither read nor parsed.
    expect(vi.mocked(reader.read).mock.calls.every(([id]) => Number(id.slice(1)) >= completed)).toBe(true);
    expect(reader.read).toHaveBeenCalledTimes(live * restartTicks);
    expect(parse).not.toHaveBeenCalled();
    expect(reader.stat).not.toHaveBeenCalled();
    // Visible in verbose runs; asserted loosely so slow CI machines do not flake.
    console.info(`[mcp-restart] ${completed} completed + ${live} live: ${ticks} backfill ticks; `
      + `${restartTicks} post-restart ticks read ${live * restartTicks} logs in ${elapsedMs.toFixed(1)} ms`);
    parse.mockRestore();
  });
});