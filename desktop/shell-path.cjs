'use strict';

// macOS apps opened from Finder/Dock inherit launchd's minimal PATH
// (/usr/bin:/bin:/usr/sbin:/sbin), so Homebrew, npm-global and ~/.local/bin CLIs
// are invisible to the backend and provisioning. This recovers the user's
// login-shell PATH once, asynchronously and time-bounded, and adds the common
// install directories so CLI discovery works even when the shell is slow.

const { execFile } = require('node:child_process');
const nodePath = require('node:path');
const os = require('node:os');

const MARKER = '__CW_PATH__';

/** Well-known user CLI directories that a Finder-launched app never sees. */
function wellKnownDirs(platform, home) {
  if (platform === 'win32') return [];
  return [
    ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin'] : []),
    '/usr/local/bin',
    nodePath.posix.join(home, '.local', 'bin'),
    nodePath.posix.join(home, '.npm-global', 'bin'),
  ];
}

/** Merges PATH lists in priority order, dropping empties and duplicates. */
function mergePath(...lists) {
  const seen = new Set();
  const out = [];
  for (const dir of lists.flat()) {
    if (dir && !seen.has(dir)) {
      seen.add(dir);
      out.push(dir);
    }
  }
  return out.join(':');
}

/** Resolves the login shell's PATH, or null when it cannot be read in time. */
function readLoginShellPath({ shell, timeoutMs, execFileImpl }) {
  return new Promise((resolve) => {
    try {
      // Markers isolate PATH from any banner an interactive profile prints.
      execFileImpl(shell, ['-ilc', `printf '${MARKER}%s${MARKER}' "$PATH"`], {
        encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' },
      }, (error, stdout) => {
        const match = !error && new RegExp(`${MARKER}(.*?)${MARKER}`, 's').exec(String(stdout));
        resolve(match ? match[1].trim() : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Returns the PATH the backend should inherit. Unchanged on Windows; on macOS
 * and Linux it prefers the login-shell PATH, then the inherited one, then the
 * well-known directories.
 */
async function hydratePath({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  timeoutMs = 4000,
  execFileImpl = execFile,
  log = () => {},
} = {}) {
  const current = env.PATH ?? '';
  if (platform === 'win32') return current;
  const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  const login = await readLoginShellPath({ shell, timeoutMs, execFileImpl });
  if (!login) log(`login shell PATH unavailable from ${shell}; using inherited PATH`);
  const split = (value) => (value ? value.split(':') : []);
  return mergePath(split(login), split(current), wellKnownDirs(platform, home));
}

module.exports = { hydratePath, mergePath, wellKnownDirs };
