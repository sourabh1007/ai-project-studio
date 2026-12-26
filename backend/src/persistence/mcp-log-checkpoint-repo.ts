import type { DatabaseSync } from 'node:sqlite';
import type { McpLogCheckpoint, McpLogCheckpoints, McpLogSource } from '../mcp-usage/mcp-log-capture.js';

interface Row {
  offset: number;
  skipping: number;
  cursor_file_id: string | null;
  file_size: number | null;
  file_mtime_ms: number | null;
  file_id: string | null;
  complete: number;
  partial_reported: number;
}

/** Durable MCP log capture progress (`usage.mcp_log_checkpoints`). */
export function createMcpLogCheckpointRepo(db: DatabaseSync): McpLogCheckpoints {
  const get = db.prepare(`SELECT offset, skipping, cursor_file_id, file_size, file_mtime_ms, file_id,
    complete, partial_reported FROM mcp_log_checkpoints WHERE source_key = ?`);
  const save = db.prepare(`INSERT INTO mcp_log_checkpoints (source_key, provider, session_id, offset,
      skipping, cursor_file_id, file_size, file_mtime_ms, file_id, complete, partial_reported)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source_key) DO UPDATE SET offset = excluded.offset, skipping = excluded.skipping,
      cursor_file_id = excluded.cursor_file_id, file_size = excluded.file_size,
      file_mtime_ms = excluded.file_mtime_ms, file_id = excluded.file_id,
      complete = excluded.complete, partial_reported = excluded.partial_reported`);
  const complete = db.prepare(`SELECT source_key AS key, provider, session_id AS sessionId
    FROM mcp_log_checkpoints WHERE complete = 1 AND source_key > ? ORDER BY source_key LIMIT ?`);
  return {
    get(key) {
      const row = get.get(key) as Row | undefined;
      if (!row) return null;
      return {
        cursor: { offset: row.offset, skipping: row.skipping === 1, fileId: row.cursor_file_id },
        file: row.file_id === null ? null
          : { size: row.file_size!, mtimeMs: row.file_mtime_ms!, fileId: row.file_id },
        complete: row.complete === 1,
        partialReported: row.partial_reported === 1,
      };
    },
    save(source: McpLogSource, checkpoint: McpLogCheckpoint) {
      save.run(source.key, source.provider, source.sessionId, checkpoint.cursor.offset,
        checkpoint.cursor.skipping ? 1 : 0, checkpoint.cursor.fileId ?? null,
        checkpoint.file?.size ?? null, checkpoint.file?.mtimeMs ?? null, checkpoint.file?.fileId ?? null,
        checkpoint.complete ? 1 : 0, checkpoint.partialReported ? 1 : 0);
    },
    listComplete(after, limit) {
      return complete.all(after, limit) as unknown as McpLogSource[];
    },
  };
}