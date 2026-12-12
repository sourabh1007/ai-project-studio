import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createConnection, createServer, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { ElevatedTerminalLease, TerminalElevation } from './terminal-permissions.js';
import type { PtyProcess, PtySpawnRequest } from './pty-contract.js';
import { createNodePtySpawner } from './node-pty-spawner.js';
import { resolveExecutable } from './executable-resolver.js';
import { ConflictError } from '../kernel/error-types.js';

const MAX_FRAME = 8 * 1024 * 1024;
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const encode = (value: string) => Buffer.from(value, 'utf16le').toString('base64');
const powershell = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

function frameReader(socket: Socket, receive: (value: any) => void): void {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (data: string) => {
    buffer += data;
    if (Buffer.byteLength(buffer) > MAX_FRAME) {
      socket.destroy();
      return;
    }
    let end: number;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const message = JSON.parse(line);
        if (!message || typeof message !== 'object') { socket.destroy(); return; }
        receive(message);
      }
      catch { socket.destroy(); return; }
    }
  });
}

function send(socket: Socket, value: unknown): void {
  if (socket.destroyed || socket.writableLength > MAX_FRAME) {
    socket.destroy();
    throw new Error('Administrator terminal connection closed or exceeded its output limit.');
  }
  socket.write(`${JSON.stringify(value)}\n`);
}

function equalToken(value: unknown, token: string): boolean {
  return typeof value === 'string' && value.length === token.length
    && timingSafeEqual(Buffer.from(value), Buffer.from(token));
}

/** Native UAC/process/pipe wiring only; permission policy lives in terminal-permissions. */
export async function createWindowsTerminalElevation(timeoutMs: number): Promise<TerminalElevation> {
  if (process.platform !== 'win32') {
    return { supported: false, reason: 'Embedded administrator sessions are available on Windows only.', prepare: async () => { throw new Error('Unsupported platform.'); } };
  }
  const identity = await new Promise<{ sid: string; administrator: boolean } | null>((resolve) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '$i=[Security.Principal.WindowsIdentity]::GetCurrent();@{sid=$i.User.Value;administrator=([Security.Principal.WindowsPrincipal]$i).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)}|ConvertTo-Json -Compress'],
    { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      try { resolve(error ? null : JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
  const reason = !identity ? 'Windows could not verify the current user permissions.'
    : identity.administrator ? 'The app is already elevated. Reopen it normally to isolate administrator rights to one session.' : null;
  return {
    supported: reason === null,
    reason,
    prepare(signal) {
      if (reason) return Promise.reject(new ConflictError(reason));
      signal.throwIfAborted();
      return new Promise<ElevatedTerminalLease>((resolve, reject) => {
        const token = randomBytes(32).toString('hex');
        const pipe = `\\\\.\\pipe\\studio-elevation-${randomBytes(24).toString('hex')}`;
        let accepted: Socket | undefined;
        let settled = false;
        const peers = new Set<Socket>();
        const server = createServer((socket) => {
          if (settled || peers.size >= 4) { socket.destroy(); return; }
          peers.add(socket);
          socket.on('error', () => {});
          socket.on('close', () => peers.delete(socket));
          socket.setTimeout(5_000, () => socket.destroy());
          let authenticated = false;
          frameReader(socket, (message) => {
            if (authenticated) { onMessage(message); return; }
            if (accepted || message.type !== 'hello' || !equalToken(message.token, token)) {
              socket.destroy();
              return;
            }
            if (message.rejected === true) {
              fail(new Error("Use the same Windows account for administrator approval. A different account would lose this session's profile and sign-in."));
              return;
            }
            authenticated = true;
            accepted = socket;
            socket.setTimeout(0);
            send(socket, { type: 'authenticated', token });
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            server.close();
            for (const peer of peers) if (peer !== socket) peer.destroy();
            socket.on('close', () => {
              alive = false;
              finish(null);
            });
            resolve(lease);
          });
        });
        let alive = true;
        let used = false;
        let dataListener: ((data: string) => void) | undefined;
        let exitListener: ((code: number | null) => void) | undefined;
        let ended = false;
        let exitCode: number | null = null;
        let output = '';
        const finish = (code: number | null) => {
          if (ended) return;
          ended = true;
          exitCode = code;
          exitListener?.(code);
          dataListener = undefined;
          exitListener = undefined;
          output = '';
        };
        const onMessage = (message: any) => {
          if (message.type === 'data' && typeof message.data === 'string') {
            if (dataListener) dataListener(message.data);
            else {
              output += message.data;
              if (Buffer.byteLength(output) > MAX_FRAME) accepted?.destroy();
            }
          } else if (message.type === 'exit') finish(typeof message.code === 'number' ? message.code : null);
          else if (message.type === 'error') {
            dataListener?.('\r\nAdministrator terminal failed to start. Request permission again to retry.\r\n');
            accepted?.destroy();
          } else accepted?.destroy();
        };
        const lease: ElevatedTerminalLease = {
          get alive() { return alive; },
          spawn(request) {
            if (!alive || used || !accepted) throw new Error('Request administrator permission again before restarting this session.');
            used = true;
            const pathKey = Object.keys(request.env).find((key) => key.toUpperCase() === 'PATH');
            send(accepted, { type: 'spawn', request: {
              ...request,
              command: resolveExecutable(request.command, { pathEnv: pathKey ? request.env[pathKey] : '' }),
            } });
            return {
              write: (data) => send(accepted!, { type: 'input', data }),
              resize: (cols, rows) => send(accepted!, { type: 'resize', cols, rows }),
              kill: () => { if (!ended) send(accepted!, { type: 'kill' }); },
              onData: (listener) => {
                dataListener = listener;
                if (output) { listener(output); output = ''; }
              },
              onExit: (listener) => { exitListener = listener; if (ended) listener(exitCode); },
            };
          },
          dispose() {
            alive = false;
            if (!accepted || accepted.destroyed) return;
            try { send(accepted, { type: 'kill' }); } catch { accepted.destroy(); }
            const forceClose = setTimeout(() => accepted?.destroy(), 5_000);
            forceClose.unref();
          },
        };
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          alive = false;
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          for (const peer of peers) peer.destroy();
          server.close();
          reject(new ConflictError(error.message));
        };
        const abort = () => fail(new Error('Administrator permission request cancelled. The existing session was not changed.'));
        const timer = setTimeout(() => fail(new Error('Administrator permission request timed out. The existing session was not changed.')), timeoutMs);
        signal.addEventListener('abort', abort, { once: true });
        server.on('error', () => fail(new Error('Could not open the administrator terminal connection.')));
        server.listen(pipe, () => {
          if (settled) return;
          const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(
            `$ErrorActionPreference='Stop';if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne ${quote(identity!.sid)}){` +
            `& ${quote(process.execPath)} ${quote(fileURLToPath(import.meta.url))} '--elevated-terminal-host-rejected' ${quote(pipe)} ${quote(token)};exit 5};` +
            `& ${quote(process.execPath)} ${quote(fileURLToPath(import.meta.url))} '--elevated-terminal-host' ${quote(pipe)} ${quote(token)};exit $LASTEXITCODE`,
          )];
          const script = `$ErrorActionPreference='Stop';try{Start-Process -FilePath ${quote(powershell)} -Verb RunAs -WindowStyle Hidden -ArgumentList ${args.map(quote).join(',')} | Out-Null}catch{exit 1}`;
          execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)],
            { windowsHide: true, timeout: timeoutMs }, (error) => {
              if (error) fail(new Error('Administrator permission was cancelled or denied by Windows. The existing session was not changed.'));
            });
        });
      });
    },
  };
}

export function runElevatedHost(pipe: string, token: string, rejected = false): void {
  const socket = createConnection(pipe);
  let terminal: PtyProcess | undefined;
  let authenticated = false;
  let started = false;
  let closing = false;
  let terminating = false;
  const close = () => {
    if (closing) return;
    closing = true;
    clearTimeout(timer);
    try { terminal?.kill(); } catch { /* The process may already have exited. */ }
    socket.destroy();
  };
  const timer = setTimeout(close, 120_000);
  socket.on('error', close);
  socket.on('close', close);
  socket.on('connect', () => send(socket, { type: 'hello', token, rejected }));
  frameReader(socket, (message) => {
    if (!authenticated) {
      if (message.type !== 'authenticated' || !equalToken(message.token, token)) { close(); return; }
      authenticated = true;
      clearTimeout(timer);
      return;
    }
    if (message.type === 'spawn' && !started) {
      started = true;
      clearTimeout(timer);
      const request = message.request as PtySpawnRequest;
      if (!request || typeof request.command !== 'string' || !Array.isArray(request.args)
        || !request.args.every((arg) => typeof arg === 'string')
        || !request.env || !Object.values(request.env).every((value) => typeof value === 'string')
        || !Number.isInteger(request.cols) || request.cols < 1 || request.cols > 1000
        || !Number.isInteger(request.rows) || request.rows < 1 || request.rows > 1000
        || (request.cwd !== undefined && typeof request.cwd !== 'string')) { close(); return; }
      try {
        terminal = createNodePtySpawner().spawn(request);
        terminal.onData((data) => { try { send(socket, { type: 'data', data }); } catch { close(); } });
        terminal.onExit((code) => {
          if (closing) return;
          terminal = undefined;
          try { send(socket, { type: 'exit', code }); } catch { close(); return; }
          socket.end();
          setTimeout(close, 1000);
        });
      } catch {
        try { send(socket, { type: 'error' }); } catch { close(); return; }
        socket.end();
        setTimeout(close, 1000);
      }
    } else if (message.type === 'input' && typeof message.data === 'string' && message.data.length <= 1_048_576) {
      terminal?.write(message.data);
    } else if (message.type === 'resize' && Number.isInteger(message.cols) && message.cols > 0 && message.cols <= 1000
      && Number.isInteger(message.rows) && message.rows > 0 && message.rows <= 1000) {
      terminal?.resize(message.cols, message.rows);
    } else if (message.type === 'kill') {
      if (!terminal) close();
      else if (!terminating) {
        terminating = true;
        terminal.kill();
      }
    }
    else close();
  });
}

if (process.argv[2] === '--elevated-terminal-host' || process.argv[2] === '--elevated-terminal-host-rejected') {
  runElevatedHost(process.argv[3], process.argv[4], process.argv[2] === '--elevated-terminal-host-rejected');
}
