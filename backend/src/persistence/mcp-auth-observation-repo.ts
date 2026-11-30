import type { DatabaseSync } from 'node:sqlite';
import type { McpAuthObservation, McpAuthObservationStore } from '../mcp/mcp-contract.js';

/**
 * SQLite-backed store for the last-known native MCP auth observation per server
 * fingerprint. Rows survive restarts so Settings can reflect whether a server
 * previously reported it needed sign-in, without re-probing on load. `put`
 * re-inserts (delete + insert) so `load` returns rows in last-write order,
 * mirroring the in-memory Map's insertion-order eviction. A `rejected`
 * observation is stored as state 'required' with the `rejected` flag so the
 * table's state CHECK constraint stays valid without a table rebuild.
 */
export function createMcpAuthObservationRepo(db: DatabaseSync): McpAuthObservationStore {
  const selectAll = db.prepare(
    'SELECT key, state, checked_at, message, interrupted, rejected FROM mcp_auth_observations ORDER BY rowid',
  );
  const remove = db.prepare('DELETE FROM mcp_auth_observations WHERE key = ?');
  const insert = db.prepare(
    `INSERT INTO mcp_auth_observations (key, state, checked_at, message, recorded_at, interrupted, rejected)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  return {
    load() {
      return (selectAll.all() as Array<{ key: string; state: string; checked_at: string | null; message: string; interrupted: number; rejected: number }>).map((row) => ({
        key: row.key,
        state: {
          state: row.rejected === 1 ? 'rejected' : row.state as McpAuthObservation['state'],
          checkedAt: row.checked_at,
          message: row.message,
          ...(row.interrupted === 1 ? { interrupted: true } : {}),
        },
      }));
    },
    put(key, state) {
      remove.run(key);
      const rejected = state.state === 'rejected';
      insert.run(key, rejected ? 'required' : state.state, state.checkedAt, state.message, new Date().toISOString(),
        state.interrupted ? 1 : 0, rejected ? 1 : 0);
    },
    delete(key) {
      remove.run(key);
    },
  };
}