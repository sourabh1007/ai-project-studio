import { join } from 'node:path';

/** Transcripts above this size are not read on a recovery path. */
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;

interface CliSessionTranscriptDeps {
  /** The CLI's `session-state` directory (one folder per provider session id). */
  sessionStateDir: string;
  /** Size in bytes of a file, or null when it does not exist. */
  size(path: string): Promise<number | null>;
  readFile(path: string): Promise<string>;
  sleep(ms: number): Promise<void>;
  /** Extra reads while the CLI flushes the turn's final events. */
  attempts?: number;
  retryDelayMs?: number;
}

/**
 * Recovers the final assistant reply of a Copilot/Agency CLI session from its
 * `events.jsonl` transcript. The CLI can commit a reply (for example after a
 * multi-model "fusion" turn that first ran a tool) without streaming it as ACP
 * `agent_message_chunk` updates; the transcript still records it. Returns the
 * last non-empty top-level `assistant.message` after the latest user message,
 * or null when none is recorded.
 */
export function createCliSessionTranscript(deps: CliSessionTranscriptDeps) {
  const attempts = deps.attempts ?? 4;
  const retryDelayMs = deps.retryDelayMs ?? 250;
  async function readOnce(sessionId: string): Promise<string | null> {
    if (!/^[A-Za-z0-9-]+$/.test(sessionId)) return null;
    const path = join(deps.sessionStateDir, sessionId, 'events.jsonl');
    const bytes = await deps.size(path);
    if (bytes === null || bytes > MAX_TRANSCRIPT_BYTES) return null;
    let reply: string | null = null;
    for (const line of (await deps.readFile(path)).split('\n')) {
      if (!line.includes('"user.message"') && !line.includes('"assistant.message"')) continue;
      let event: { type?: unknown; data?: { content?: unknown; parentToolCallId?: unknown } };
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'user.message') reply = null;
      else if (event.type === 'assistant.message' && !event.data?.parentToolCallId
        && typeof event.data?.content === 'string' && event.data.content.trim().length > 0) {
        reply = event.data.content;
      }
    }
    return reply;
  }
  return {
    async finalReply(sessionId: string): Promise<string | null> {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (attempt > 0) await deps.sleep(retryDelayMs);
        try {
          const reply = await readOnce(sessionId);
          if (reply !== null) return reply;
        } catch {
          // A transcript being rewritten or locked is retried, then treated as absent.
        }
      }
      return null;
    },
  };
}
