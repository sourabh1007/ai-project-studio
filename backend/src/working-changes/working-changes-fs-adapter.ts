import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { WorkingFilesPort, WorkingGitPort } from './working-changes-contract.js';

/**
 * Thin git process adapter. Output stays as bytes. Reads never take optional
 * locks, so polling the Changes panel cannot make the CLI's own git commands fail,
 * and nothing may prompt (credentials, editors, pagers).
 */
export function createWorkingGitAdapter(executable = 'git'): WorkingGitPort {
  return {
    run(cwd, args, options = {}) {
      return new Promise((resolve) => {
        const child = execFile(executable, args, {
          cwd,
          encoding: 'buffer',
          windowsHide: true,
          maxBuffer: 256 * 1024 * 1024,
          timeout: options.timeoutMs ?? 30_000,
          env: {
            ...process.env,
            ...(options.write ? {} : { GIT_OPTIONAL_LOCKS: '0' }),
            GIT_TERMINAL_PROMPT: '0',
            GCM_INTERACTIVE: 'never',
            GIT_EDITOR: 'true',
            GIT_PAGER: 'cat',
            LC_ALL: 'C',
          },
        }, (error, stdout, stderr) => {
          const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
          const killed = Boolean(error && (error as { killed?: boolean }).killed);
          resolve({
            code,
            stdout: stdout ?? Buffer.alloc(0),
            stderr: killed ? 'git took too long and was stopped.' : (stderr ?? Buffer.alloc(0)).toString('utf8'),
          });
        });
        if (options.stdin !== undefined) child.stdin?.end(options.stdin);
      });
    },
  };
}

export const workingFilesAdapter: WorkingFilesPort = {
  async read(path) {
    try {
      return await readFile(path);
    } catch {
      return null;
    }
  },
  async write(path, data) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  },
  async remove(path) {
    await rm(path, { force: true });
  },
  async realpath(path) {
    try {
      return await realpath(path);
    } catch {
      return null;
    }
  },
};
