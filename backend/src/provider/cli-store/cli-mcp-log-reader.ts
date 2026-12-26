import { open, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { join } from 'node:path';
import type { McpLogFile, McpLogReader } from '../../mcp-usage/mcp-log-capture.js';

function describe(stats: Stats): McpLogFile {
  return { size: stats.size, mtimeMs: Math.trunc(stats.mtimeMs), fileId: `${stats.dev}:${stats.ino}` };
}

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function checkIdentity(sessionId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId) || sessionId.length > 128) {
    throw new Error('Invalid MCP log read bounds or session identity');
  }
}

/** Read-only, byte-bounded access to the public CLI session event log. */
export function createCliMcpLogReader(root: string): McpLogReader {
  return {
    async read(sessionId, cursor, maxBytes) {
      checkIdentity(sessionId);
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1048576
        || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) {
        throw new Error('Invalid MCP log read bounds or session identity');
      }
      let file: Awaited<ReturnType<typeof open>>;
      try {
        file = await open(join(root, sessionId, 'events.jsonl'), 'r');
      } catch (error) {
        // An absent log is expected (e.g. a session enumerated before its CLI
        // emits events, or an owner whose state folder was pruned). Treat it as
        // an empty read so capture retries silently instead of logging per tick.
        if (absent(error)) return { lines: [], cursor, oversized: false, file: null };
        throw error;
      }
      try {
        const current = describe(await file.stat());
        // A truncated or replaced (different identity) file restarts from the beginning.
        const reset = cursor.offset > current.size
          || (Boolean(cursor.fileId) && cursor.fileId !== current.fileId);
        const offset = reset ? 0 : cursor.offset;
        const skipping = !reset && cursor.skipping;
        const buffer = Buffer.alloc(Math.min(maxBytes, current.size - offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        const bytes = buffer.subarray(0, bytesRead);
        const last = bytes.lastIndexOf(10);
        if (last === -1) {
          const oversized = bytesRead === maxBytes;
          return {
            lines: [],
            cursor: oversized
              ? { offset: offset + bytesRead, skipping: true, fileId: current.fileId }
              : { offset, skipping, fileId: current.fileId },
            oversized,
            file: current,
          };
        }
        const first = skipping ? bytes.indexOf(10) + 1 : 0;
        const text = bytes.subarray(first, last + 1).toString('utf8');
        return {
          lines: text.split('\n').filter((line) => line.trim().length > 0),
          cursor: { offset: offset + last + 1, skipping: false, fileId: current.fileId },
          oversized: false,
          file: current,
        };
      } finally {
        await file.close();
      }
    },
    async stat(sessionId) {
      checkIdentity(sessionId);
      try {
        return describe(await stat(join(root, sessionId, 'events.jsonl')));
      } catch (error) {
        if (absent(error)) return null;
        throw error;
      }
    },
  };
}