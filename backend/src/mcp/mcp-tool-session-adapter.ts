import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { McpToolCall } from '../meetings/meetings-contract.js';

/**
 * One stdio MCP server for the whole callback, always closed (native wrapper
 * descendants are killed first on Windows). Tool failures resolve as
 * `{ ok: false }`; only cancellation rejects. No parsing lives here.
 */
export async function withMcpToolSession<T>(input: {
  launch: { command: string; args: string[]; cwd: string };
  signal: AbortSignal;
  connectTimeoutMs: number;
  maxBufferSize: number;
  onStart?: (handle: { kill(): void; done: Promise<number | null> }) => void;
}, run: (call: McpToolCall) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, input.signal]);
  const client = new Client({ name: 'AI Project Studio meetings', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: input.launch.command, args: input.launch.args, cwd: input.launch.cwd, stderr: 'ignore',
    env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    maxBufferSize: input.maxBufferSize,
  });
  let acknowledge!: (code: number | null) => void;
  const done = new Promise<number | null>((resolve) => { acknowledge = resolve; });
  try {
    signal.throwIfAborted();
    input.onStart?.({ kill: () => controller.abort(), done });
    await client.connect(transport, { signal, timeout: input.connectTimeoutMs });
    return await run(async (tool, args, timeoutMs) => {
      signal.throwIfAborted();
      try {
        const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: timeoutMs });
        const text = (result.content as Array<{ type: string; text?: string }>)
          .filter((entry) => entry.type === 'text').map((entry) => entry.text ?? '').join('\n');
        return { ok: !result.isError, text };
      } catch (error) {
        signal.throwIfAborted();
        return { ok: false, text: error instanceof Error ? error.message : 'MCP tool call failed' };
      }
    });
  } finally {
    try {
      if (process.platform === 'win32' && transport.pid !== null) {
        await new Promise<void>((resolve) => {
          execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/pid', String(transport.pid), '/t', '/f'], { timeout: 4000, windowsHide: true }, () => resolve());
        });
      }
      await client.close();
    } finally { acknowledge(null); }
  }
}
