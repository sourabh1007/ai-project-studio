import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase } from './db/connection.js';
import { createMcpLogCheckpointRepo } from './mcp-log-checkpoint-repo.js';

const dbs: ReturnType<typeof createDatabase>[] = [];
afterEach(() => dbs.splice(0).forEach((db) => db.close()));
function repo() {
  const db = createDatabase({ databasePath: ':memory:' });
  dbs.push(db);
  return { db, checkpoints: createMcpLogCheckpointRepo(db) };
}
const source = (id: string) => ({ key: `copilot:${id}`, provider: 'copilot', sessionId: id });

describe('durable MCP log checkpoints', () => {
  it('round-trips cursors, file identity, completion and the partial-report flag', () => {
    const { checkpoints } = repo();
    expect(checkpoints.get('copilot:a')).toBeNull();
    const checkpoint = {
      cursor: { offset: 42, skipping: true, fileId: '1:2' }, file: { size: 50, mtimeMs: 7, fileId: '1:2' },
      complete: true, partialReported: true,
    };
    checkpoints.save(source('a'), checkpoint);
    expect(checkpoints.get('copilot:a')).toEqual(checkpoint);
    const absent = { cursor: { offset: 0, skipping: false, fileId: null }, file: null, complete: false, partialReported: false };
    checkpoints.save(source('a'), absent);
    expect(checkpoints.get('copilot:a')).toEqual(absent);
  });
  it('pages completed sources by key through the completion index', () => {
    const { db, checkpoints } = repo();
    const done = { cursor: { offset: 1, skipping: false, fileId: null }, file: null, complete: true, partialReported: false };
    for (const id of ['c', 'a', 'b']) checkpoints.save(source(id), done);
    checkpoints.save(source('d'), { ...done, complete: false });
    expect(checkpoints.listComplete('', 2)).toEqual([source('a'), source('b')]);
    expect(checkpoints.listComplete('copilot:b', 2)).toEqual([source('c')]);
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT source_key FROM mcp_log_checkpoints
      WHERE complete = 1 AND source_key > '' ORDER BY source_key LIMIT 2`).all()
      .map((row) => String((row as { detail: string }).detail)).join('\n');
    expect(plan).toContain('idx_mcp_log_checkpoints_complete');
    expect(plan).not.toContain('TEMP B-TREE');
  });
});