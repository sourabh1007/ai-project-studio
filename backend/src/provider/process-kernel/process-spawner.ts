import { spawn as nodeSpawn } from 'node:child_process';
import { lowerProcessPriority } from './process-priority.js';
import type { Clock } from '../../kernel/clock.js';
import { LineAssembler } from './stream-reader.js';
import {
  ProcessLifecycle,
  type ProcessLifecycleSnapshot,
} from './process-lifecycle.js';
import { killProcessTree } from './process-tree-kill.js';

export interface SpawnRequest {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  stdin?: 'ignore';
  input?: string;
}

/** Handle to a running process exposing line-oriented output and lifecycle. */
export interface ProcessHandle {
  onStdoutLine(cb: (line: string) => void): void;
  onStderrLine(cb: (line: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
  readonly done: Promise<number | null>;
  snapshot(): ProcessLifecycleSnapshot;
}

export interface ProcessSpawner {
  spawn(request: SpawnRequest): ProcessHandle;
}

/** Minimal shape of a spawned child process this kernel depends on. */
export interface RawStream {
  on(event: 'data', cb: (chunk: Buffer | string) => void): void;
}

export interface RawChildProcess {
  pid?: number;
  stdin?: { end(text: string): void; on(event: 'error', cb: (error: Error) => void): void } | null;
  stdout: RawStream | null;
  stderr: RawStream | null;
  on(event: 'close', cb: (code: number | null) => void): void;
  on(event: 'error', cb: (error: Error) => void): void;
  kill(): void;
}

export type RawSpawn = (
  command: string,
  args: string[],
  options: { env: Record<string, string>; cwd?: string; stdin?: 'ignore' },
) => RawChildProcess;

const defaultRawSpawn: RawSpawn = (command, args, options) => {
  const child = nodeSpawn(command, args, {
    env: options.env,
    cwd: options.cwd,
    stdio: [options.stdin ?? 'pipe', 'pipe', 'pipe'],
    shell: false,
  });
  lowerProcessPriority(child.pid);
  return child as unknown as RawChildProcess;
};

/**
 * A stand-in for a child that was never created because spawn threw
 * synchronously (notably Windows, which raises EINVAL for a .cmd/.bat shim
 * under `shell: false` instead of emitting an async 'error'). It reports the
 * failure through the normal 'error' path so callers see a null exit rather
 * than a thrown exception.
 */
function synthesizeSpawnFailure(error: Error): RawChildProcess {
  return {
    pid: undefined,
    stdout: null,
    stderr: null,
    on(event: 'close' | 'error', cb: (arg: never) => void): void {
      if (event === 'error') {
        queueMicrotask(() => (cb as unknown as (err: Error) => void)(error));
      }
    },
    kill() {},
  };
}

export function createProcessSpawner(
  clock: Clock,
  rawSpawn: RawSpawn = defaultRawSpawn,
): ProcessSpawner {
  return {
    spawn(request) {
      const lifecycle = new ProcessLifecycle(clock);
      const stdoutCbs: ((line: string) => void)[] = [];
      const stderrCbs: ((line: string) => void)[] = [];
      const exitCbs: ((code: number | null) => void)[] = [];
      const stdoutAssembler = new LineAssembler();
      const stderrAssembler = new LineAssembler();

      let child: RawChildProcess;
      try {
        child = rawSpawn(request.command, request.args, {
          env: request.env,
          cwd: request.cwd,
          stdin: request.stdin,
        });
      } catch (error) {
        // spawn can throw synchronously (e.g. Windows EINVAL for a .cmd/.bat
        // shim under shell:false) before any 'error' event could fire. Without
        // this a single bad/missing CLI crashes the whole backend caller
        // (copilot auto-upgrade, agency bootstrap, ...). Fall back to a
        // synthetic child so the failure flows through the same null-exit path.
        child = synthesizeSpawnFailure(error as Error);
      }
      lifecycle.markRunning();

      const pump = (
        stream: RawStream | null,
        assembler: LineAssembler,
        cbs: ((line: string) => void)[],
      ): void => {
        if (!stream) {
          return;
        }
        stream.on('data', (chunk) => {
          for (const line of assembler.push(String(chunk))) {
            for (const cb of cbs) {
              cb(line);
            }
          }
        });
      };

      pump(child.stdout, stdoutAssembler, stdoutCbs);
      pump(child.stderr, stderrAssembler, stderrCbs);

      const done = new Promise<number | null>((resolve) => {
        let settled = false;
        const settle = (code: number | null): void => {
          if (settled) {
            return;
          }
          settled = true;
          const flushTrailing = (
            assembler: LineAssembler,
            cbs: ((line: string) => void)[],
          ): void => {
            const trailing = assembler.flush();
            if (trailing !== undefined) {
              for (const cb of cbs) {
                cb(trailing);
              }
            }
          };
          flushTrailing(stdoutAssembler, stdoutCbs);
          flushTrailing(stderrAssembler, stderrCbs);
          lifecycle.markExited(code);
          for (const cb of exitCbs) {
            cb(code);
          }
          resolve(code);
        };
        child.on('close', settle);
        // A spawn failure (e.g. a missing CLI executable) emits 'error'
        // instead of/without 'close'. Node treats an unhandled 'error' event
        // on an EventEmitter as fatal and crashes the whole process, so this
        // must always be observed here — otherwise a single missing CLI
        // (agency, copilot, ...) takes down the entire backend. Route it
        // through the same settle path as a null exit code, matching how
        // callers already interpret "process never produced a real exit
        // code" (e.g. agency-bootstrapper's install-failure message).
        child.on('error', (error) => {
          if (settled) return;
          if (child.pid === undefined) {
            for (const cb of stderrCbs) cb(`Could not start provider process: ${error.message}`);
            settle(null);
          } else {
            for (const cb of stderrCbs) cb('Provider process reported an error; waiting for confirmed native exit.');
          }
        });
      });

      if (request.input !== undefined) {
        const inputFailed = () => {
          for (const cb of stderrCbs) cb('Provider could not receive the task on standard input.');
          killProcessTree(child.pid, () => child.kill(), undefined, true);
        };
        if (child.stdin) {
          child.stdin.on('error', inputFailed);
          try { child.stdin.end(request.input); }
          catch { queueMicrotask(inputFailed); }
        } else if (child.pid !== undefined) {
          queueMicrotask(inputFailed);
        }
      }

      return {
        onStdoutLine: (cb) => stdoutCbs.push(cb),
        onStderrLine: (cb) => stderrCbs.push(cb),
        onExit: (cb) => exitCbs.push(cb),
        kill: () => killProcessTree(child.pid, () => child.kill(), undefined, true),
        done,
        snapshot: () => lifecycle.snapshot(),
      };
    },
  };
}
