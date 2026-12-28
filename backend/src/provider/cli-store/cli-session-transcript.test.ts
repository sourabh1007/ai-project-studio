import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { createCliSessionTranscript } from './cli-session-transcript.js';

const line = (type: string, data: Record<string, unknown>): string => JSON.stringify({ type, data });

function transcript(files: Record<string, string | Error>, sizes: Record<string, number> = {}) {
  const sleep = vi.fn(async () => {});
  const reader = createCliSessionTranscript({
    sessionStateDir: 'state',
    size: async (path) => sizes[path] ?? (path in files ? 10 : null),
    readFile: async (path) => {
      const value = files[path]!;
      if (value instanceof Error) throw value;
      return value;
    },
    sleep,
  });
  return { reader, sleep };
}

const path = (id: string): string => join('state', id, 'events.jsonl');

describe('createCliSessionTranscript', () => {
  it('returns the last top-level assistant reply after the latest user message', async () => {
    const { reader } = transcript({ [path('s-1')]: [
      line('user.message', { content: 'old' }),
      line('assistant.message', { content: 'old answer' }),
      line('user.message', { content: 'prompt' }),
      line('assistant.message', { content: '', toolRequests: [{ name: 'skill' }] }),
      'not json "assistant.message"',
      line('assistant.message', { content: 'sub-agent', parentToolCallId: 't1' }),
      line('assistant.message', { content: 42 }),
      line('assistant.message', {}),
      line('assistant.message', { content: '```json\n{}\n```' }),
      line('session.usage_record', {}),
    ].join('\n') });
    await expect(reader.finalReply('s-1')).resolves.toBe('```json\n{}\n```');
  });

  it('retries until the reply is flushed, then gives up on missing, oversized, unreadable or unsafe sessions', async () => {
    const { reader, sleep } = transcript({
      [path('empty')]: line('user.message', { content: 'p' }),
      [path('big')]: line('assistant.message', { content: 'x' }),
      [path('locked')]: new Error('EBUSY'),
    }, { [path('big')]: 65 * 1024 * 1024 });
    await expect(reader.finalReply('empty')).resolves.toBeNull();
    expect(sleep).toHaveBeenCalledTimes(3);
    await expect(reader.finalReply('missing')).resolves.toBeNull();
    await expect(reader.finalReply('big')).resolves.toBeNull();
    await expect(reader.finalReply('locked')).resolves.toBeNull();
    await expect(reader.finalReply('../escape')).resolves.toBeNull();
  });
});
