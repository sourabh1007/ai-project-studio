import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConnection, createServer, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { createWindowsTerminalElevation, runElevatedHost } from './windows-elevation-adapter.js';

const h = vi.hoisted(() => ({
  administrator: false,
  launch: (_script: string, callback: (error: Error | null) => void) => callback(null),
}));
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (_file: string, args: string[], _options: unknown, callback: (error: Error | null, stdout?: string) => void) => {
      if (args[2] === '-Command') {
        queueMicrotask(() => callback(null, JSON.stringify({ sid: 'S-1-test', administrator: h.administrator })));
      } else {
        h.launch(Buffer.from(args[3], 'base64').toString('utf16le'), callback);
      }
    },
  };
});

afterEach(() => {
  h.administrator = false;
  h.launch = (_script, callback) => callback(null);
});

function launchArguments(script: string): { pipe: string; token: string } {
  const encoded = script.match(/'-EncodedCommand','([^']+)'/)![1];
  const inner = Buffer.from(encoded, 'base64').toString('utf16le');
  const args = inner.match(/'--elevated-terminal-host' '([^']+)' '([^']+)'/)!;
  return { pipe: args[1], token: args[2] };
}

describe.skipIf(process.platform !== 'win32')('Windows elevation transport (no UAC in tests)', () => {
  it('authenticates a one-session pipe, embeds real PTY output and preserves child environment without exposing it in launch arguments', async () => {
    let script = '';
    h.launch = (value, callback) => {
      script = value;
      const { pipe, token } = launchArguments(value);
      runElevatedHost(pipe, token);
      callback(null);
    };
    const adapter = await createWindowsTerminalElevation(10_000);
    const lease = await adapter.prepare(new AbortController().signal);
    try {
      expect(adapter.supported).toBe(true);
      const terminal = lease.spawn({
        command: process.execPath,
        args: ['-e', 'process.stdout.write("ELEVATION_PIPE_OK:"+process.env.STUDIO_TEST_VALUE);process.exit(3)'],
        env: { ...process.env, STUDIO_TEST_VALUE: 'child-only-value' } as Record<string, string>,
        cwd: process.cwd(), cols: 80, rows: 24,
      });
      let output = '';
      terminal.onData((data) => { output += data; });
      const code = await new Promise((resolve) => terminal.onExit(resolve));
      expect(output).toContain('ELEVATION_PIPE_OK:child-only-value');
      expect(code).toBe(3);
      expect(script).not.toContain('child-only-value');
      expect(() => lease.spawn({ command: 'node', args: [], env: {}, cols: 80, rows: 24 })).toThrow();
    } finally { lease.dispose(); }
  }, 15_000);

  it('rejects denied UAC and times out an unapproved request without launching a terminal', async () => {
    h.launch = (_value, callback) => callback(new Error('cancelled'));
    const adapter = await createWindowsTerminalElevation(500);
    await expect(adapter.prepare(new AbortController().signal)).rejects.toThrow('cancelled or denied');
    h.launch = (_value, callback) => callback(null);
    const bounded = await createWindowsTerminalElevation(20);
    await expect(bounded.prepare(new AbortController().signal)).rejects.toThrow('timed out');
  });

  it('forwards terminal input and resize in order and terminates an explicitly killed PTY', async () => {
    h.launch = (value, callback) => {
      const { pipe, token } = launchArguments(value);
      runElevatedHost(pipe, token);
      callback(null);
    };
    const adapter = await createWindowsTerminalElevation(10_000);
    const lease = await adapter.prepare(new AbortController().signal);
    try {
      const terminal = lease.spawn({
        command: process.execPath,
        args: ['-e', 'process.stdin.setRawMode(true);process.stdout.on("resize",()=>process.stdout.write("RESIZED"));process.stdin.on("data",d=>process.stdout.write("INPUT:"+d.toString("hex")));process.stdout.write("READY")'],
        env: process.env as Record<string, string>, cols: 80, rows: 24,
      });
      let output = '';
      let resized = false;
      let written = false;
      const seenInput = new Promise<void>((resolve) => terminal.onData((data) => {
        output += data;
        if (!resized && output.includes('READY')) { resized = true; terminal.resize(101, 35); }
        if (!written && output.includes('RESIZED')) { written = true; terminal.write('z'); }
        if (output.includes('INPUT:7a')) resolve();
      }));
      await seenInput;
      const exited = new Promise((resolve) => terminal.onExit(resolve));
      terminal.kill();
      expect(await exited).toEqual(expect.any(Number));
    } finally { lease.dispose(); }
  }, 15_000);

  it('rejects approval under a different Windows account before replacing the current terminal', async () => {
    h.launch = (value, callback) => {
      const { pipe, token } = launchArguments(value);
      runElevatedHost(pipe, token, true);
      callback(null);
    };
    const adapter = await createWindowsTerminalElevation(1000);
    await expect(adapter.prepare(new AbortController().signal)).rejects.toThrow('same Windows account');
  });

  it('rejects an incorrect pipe secret and cancels pending approval without leaving a broker alive', async () => {
    const disconnected = new Promise<void>((resolve) => {
      h.launch = (value, callback) => {
        const { pipe } = launchArguments(value);
        const socket = createConnection(pipe);
        socket.on('error', () => {});
        socket.on('connect', () => socket.write(`${JSON.stringify({ type: 'hello', token: 'wrong' })}\n`));
        socket.on('close', resolve);
        callback(null);
      };
    });
    const adapter = await createWindowsTerminalElevation(10_000);
    const controller = new AbortController();
    const prepared = adapter.prepare(controller.signal);
    const rejected = expect(prepared).rejects.toThrow('cancelled');
    await disconnected;
    controller.abort();
    await rejected;
  });

  it('disables per-session elevation when the entire app is already administrator', async () => {
    h.administrator = true;
    const adapter = await createWindowsTerminalElevation(1000);
    expect(adapter.supported).toBe(false);
    await expect(adapter.prepare(new AbortController().signal)).rejects.toThrow('already elevated');
  });

  it('disconnects safely when its owner drops the connection during approval', async () => {
    const pipe = `\\\\.\\pipe\\studio-elevation-test-${randomBytes(16).toString('hex')}`;
    const token = randomBytes(32).toString('hex');
    let peer: Socket | undefined;
    const closed = new Promise<void>((resolve, reject) => {
      const server = createServer((socket) => {
        peer = socket;
        socket.setEncoding('utf8');
        let buffer = '';
        socket.on('data', (data) => {
          buffer += data;
          if (!buffer.includes('\n')) return;
          const message = JSON.parse(buffer.slice(0, buffer.indexOf('\n')));
          if (message.type !== 'hello') { reject(new Error('unexpected handshake')); return; }
          socket.write(`${JSON.stringify({ type: 'authenticated', token })}\n`);
          socket.destroy();
        });
        socket.on('close', () => { server.close(); resolve(); });
        socket.on('error', reject);
      });
      server.listen(pipe, () => runElevatedHost(pipe, token));
      server.on('error', reject);
    });
    try { await closed; } finally { peer?.destroy(); }
  });
});
