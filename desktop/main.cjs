'use strict';

const { app, BrowserWindow, Menu, shell, nativeTheme, ipcMain, session, clipboard, dialog, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const regression = require('./regression-isolation.cjs').configure(app);
const updateManager = regression?.updater || require('./update-manager.cjs');
const ipcInput = require('./ipc-input.cjs');
const { createBackendFailureLog } = require('./backend-failure-log.cjs');
const { attachRendererRecovery } = require('./renderer-recovery.cjs');
const { createHttpCacheCleanupHandler } = require('./http-cache-cleanup.cjs');
const {
  appearanceArgument, createAppearanceStore, createDebouncedJsonFile, registerAppearanceIpc,
} = require('./appearance-store.cjs');
const { createDesktopNotifier, registerNotificationIpc } = require('./os-notifications.cjs');
const { createStablePort } = require('./stable-port.cjs');
let clipboardAttachmentStore = null;
const {
  requestBackendShutdown,
  requestBackendShutdownIpc,
  waitForChildExit,
} = require('./backend-control.cjs');
const {
  DESKTOP_PROTOCOL_VERSION,
  BackendProtocolMismatchError,
  classifyBackendIdentity,
  parseBackendIdentity,
} = require('./backend-identity.cjs');

// The current top-level app window. Captured in createWindow so the update
// manager (and any future feature) can push messages to the renderer.
let mainWindow = null;
let lastWindowUrl = null;
// Detached ("popped out") session windows, keyed by session id, so a second
// pop-out of the same session focuses the existing window instead of spawning
// a duplicate. Each entry also retains the session payload needed to re-open
// its tab in the main window when the pop-out is returned/closed.
const popoutWindows = new Map();
let startupSplash = null;
let startupCancelled = false;
let startupAbort = new AbortController();
// Bin directories of tools provisioned at startup (Node/npm, Git, GitHub CLI).
// Prepended to the backend's PATH so it resolves the managed copies.
let provisionedBinDirs = [];
let desktopInitialized = false;

const ROOT = app.isPackaged
  ? process.resourcesPath
  : path.resolve(__dirname, '..');
const BACKEND_ENTRY = regression?.backendEntry || path.join(ROOT, 'backend', 'dist', 'main.js');
const UI_DIST = path.join(ROOT, 'ui', 'dist');
const DOCS_DIR = path.join(ROOT, 'docs');
const DOCS_URL = 'https://github.com/sourabh1007/ai-project-studio/tree/main/docs';
const HOST = '127.0.0.1';
const IS_DEV = process.env.CW_DESKTOP_DEV === '1';
const DEV_URL = process.env.CW_DEV_URL || 'http://localhost:5173';

// The app icon, packaged next to main.cjs (see `files` in electron-builder.yml)
// so it resolves both in dev (desktop/build-resources) and inside app.asar. Used
// for the window/taskbar icon and the native About dialog. Loaded lazily and
// cached so a missing file degrades gracefully to the platform default.
const APP_ICON_PATH = path.join(__dirname, 'build-resources', 'icon.png');
let appIconImage;
function appIcon() {
  if (appIconImage === undefined) {
    const image = nativeImage.createFromPath(APP_ICON_PATH);
    appIconImage = image.isEmpty() ? null : image;
  }
  return appIconImage;
}

// Persisted UI theme, used to pick the window's launch background color so a
// light-theme user doesn't get a dark flash before the renderer paints. The
// renderer is the source of truth and pushes updates via the `theme:set` IPC.
const THEME_FILE = path.join(app.getPath('userData'), 'theme.json');
const THEME_BG = { dark: '#0b1020', light: '#eef2fb' };

// Durable record of every unexpected backend death, written next to the
// backend's own logs.
//
// Without this a crash left no evidence anywhere: the backend cannot log its
// own hard exit, the supervisor's stderr goes to a console a packaged app does
// not have, and the renderer's in-memory notice dies with the next reload. The
// diagnostics page then had nothing to show but "unreachable", and the reason
// was unrecoverable. These entries survive both the crash and the restart.
const failureLog = createBackendFailureLog({
  logPath: path.join(app.getPath('userData'), 'logs', 'desktop-supervisor.log'),
  onError: (message) => safeWrite(process.stderr, `${message}\n`),
});

const rendererFailureLog = createBackendFailureLog({
  logPath: path.join(app.getPath('userData'), 'logs', 'desktop-renderer.log'),
  onError: (message) => safeWrite(process.stderr, `${message}\n`),
});

function recordBackendFailure(entry) {
  return failureLog.record(entry);
}

// Read once, then served from memory: every window launch used to re-read it.
let persistedTheme = null;
function readPersistedTheme() {
  if (persistedTheme) return persistedTheme;
  try {
    const mode = JSON.parse(fs.readFileSync(THEME_FILE, 'utf8')).mode;
    persistedTheme = mode === 'light' || mode === 'dark' ? mode : 'dark';
  } catch {
    persistedTheme = 'dark';
  }
  return persistedTheme;
}

// Debounced atomic async write; best effort (a missing theme falls back to dark).
let themeFile = null;
function writePersistedTheme(mode) {
  if (mode === readPersistedTheme()) return;
  persistedTheme = mode;
  themeFile ??= createDebouncedJsonFile(THEME_FILE);
  void themeFile.write({ mode });
}

// Owns appearance.json for every window; created in initializeDesktop.
let appearanceStore = null;
/** Launch argument carrying the saved appearance for a synchronous, flash-free first paint. */
function appearanceLaunchArguments() {
  return appearanceStore ? [appearanceArgument(appearanceStore.read())] : [];
}
const STARTUP_TIMEOUT_MS = Number(process.env.CW_STARTUP_TIMEOUT_MS || 30000);
// Cold backend/module/database initialization can outlast the renderer budget.
// Keep waiting for the same owned child; never adopt an unverified listener.
const BACKEND_STARTUP_TIMEOUT_MS = Number(process.env.CW_STARTUP_TIMEOUT_MS || 120000);
// Leave room after the backend's 5s drain budget for persistence and transport
// closure. Timing out retains ownership; it never escalates to killing the root.
const BACKEND_STOP_TIMEOUT_MS = 10000;
// A force-kill is not cooperative, so this only bounds how long the desktop
// waits for the OS to reap the process before it stops offering to close.
const BACKEND_FORCE_STOP_TIMEOUT_MS = 5000;
// A backend that dies on its own is restarted automatically. The delays grow so
// a build that fails immediately on every launch cannot spin, and the run is
// bounded so a permanently broken backend surfaces to the user instead of
// restarting behind a window that silently fails every request.
const BACKEND_RESTART_DELAYS_MS = [500, 1000, 2000, 5000, 10000];
// Having served for this long means the failure was transient rather than a
// launch defect, so the next crash starts again from the shortest delay.
const BACKEND_RESTART_RESET_MS = 60000;
// The owned-process ledger is refreshed this often while a backend runs, so a
// later force restart or clean start can find processes the backend started.
const OWNED_PROCESS_SNAPSHOT_MS = 90000;
// Reaping leftovers of an earlier run must never hold startup for long.
const STARTUP_REAP_BUDGET_MS = 6000;
const OWNED_PROCESS_LEDGER = path.join(app.getPath('userData'), 'owned-processes.json');

/** @type {import('node:child_process').ChildProcess | null} */
let backend = null;
/** @type {{ host: string, port: number, basePath: string } | null} */
let backendControl = null;
/** @type {Promise<boolean> | null} */
let stoppingBackend = null;
let backendGeneration = 0;
let shutdownAction = null;
let backendOwner = null;
let exitOnlyOwner = null;
let exitOnlyPrompt = null;
let quitConfirmation = null;
let userQuitConfirmed = false;
// Null until startup has proven the backend ready. Crash supervision stays off
// before that, because a backend that never came up is a startup failure with
// its own diagnostics, not something a blind respawn can fix.
let supervisedPort = null;
let backendRestarts = 0;
let backendRestartTimer = null;
// Set once a force restart/quit starts. It bypasses the cooperative gate and
// must never be raced by crash supervision or another shutdown prompt.
let forcing = false;
let forceAction = null;
let ownedProcesses = null;
let ownedProcessTimer = null;

// On Windows, when the app shuts down the stdout/stderr pipe can close before
// the backend's exit/log handlers run; a raw write then throws EPIPE, which
// Electron surfaces as an "Uncaught Exception" dialog in the main process.
// Swallow those stream errors and guard every write so shutdown stays clean.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

/** Writes to a std stream, ignoring broken-pipe errors during shutdown. */
function safeWrite(stream, text) {
  try {
    stream.write(text);
  } catch {
    /* pipe already closed (EPIPE) — nothing to log to */
  }
}

/**
 * Resolves the backend's listen port, reused across launches so the app's page
 * origin — and therefore its `localStorage` (open tabs, explorer collapse, the
 * saved PR-review team roster) — stays stable across restarts and updates. The
 * remembered port lives in the (update-stable) userData directory.
 */
const stablePort = createStablePort({
  host: HOST,
  portFile: path.join(app.getPath('userData'), 'desktop-port.json'),
});

/**
 * Resolves once the backend proves, on /identity, that it is the child this
 * shell just spawned and speaks our protocol version. Rejects on timeout, on
 * child death, or immediately on a protocol mismatch.
 */
function waitForBackend(port) {
  const owner = backendOwner;
  const signal = startupAbort.signal;
  const basePath = (backendControl?.basePath || '/api').replace(/^\/?/, '/').replace(/\/$/, '');
  const url = `http://${HOST}:${port}${basePath}/identity`;
  const expected = {
    launchId: owner.launchId,
    pid: owner.child.pid,
    protocolVersion: DESKTOP_PROTOCOL_VERSION,
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    let request;
    let retryTimer;
    // Kept so a timeout blames the stranger on the port rather than reporting a
    // generic "did not start in time".
    let lastRejection = null;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(retryTimer);
      owner.child.removeListener('exit', stopped);
      owner.child.removeListener('error', stopped);
      signal.removeEventListener('abort', cancelled);
      request?.destroy();
      if (error) reject(error);
      else resolve();
    };
    const stopped = () => finish(backendStartupError(owner));
    const cancelled = () => finish(new Error('Startup cancelled'));
    const timeout = setTimeout(() => finish(new Error(
      lastRejection
        ? `Backend did not start in time. ${lastRejection}`
        : 'Backend did not start in time',
    )), BACKEND_STARTUP_TIMEOUT_MS);
    const retry = () => {
      if (!settled && !retryTimer) retryTimer = setTimeout(attempt, 300);
    };
    const attempt = () => {
      retryTimer = null;
      if (settled) return;
      const req = http.get(url, (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          retry();
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          const verdict = classifyBackendIdentity(parseBackendIdentity(body), expected);
          if (verdict.state === 'ready') finish();
          else if (verdict.state === 'mismatch') finish(new BackendProtocolMismatchError(verdict.reason));
          else {
            lastRejection = verdict.reason;
            retry();
          }
        });
        res.on('error', retry);
      });
      request = req;
      req.on('error', retry);
      req.setTimeout(2000, () => req.destroy());
    };
    owner.child.on('exit', stopped);
    owner.child.on('error', stopped);
    signal.addEventListener('abort', cancelled, { once: true });
    if (signal.aborted) return cancelled();
    if (owner.spawnError || owner.outcome) return stopped();
    attempt();
  });
}

function backendStartupError(owner) {
  if (owner.spawnError) {
    const hint = owner.spawnError.code === 'ENOENT'
      ? 'The Node.js runtime for the backend could not be located. Reopen the app to re-provision it, or set CW_NODE_BIN to a Node 24 executable.'
      : `Unable to start Node.js (${owner.spawnError.code || 'process error'}). Check the executable and its permissions.`;
    return new Error(hint);
  }
  const reason = owner.outcome?.signal || `exit code ${owner.outcome?.code}`;
  return new Error(`The backend stopped before it was ready (${reason}).${owner.stderrTail ? `\n${owner.stderrTail.slice(-1000)}` : ''}`);
}

/** Spawns the backend as a Node process. Electron's bundled Node lacks the
 * experimental `node:sqlite` builtin, so we provision Node 24.20.0. */
function startBackend(port) {
  if (backend || shutdownAction || forcing || !isBackendShutdownConfirmed()) {
    throw new Error('The previous backend is still owned or shutdown is in progress.');
  }
  const userData = app.getPath('userData');
  const nodeBin = process.env.CW_NODE_BIN || 'node';
  const apiBasePath = process.env.CW__api__basePath || '/api';
  const shutdownNonce = randomUUID();
  // Distinct from the shutdown nonce, which authorizes cleanup and must stay
  // secret: this one is published on /identity purely so startup can recognize
  // its own child.
  const launchId = randomUUID();
  const env = {
    ...process.env,
    PATH: require('./dependency-provision.cjs').prependToPath(provisionedBinDirs, process.env.PATH),
    CW__api__port: String(port),
    CW__api__host: HOST,
    CW__api__basePath: apiBasePath,
    CW__persistence__databasePath: path.join(userData, 'workspace.db'),
    CW__session__usageDir: path.join(userData, 'usage'),
    CW__resources__desktopPid: String(process.pid),
    CW__resources__desktopDataPath: userData,
    CW__resources__applicationPath: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
    CW__resources__runtimePaths: JSON.stringify([
      path.dirname(process.execPath), path.dirname(BACKEND_ENTRY), UI_DIST,
      ...(app.isPackaged ? [] : [path.join(ROOT, 'node_modules')]),
    ]),
    CW_UI_DIST: UI_DIST,
    CW_LOG_LEVEL: process.env.CW_LOG_LEVEL || 'info',
    CW_DESKTOP_SHUTDOWN_NONCE: shutdownNonce,
    CW_DESKTOP_LAUNCH_ID: launchId,
    CW_APP_VERSION: app.getVersion(),
  };
  backendControl = { host: HOST, port, basePath: apiBasePath };
  const child = spawn(nodeBin, [BACKEND_ENTRY], {
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    // Show the backend's console window only in development (handy for watching
    // raw Node output); a packaged customer build must never flash a stray
    // command prompt, so hide it there. stdout/stderr are piped and re-logged
    // with a [backend] prefix regardless, so nothing is lost when hidden.
    windowsHide: app.isPackaged,
  });
  ownBackend(child, shutdownNonce, launchId);
}

function isBackendShutdownConfirmed() {
  return backendOwner === null || backendOwner.spawnFailed || (backendOwner.acknowledged &&
    backendOwner.outcome?.code === 0 && backendOwner.outcome.signal == null);
}

function canQuitDesktop() {
  return isBackendShutdownConfirmed() ||
    (exitOnlyOwner === backendOwner && !backend && backendOwner?.outcome != null);
}

function confirmUserQuit() {
  if (quitConfirmation) return quitConfirmation;
  quitConfirmation = (async () => {
    try {
      const { response } = await dialog.showMessageBox({
        type: 'question', title: 'Close AI Project Studio',
        icon: appIcon() || undefined,
        message: 'Close AI Project Studio?',
        detail: backend
          ? 'Closing stops active reviews, tasks, terminals and warmed metasessions. Completed results and workspace data stay saved. Unfinished AI work will need to be retried when you reopen.'
          : 'Your workspace and completed results stay saved. You can reopen AI Project Studio whenever you are ready.',
        buttons: ['Keep open', 'Close app'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1) return false;
      userQuitConfirmed = true;
      app.quit();
      return true;
    } catch {
      safeWrite(process.stderr, '[desktop] Exit confirmation could not be shown; keeping the app open.\n');
      return false;
    } finally {
      quitConfirmation = null;
    }
  })();
  return quitConfirmation;
}

function confirmQuitAfterBackendExit() {
  if (exitOnlyPrompt) return exitOnlyPrompt;
  const owner = backendOwner;
  const message = 'The backend has already stopped. Its cleanup could not be confirmed, so background work may still be running. You can close the desktop without restarting the backend or launching an installer.';
  startupSplash?.fail?.(new Error(message));
  exitOnlyPrompt = (async () => {
    try {
      const { response } = await dialog.showMessageBox({
        type: 'warning', title: 'Backend has stopped', icon: appIcon() || undefined,
        message: 'Close AI Project Studio?',
        detail: message, buttons: ['Keep open', 'Close app'],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1 || backendOwner !== owner || backend || !owner.outcome) return false;
      // This permits only the desktop to exit, not backend replacement or a
      // claim that the crashed process completed cooperative cleanup.
      exitOnlyOwner = owner;
      app.quit();
      return true;
    } catch (error) {
      safeWrite(process.stderr, `[desktop] Could not confirm closing: ${error}\n`);
      reportShutdownFailure('quit');
      return false;
    } finally {
      exitOnlyPrompt = null;
    }
  })();
  return exitOnlyPrompt;
}

/**
 * Offers a way out when the backend is alive but not answering.
 *
 * Cooperative shutdown proves cleanup, so it is always tried first. But when
 * the backend hangs it never exits, never records an `outcome`, and the
 * exit-based escape above stays unreachable — leaving the user stuck behind a
 * "Shutdown not confirmed" dialog whose only button was OK, with no way to
 * close the app. A crashed backend could be escaped while a hung one could
 * not, which is the wrong way round.
 *
 * Force-closing still cannot claim cleanup, so it takes the same exit-only
 * path as a crash: the desktop quits, and no replacement or installer starts.
 */
function confirmQuitAfterUnresponsiveBackend() {
  if (exitOnlyPrompt) return exitOnlyPrompt;
  const owner = backendOwner;
  const child = backend;
  const message = 'The backend is not responding, so its shutdown could not be confirmed and background work may still be running. Closing will stop it forcefully without confirming cleanup.';
  startupSplash?.fail?.(new Error(message));
  exitOnlyPrompt = (async () => {
    try {
      const { response } = await dialog.showMessageBox({
        type: 'warning', title: 'Backend is not responding', icon: appIcon() || undefined,
        message: 'Force close AI Project Studio?',
        detail: message, buttons: ['Keep open', 'Force close'],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1 || backendOwner !== owner || backend !== child) return false;
      // Killing only the root would orphan its terminals, CLI workers and MCP
      // servers, so end the whole owned tree first.
      await ownedProcessControl()?.terminate({ kind: 'force-quit', reason: 'backend not responding', backendPid: child.pid });
      try {
        child.kill('SIGKILL');
      } catch {
        /* Already gone, or unkillable; the exit wait below decides either way. */
      }
      await waitForChildExit(child, BACKEND_FORCE_STOP_TIMEOUT_MS);
      if (backendOwner !== owner || !owner.outcome) {
        reportShutdownFailure('quit');
        return false;
      }
      if (backend === child) {
        backend = null;
        backendControl = null;
      }
      // Permits only the desktop to exit — never a claim that the backend
      // completed cooperative cleanup, and never a backend replacement.
      exitOnlyOwner = owner;
      app.quit();
      return true;
    } catch (error) {
      safeWrite(process.stderr, `[desktop] Could not force close: ${error}\n`);
      reportShutdownFailure('quit');
      return false;
    } finally {
      exitOnlyPrompt = null;
    }
  })();
  return exitOnlyPrompt;
}

function ownBackend(child, nonce, launchId) {
  backend = child;
  backendGeneration += 1;
  const owner = { child, nonce, launchId, acknowledged: false, outcome: null, spawnFailed: false, spawnError: null, stderrTail: '', startedAt: Date.now() };
  backendOwner = owner;
  child.on('message', (message) => {
    if (message?.type === 'shutdown-complete' && message.nonce === nonce) {
      owner.acknowledged = true;
    }
  });
  child.stdout.on('data', (chunk) => safeWrite(process.stdout, `[backend] ${chunk}`));
  child.stderr.on('data', (chunk) => {
    owner.stderrTail = (owner.stderrTail + chunk.toString()).slice(-16384);
    safeWrite(process.stderr, `[backend] ${chunk}`);
  });
  child.on('error', (error) => {
    owner.spawnError = error;
    if (child.pid == null) {
      owner.spawnFailed = true;
      if (backend === child) {
        backend = null;
        backendControl = null;
      }
    }
    safeWrite(process.stderr, `[backend] process error: ${error}\n`);
  });
  child.on('exit', (code, signal) => {
    owner.outcome = { code, signal };
    safeWrite(process.stdout, `[backend] exited with code ${code}\n`);
    if (backend === child) {
      backend = null;
      backendControl = null;
      // Only an *unexpected* death is a failure worth recording; an exit that
      // follows a quit, relaunch or cooperative stop was asked for.
      if (!(shutdownAction || stoppingBackend || exitOnlyOwner || forcing || owner.acknowledged)) {
        recordBackendFailure({
          kind: 'exit',
          code,
          signal,
          stderrTail: owner.stderrTail.slice(-4000),
          uptimeMs: Date.now() - owner.startedAt,
        });
      }
      superviseBackendExit(owner);
    }
  });
}

/** Tells every open window that the backend is gone and will not come back. */
function notifyBackendUnavailable(detail) {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed()) win.webContents.send('backend:unavailable', detail);
    } catch {
      /* A window tearing down cannot receive the notice, and does not need it. */
    }
  }
}

/**
 * Gives up on restarting and tells the user, leaving the app closable.
 *
 * The dead process has already been reaped, so retaining its unconfirmed
 * ownership would only make recovery impossible: it would block both a
 * replacement and the relaunch the renderer is about to offer, trapping the
 * user in a window whose every request fails. Releasing it here permits exactly
 * those two recoveries and still never claims the backend cleaned up.
 */
function reportBackendUnavailable(owner, reason) {
  safeWrite(process.stderr, `[desktop] backend unavailable: ${reason}\n`);
  if (backendOwner === owner && owner.outcome) {
    backendOwner = null;
  }
  const stderrTail = owner.stderrTail.slice(-4000);
  recordBackendFailure({ kind: 'unavailable', reason, stderrTail });
  notifyBackendUnavailable({ reason, stderrTail });
}

/**
 * Restarts a backend that died on its own.
 *
 * A crash used to be terminal. The exit handler dropped the reference and
 * nothing ever spawned a replacement, so the window stayed open against a
 * server that no longer existed: the feature tree timed out, skills hung on
 * skeletons and every review perspective failed at once, with no way back
 * except quitting the app by hand.
 *
 * Only unexpected exits are supervised. An exit that follows a quit, relaunch,
 * force close or cooperative stop was asked for, and restarting there would
 * resurrect the very process the user just stopped.
 */
function superviseBackendExit(owner) {
  if (supervisedPort === null || shutdownAction || stoppingBackend || exitOnlyOwner || forcing ||
      owner.acknowledged || backendOwner !== owner) {
    return;
  }
  if (Date.now() - owner.startedAt >= BACKEND_RESTART_RESET_MS) {
    backendRestarts = 0;
  }
  const delay = BACKEND_RESTART_DELAYS_MS[backendRestarts];
  if (delay === undefined) {
    reportBackendUnavailable(owner, `it stopped ${backendRestarts} times in a row and could not be restarted`);
    return;
  }
  backendRestarts += 1;
  safeWrite(process.stderr, `[desktop] backend exited unexpectedly; restarting in ${delay}ms (attempt ${backendRestarts})\n`);
  backendRestartTimer = setTimeout(() => {
    backendRestartTimer = null;
    if (shutdownAction || exitOnlyOwner || forcing || backend || backendOwner !== owner) return;
    // Safe to release: this process is reaped, so nothing of it survives to be
    // displaced by the replacement.
    backendOwner = null;
    try {
      startBackend(supervisedPort);
      void snapshotOwnedProcesses();
    } catch (error) {
      backendOwner = owner;
      reportBackendUnavailable(owner, `restarting it failed (${error})`);
    }
  }, delay);
  backendRestartTimer.unref?.();
}

async function stopBackend() {
  if (!backend) {
    return isBackendShutdownConfirmed();
  }
  if (stoppingBackend) {
    return stoppingBackend;
  }
  const child = backend;
  const owner = backendOwner;
  const control = backendControl;
  const task = (async () => {
    // Both transports are best-effort *hints*: neither delivery nor its failure
    // says anything about cleanup. A rejected IPC send used to reject this whole
    // step and skip the exit proof below, leaving a live backend recorded as
    // "not confirmed" with no evidence either way. Failures are therefore
    // absorbed independently, and the acknowledgement plus a clean child exit
    // stay the only things that confirm shutdown.
    await Promise.allSettled([
      requestBackendShutdownIpc(child, owner.nonce),
      control ? requestBackendShutdown(control) : Promise.resolve(false),
    ]);
    // Killing the root process cannot confirm cleanup of its owned work.
    const exited = await waitForChildExit(child, BACKEND_STOP_TIMEOUT_MS);
    const confirmed = exited && owner.acknowledged &&
      owner.outcome?.code === 0 && owner.outcome.signal == null;
    if (confirmed && backend === child) {
      backend = null;
      backendControl = null;
    }
    return confirmed;
  })();
  stoppingBackend = task;
  try {
    return await task;
  } finally {
    if (stoppingBackend === task) {
      stoppingBackend = null;
    }
  }
}

function reportShutdownFailure(action) {
  if (forcing) return;
  const message = backendOwner?.outcome && !isBackendShutdownConfirmed()
    ? `Cannot ${action}: the backend exited without confirmed cooperative cleanup. No replacement or installer was started. Keep this window open and check diagnostics before recovering the backend.`
    : `Cannot ${action}: backend shutdown was not confirmed. The app has not quit or started a replacement. Wait for active work to finish, then try again.`;
  safeWrite(process.stderr, `[desktop] ${message}\n`);
  startupSplash?.fail?.(new Error(message));
  void offerForceAfterShutdownFailure(action, message);
}

/**
 * Another shutdown is still in flight and may yet succeed, so this is not a
 * failure: inform without offering a force action that could race it.
 */
function reportShutdownBusy(action, inFlight) {
  if (forcing) return;
  const message = `Cannot ${action} yet: the app is already finishing a ${inFlight}. Wait for it to complete, then try again.`;
  safeWrite(process.stderr, `[desktop] ${message}\n`);
  try {
    void dialog.showMessageBox({ type: 'info', title: 'Shutdown in progress', icon: appIcon() || undefined, message, buttons: ['OK'], noLink: true });
  } catch (error) {
    safeWrite(process.stderr, `[desktop] Could not show the shutdown notice: ${error}\n`);
  }
}

/**
 * The cooperative gate stays strict, but its failure is no longer a dead end:
 * the user may force a restart (or, for quit, a force quit) instead. An update
 * never continues into its installer after a forced kill; it only restarts.
 */
async function offerForceAfterShutdownFailure(action, message) {
  const relaunch = action !== 'quit';
  try {
    const { response } = await dialog.showMessageBox({
      type: 'warning', title: 'Shutdown not confirmed', icon: appIcon() || undefined,
      message, detail: forceDetail(relaunch),
      buttons: ['Cancel', relaunch ? 'Force restart' : 'Force quit'],
      defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) return false;
    return await forceTerminate({ reason: `${action} not confirmed`, relaunch, confirmed: true });
  } catch (error) {
    safeWrite(process.stderr, `[desktop] Could not offer a forced ${relaunch ? 'restart' : 'quit'}: ${error}\n`);
    dialog.showErrorBox('Shutdown not confirmed', message);
    return false;
  }
}

function forceDetail(relaunch) {
  return `${relaunch ? 'Force restart' : 'Force quit'} ends the backend and every CLI, terminal, metasession and MCP process AI Project Studio started, plus leftovers from earlier runs. Running terminal work and unfinished AI work are lost; your saved workspace and completed results are kept.${relaunch ? ' The app then starts again with fresh processes.' : ''}`;
}

/** The app's own process signatures, used to recognize orphans of earlier runs. */
function appProcessSignatures() {
  return [
    path.join(app.getPath('userData'), 'runtime') + path.sep,
    BACKEND_ENTRY,
    path.join(path.dirname(BACKEND_ENTRY), 'automation', 'mcp', 'studio-mcp-server.js'),
  ];
}

function ownedProcessControl() {
  if (ownedProcesses) return ownedProcesses;
  try {
    ownedProcesses = require('./force-restart.cjs').createDesktopOwnedProcessControl({
      platform: process.platform,
      env: process.env,
      execFile: require('node:child_process').execFile,
      kill: (pid, signal) => process.kill(pid, signal),
      fs: fs.promises,
      ledgerFile: OWNED_PROCESS_LEDGER,
      signatures: appProcessSignatures(),
      selfPid: process.pid,
      getBackendPid: () => backend?.pid ?? null,
      record: (entry) => recordBackendFailure(entry),
      report: (text) => safeWrite(process.stderr, `[desktop] owned processes: ${text}\n`),
    });
  } catch (error) {
    safeWrite(process.stderr, `[desktop] Owned-process control unavailable: ${error}\n`);
  }
  return ownedProcesses;
}

async function forgetConfirmedLaunch(owner) {
  if (!owner?.launchId) return;
  try {
    await ownedProcessControl()?.forgetLaunch(owner.launchId);
  } catch {
    /* The ledger is advisory; a stale entry is only re-checked by pid and start time. */
  }
}

function snapshotOwnedProcesses() {
  return Promise.resolve(ownedProcessControl()?.snapshot({ launchId: backendOwner?.launchId ?? null }))
    .catch(() => {});
}

function startOwnedProcessMonitor() {
  void snapshotOwnedProcesses();
  if (ownedProcessTimer) return;
  ownedProcessTimer = setInterval(() => void snapshotOwnedProcesses(), OWNED_PROCESS_SNAPSHOT_MS);
  ownedProcessTimer.unref?.();
}

/** Ends leftovers of an earlier run so they cannot hold the port, databases or CLI locks. */
async function reapPreviousRun(splash) {
  splash?.progress?.('Cleaning up processes from the previous session…');
  const result = await Promise.resolve(ownedProcessControl()?.reapLeftovers({ budgetMs: STARTUP_REAP_BUDGET_MS }))
    .catch(() => null);
  if (result?.targeted) {
    safeWrite(process.stderr, `[desktop] Ended ${result.killed} leftover process(es) from an earlier run${result.survivors.length ? `; ${result.survivors.length} could not be ended` : ''}.\n`);
  }
  return result;
}

/**
 * Force restart (or force quit): ends every process the app owns without the
 * backend's cooperation, verifies, records the outcome, then relaunches or
 * exits. Deliberately outside the cooperative gate — `stoppingBackend` and
 * `shutdownAction` cannot block it — and crash supervision is disabled first so
 * the killed backend is never respawned.
 */
function forceTerminate({ reason, relaunch = true, confirmed = false }) {
  if (forceAction) return forceAction;
  forceAction = (async () => {
    if (!confirmed && !(await confirmForce(relaunch))) return false;
    forcing = true;
    supervisedPort = null;
    if (backendRestartTimer) {
      clearTimeout(backendRestartTimer);
      backendRestartTimer = null;
    }
    if (ownedProcessTimer) {
      clearInterval(ownedProcessTimer);
      ownedProcessTimer = null;
    }
    startupCancelled = true;
    startupAbort.abort();
    notifyLifecycleState('closing');
    const result = await ownedProcessControl()?.terminate({
      kind: relaunch ? 'force-restart' : 'force-quit', reason,
    }) ?? null;
    if (result?.survivors.length) await reportForceSurvivors(result.survivors, relaunch);
    if (relaunch) app.relaunch();
    app.exit(0);
    return true;
  })().catch((error) => {
    safeWrite(process.stderr, `[desktop] Force ${relaunch ? 'restart' : 'quit'} failed: ${error}\n`);
    if (forcing) {
      if (relaunch) app.relaunch();
      app.exit(0);
      return true;
    }
    return false;
  }).finally(() => {
    forceAction = null;
  });
  return forceAction;
}

async function confirmForce(relaunch) {
  try {
    const { response } = await dialog.showMessageBox({
      type: 'warning', title: relaunch ? 'Force restart' : 'Force quit', icon: appIcon() || undefined,
      message: relaunch ? 'Force restart AI Project Studio?' : 'Force quit AI Project Studio?',
      detail: forceDetail(relaunch),
      buttons: ['Cancel', relaunch ? 'Force restart' : 'Force quit'],
      defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  } catch (error) {
    safeWrite(process.stderr, `[desktop] Force confirmation could not be shown: ${error}\n`);
    return false;
  }
}

async function reportForceSurvivors(survivors, relaunch) {
  const names = survivors.slice(0, 10).map((p) => `${p.name || 'process'} (PID ${p.pid})`).join('\n');
  try {
    await dialog.showMessageBox({
      type: 'warning', title: 'Some processes could not be ended', icon: appIcon() || undefined,
      message: `${survivors.length} process${survivors.length === 1 ? '' : 'es'} started by AI Project Studio could not be ended.`,
      detail: `${names}\n\n${relaunch ? 'The app restarts anyway. ' : ''}End them from Task Manager if they keep running.`,
      buttons: ['OK'], defaultId: 0, noLink: true,
    });
  } catch {
    /* Already logged in desktop-supervisor.log; the restart must continue. */
  }
}

function releaseFailedUpdateGate() {
  if (shutdownAction?.action === 'update' && shutdownAction.confirmed && isBackendShutdownConfirmed()) {
    shutdownAction = null;
    notifyLifecycleState('running');
  }
}

function notifyLifecycleState(state) {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed()) win.webContents.send('app:lifecycle', state);
    } catch {
      // A renderer already tearing down must not prevent cooperative cleanup.
    }
  }
}

function runAfterBackendStop(action, proceed, terminal = true) {
  if (shutdownAction) {
    if (shutdownAction.action === action) {
      return shutdownAction.promise;
    }
    reportShutdownBusy(action, shutdownAction.action);
    return Promise.resolve(false);
  }
  const generation = backendGeneration;
  const attempt = { action, generation, confirmed: false, promise: null };
  shutdownAction = attempt;
  notifyLifecycleState('closing');
  attempt.promise = (async () => {
    try {
      if (await stopBackend() !== true || !isBackendShutdownConfirmed() ||
          backend || backendGeneration !== generation) {
        if (action === 'quit' && !backend && backendOwner?.outcome &&
            backendGeneration === generation) {
          return await confirmQuitAfterBackendExit();
        }
        // Alive but unresponsive: no `outcome` will ever arrive, so without
        // this the user is trapped in an app that refuses to close.
        if (action === 'quit' && backend && backendGeneration === generation) {
          return await confirmQuitAfterUnresponsiveBackend();
        }
        reportShutdownFailure(action);
        return false;
      }
      attempt.confirmed = true;
      // A force restart/quit took over while this stop was in flight: it owns the
      // exit, so never run the normal follow-up (a relaunch or an update installer).
      if (forcing) {
        attempt.confirmed = false;
        return false;
      }
      // Confirmed cleanup proves this launch's tree is gone; earlier runs'
      // unconfirmed leftovers stay in the ledger until they are seen dead.
      await forgetConfirmedLaunch(backendOwner);
      proceed();
      return true;
    } catch {
      attempt.confirmed = false;
      reportShutdownFailure(action);
      return false;
    } finally {
      // Retain successful terminal-action ownership until the actual quit is
      // admitted; a completed promise alone must not permit a replacement.
      if (shutdownAction === attempt && (!attempt.confirmed || !terminal)) {
        shutdownAction = null;
        if (action === 'quit') userQuitConfirmed = false;
        notifyLifecycleState('running');
      }
    }
  })();
  return attempt.promise;
}

/** Origin (scheme://host:port) of the app's own page, used to gate IPC and navigation. */
let appOrigin = null;

/** Records the trusted app origin from the URL the window loads. */
function setAppOrigin(loadUrl) {
  try {
    appOrigin = new URL(loadUrl).origin;
  } catch {
    appOrigin = null;
  }
}

/**
 * True when an IPC message originates from our own top-level app frame. Guards
 * the main-process handlers so a compromised/injected subframe or unexpected
 * origin cannot drive privileged actions (reveal file, theme).
 */
function isTrustedSender(event) {
  const frame = event.senderFrame;
  if (!frame || !appOrigin) {
    return false;
  }
  try {
    return new URL(frame.url).origin === appOrigin;
  } catch {
    return false;
  }
}

/**
 * Opens the product documentation that ships inside the app. Prefers the bundled
 * docs (staged into `resources/docs` at build time, README included), opening the
 * README first and falling back to the docs folder; if neither can be opened by
 * the OS it opens the online docs in the browser.
 */
async function openDocs() {
  const candidates = [
    path.join(DOCS_DIR, 'README.md'),
    path.join(ROOT, 'README.md'),
    DOCS_DIR,
  ];
  for (const target of candidates) {
    if (!fs.existsSync(target)) {
      continue;
    }
    const error = await shell.openPath(target);
    if (!error) {
      return;
    }
  }
  void shell.openExternal(DOCS_URL);
}

/** Shows the native About dialog with the app version and runtime details. */
function showAboutDialog(win) {
  const icon = appIcon();
  void dialog.showMessageBox(win ?? undefined, {
    type: 'info',
    ...(icon ? { icon } : {}),
    title: 'About AI Project Studio',
    message: 'AI Project Studio',
    detail: `Version ${app.getVersion()}\nElectron ${process.versions.electron}\nNode ${process.versions.node}\nChromium ${process.versions.chrome}`,
    buttons: ['OK', 'Documentation'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }).then((result) => {
    if (result.response === 1) {
      void openDocs();
    }
  });
}

/**
 * macOS needs native editing roles for the responder chain and Command key
 * equivalents. Windows/Linux leave keyboard copy/paste to the renderer/browser
 * and use accelerator-free menu clicks. On Windows an `accelerator` with
 * `registerAccelerator: false` still fires the menu item's click on the
 * keystroke (electron/electron#18295); for Paste that dispatches a SECOND
 * trusted `paste` event on top of the renderer's own handling, which is the
 * terminal's intermittent double-paste. Mouse menu clicks still dispatch the
 * native editing event once; the terminal's capture listeners own those
 * events, and cut remains Chromium-owned.
 */
function installApplicationMenu() {
  const isMac = process.platform === 'darwin';
  const editSubmenu = [
    { role: 'undo' },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    ...(isMac ? [
      { role: 'copy' },
      { role: 'paste' },
      { role: 'pasteAndMatchStyle' },
    ] : [{
      label: 'Copy',
      click: (_item, win) => win?.webContents.copy(),
    },
    // No accelerator — keyboard paste is owned by the renderer (see above).
    {
      label: 'Paste',
      click: (_item, win) => win?.webContents.paste(),
    },
    {
      label: 'Paste and Match Style',
      click: (_item, win) => win?.webContents.pasteAndMatchStyle(),
    }]),
    { role: 'delete' },
    { role: 'selectAll' },
  ];
  const helpSubmenu = [
    {
      label: 'Documentation',
      accelerator: 'F1',
      click: () => void openDocs(),
    },
    { type: 'separator' },
    {
      label: 'Check for Updates…',
      click: () => void updateManager.checkForUpdates(true),
    },
    { type: 'separator' },
    {
      // Handled entirely in the main process, so it still works when the
      // interface or the backend is frozen.
      label: 'Force Restart…',
      click: () => void forceTerminate({ reason: 'menu', relaunch: true }),
    },
    ...(isMac
      ? []
      : [
          { type: 'separator' },
          {
            label: 'About AI Project Studio',
            click: (_item, win) => showAboutDialog(win),
          },
        ]),
  ];
  // The UI zoom preference is owned by the renderer (Settings ▸ Appearance and
  // Ctrl/Cmd+=/-/0), so the menu forwards commands instead of using Electron's
  // zoom roles, which would change the zoom without updating the preference.
  // No accelerators: on Windows they would fire alongside the renderer chords.
  const sendZoom = (command) => (_item, win) => win?.webContents.send('ui:zoom', command);
  const viewSubmenu = [
    { role: 'reload' },
    { role: 'forceReload' },
    { role: 'toggleDevTools' },
    { type: 'separator' },
    { label: 'Actual Size', click: sendZoom('reset') },
    { label: 'Zoom In', click: sendZoom('in') },
    { label: 'Zoom Out', click: sendZoom('out') },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { label: 'Edit', submenu: editSubmenu },
    { label: 'View', submenu: viewSubmenu },
    { role: 'windowMenu' },
    { role: 'help', submenu: helpSubmenu },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(loadUrl, splash = null) {
  lastWindowUrl = loadUrl;
  installApplicationMenu();
  const launchTheme = readPersistedTheme();
  const icon = appIcon();
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: THEME_BG[launchTheme],
    title: 'AI Project Studio',
    show: !splash,
    ...(icon ? { icon } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: appearanceLaunchArguments(),
    },
  });
  let painted = false;
  let loaded = false;
  let appReady = false;
  let revealed = false;
  const startupTimer = splash ? setTimeout(() => {
    splash.fail(new Error('The interface is taking too long to load. You can close the app and try again.'));
  }, STARTUP_TIMEOUT_MS) : null;
  const reveal = () => {
    if (!splash || revealed || !painted || !loaded || !appReady || startupCancelled || win.isDestroyed()) return;
    revealed = true;
    clearTimeout(startupTimer);
    splash.complete(win);
    if (startupSplash === splash) startupSplash = null;
  };
  superviseRenderer(win, loadUrl, 'main', () => !splash || revealed);
  const onReady = (event) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || !isTrustedSender(event)) return;
    appReady = true;
    reveal();
  };
  ipcMain.on('app:ready', onReady);
  if (splash) {
    win.once('ready-to-show', () => { painted = true; reveal(); });
    win.webContents.on('render-process-gone', (_event, details) => {
      if (!revealed) splash.fail(new Error(`The interface stopped while loading (${details.reason}). Please close the app and try again.`));
    });
  }
  const load = () => {
    if (splash && startupCancelled) return;
    void win.loadURL(loadUrl).then(() => { loaded = true; reveal(); }).catch((error) => {
      safeWrite(process.stderr, `[desktop] Interface load failed: ${error}\n`);
    });
  };

  // Open external links in the system browser, keep app links in-window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (ipcInput.isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Block any in-page navigation away from the app's own origin. Legitimate
  // external links go through the window-open handler above; anything else
  // (e.g. an injected redirect) is denied and sent to the system browser.
  win.webContents.on('will-navigate', (event, url) => {
    let sameOrigin = false;
    try {
      sameOrigin = appOrigin !== null && new URL(url).origin === appOrigin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) {
      event.preventDefault();
      if (ipcInput.isExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  // If the very first load hits a transient failure (backend not fully serving
  // yet, a navigation blip, etc.) the window would otherwise stay blank forever
  // because nothing reloads it. Retry the load a few times with a short backoff
  // so the window recovers on its own instead of showing a blank page.
  const MAX_LOAD_RETRIES = 20;
  let loadRetries = 0;
  win.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 (ERR_ABORTED) fires for benign in-page navigations; ignore it. Only
    // retry main-frame failures for our own app URL.
    if (!isMainFrame || errorCode === -3) {
      return;
    }
    if (loadRetries >= MAX_LOAD_RETRIES || win.isDestroyed()) {
      safeWrite(
        process.stderr,
        `[desktop] Giving up loading ${loadUrl} after ${loadRetries} retries: ${errorCode} ${errorDescription}\n`,
      );
      if (splash && !revealed) {
        clearTimeout(startupTimer);
        splash.fail(new Error(`Unable to load the interface: ${errorDescription} (${errorCode}). Please close the app and try again.`));
      }
      return;
    }
    loadRetries += 1;
    safeWrite(
      process.stderr,
      `[desktop] Load failed (${errorCode} ${errorDescription}); retry ${loadRetries}/${MAX_LOAD_RETRIES}\n`,
    );
    setTimeout(() => {
      if (!win.isDestroyed()) {
        load();
      }
    }, 300);
  });

  load();
  mainWindow = win;
  win.on('close', (event) => {
    if (canQuitDesktop() && (userQuitConfirmed || shutdownAction?.confirmed ||
        (exitOnlyOwner !== null && exitOnlyOwner === backendOwner))) {
      return;
    }
    event.preventDefault();
    if (shutdownAction) {
      return;
    }
    // Every platform quits the whole app when the last main window closes.
    // macOS used to only stop the backend and keep the process alive in the
    // dock, which left the app in a headless limbo and felt like it "didn't
    // close". Routing through app.quit() runs the same cooperative shutdown in
    // `before-quit`, so Windows, Linux and macOS behave identically.
    app.quit();
  });
  win.on('closed', () => {
    ipcMain.removeListener('app:ready', onReady);
    if (startupTimer) clearTimeout(startupTimer);
    if (mainWindow === win) {
      mainWindow = null;
      // Pop-outs belong to the IDE window, not an independent headless app.
      for (const { window } of popoutWindows.values()) {
        if (!window.isDestroyed()) window.destroy();
      }
      popoutWindows.clear();
    }
  });
  return win;
}

function superviseRenderer(win, url, role, canRecover = () => true) {
  attachRendererRecovery({
    window: win, url, canRecover,
    isQuitting: () => startupCancelled || shutdownAction !== null,
    record: (entry) => {
      const recorded = rendererFailureLog.record({ window: role, ...entry });
      safeWrite(process.stderr, `[desktop] Renderer failure: ${JSON.stringify(recorded)}\n`);
    },
    showFailure: () => dialog.showErrorBox('Studio interface unavailable',
      'The interface could not recover. Close and reopen Studio. Your saved workspace has not been deleted.'),
    confirmReload: async () => {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Studio is not responding',
        message: 'The interface is not responding.',
        detail: 'You can wait or reload just the interface. Reloading may discard unsent input; backend sessions are not restarted.',
        buttons: ['Wait', 'Reload interface'],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
  });
}

/**
 * Builds the same-origin URL that renders a single detached workspace tab (a
 * session terminal or an agent board). The renderer reads `?popout=tab` plus
 * the tab payload from the hash (kept out of the query string, which some
 * backends log). Returns null when there is no known app origin yet.
 */
function buildPopoutUrl(tab, label) {
  if (!lastWindowUrl) {
    return null;
  }
  try {
    const url = new URL(lastWindowUrl);
    url.search = '?popout=tab';
    url.hash =
      '#' + encodeURIComponent(JSON.stringify({ tab, label: label ?? '' }));
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Opens (or focuses) a detached OS window hosting one workspace tab (a session
 * terminal or an agent board). The window carries its own taskbar entry and can
 * move to another monitor. Closing it — or its in-window "return to IDE"
 * control — re-opens the tab in the main window, so nothing is lost.
 */
function openPopoutWindow(tab, label) {
  const tabId = tab && typeof tab.id === 'string' ? tab.id : null;
  if (!tabId) {
    return false;
  }
  const existing = popoutWindows.get(tabId);
  if (existing && !existing.window.isDestroyed()) {
    if (existing.window.isMinimized()) existing.window.restore();
    existing.window.focus();
    return true;
  }
  const loadUrl = buildPopoutUrl(tab, label);
  if (!loadUrl) {
    return false;
  }
  const launchTheme = readPersistedTheme();
  const icon = appIcon();
  const win = new BrowserWindow({
    width: 1000,
    height: 760,
    minWidth: 480,
    minHeight: 360,
    backgroundColor: THEME_BG[launchTheme],
    title: label ? `${label} · AI Project Studio` : 'AI Project Studio',
    ...(icon ? { icon } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: appearanceLaunchArguments(),
    },
  });
  superviseRenderer(win, loadUrl, 'popout');

  // Same navigation guards as the main window: external links go to the system
  // browser, and any cross-origin navigation is denied.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (ipcInput.isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    let sameOrigin = false;
    try {
      sameOrigin = appOrigin !== null && new URL(url).origin === appOrigin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin) {
      event.preventDefault();
      if (ipcInput.isExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  popoutWindows.set(tabId, { window: win, tab, label: label ?? '' });
  win.on('closed', () => {
    const tracked = popoutWindows.get(tabId);
    if (tracked && tracked.window === win) {
      popoutWindows.delete(tabId);
    }
    // Returning a detached tab to the IDE must never lose it: re-open it in the
    // main window (if one is still alive) when the pop-out closes.
    if (!shutdownAction && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tab:return', { tab, label: label ?? '' });
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  void win.loadURL(loadUrl).catch((error) => {
    safeWrite(process.stderr, `[desktop] Pop-out load failed: ${error}\n`);
  });
  return true;
}

/**
 * Applies a Content-Security-Policy to every document the app loads. Restricts
 * scripts/connections/frames to the app's own origin so injected content cannot
 * pull in remote code or exfiltrate over the network. Skipped in dev, where the
 * Vite HMR client relies on eval and websocket origins CSP would block.
 */
function applyContentSecurityPolicy() {
  if (IS_DEV) {
    return;
  }
  const policy = [
    "default-src 'self'",
    // Bundled app scripts are same-origin; 'unsafe-inline' covers Vite's tiny
    // inline module-preload polyfill while still blocking remote scripts.
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    // GitHub profile pictures only (github.com/<login>.png redirects to the
    // avatar CDN). Azure DevOps pictures arrive from the backend as data: URLs.
    "img-src 'self' data: https://github.com https://avatars.githubusercontent.com",
    "font-src 'self' data:",
    // Same-origin API + terminal WebSocket only.
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [policy],
      },
    });
  });
}

function initializeDesktop() {
  // Group windows under our own taskbar identity (and pick up the packaged icon)
  // on Windows instead of the generic electron.exe entry.
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.sourabh1007.aiprojectstudio');
  }
  // Native chrome (title bar + menu bar) follows the app theme. Seed from the
  // persisted value so the launch chrome matches the window background; the
  // renderer syncs the authoritative value once it mounts.
  nativeTheme.themeSource = readPersistedTheme();
  appearanceStore = createAppearanceStore(path.join(app.getPath('userData'), 'appearance.json'));
  registerAppearanceIpc({
    ipcMain,
    store: appearanceStore,
    isTrustedSender: (event) => isTrustedSender(event) && event.senderFrame === event.sender.mainFrame,
    changed: (key, value, sender) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && window.webContents !== sender) {
          window.webContents.send('appearance:changed', key, value);
        }
      }
    },
  });
  ipcMain.on('theme:set', (event, mode) => {
    if (!isTrustedSender(event)) {
      return;
    }
    if (ipcInput.isThemeMode(mode)) {
      nativeTheme.themeSource = mode;
      writePersistedTheme(mode);
    }
  });

  // Native notifications, taskbar badge/flash and progress for the renderer's
  // notification centre. Clicking a notification focuses the main window and
  // tells it which entry to open.
  registerNotificationIpc({
    ipcMain,
    isTrustedSender,
    isMainWindowSender: (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents),
    notifier: createDesktopNotifier({
      Notification: require('electron').Notification,
      app,
      nativeImage,
      platform: process.platform,
      getWindow: () => mainWindow,
      icon: appIcon() || undefined,
    }),
  });

  // Reveal a session-created file in the OS file explorer. Guarded to a safe
  // absolute path so a malformed or relative message can't crash the main
  // process or resolve against an unexpected working directory.
  ipcMain.on('file:reveal', (event, filePath) => {
    if (!isTrustedSender(event)) {
      return;
    }
    if (ipcInput.isRevealablePath(filePath)) {
      shell.showItemInFolder(filePath);
    }
  });

  // Open an external link (e.g. the GitHub device-flow verification page) in
  // the user's default browser. Restricted to web/mail protocols so the
  // renderer can't ask the OS to launch arbitrary protocols.
  ipcMain.on('link:open', (event, url) => {
    if (!isTrustedSender(event)) {
      return;
    }
    if (ipcInput.isExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  ipcMain.handle('app:relaunch', (event) => {
    if (!isTrustedSender(event)) {
      return false;
    }
    return runAfterBackendStop('relaunch', () => {
      app.relaunch();
      app.exit(0);
    });
  });

  // Force variants end every owned process without the backend's cooperation.
  // Main shows its own native confirmation, so a renderer cannot skip it.
  ipcMain.handle('app:forceRestart', (event) => {
    if (!isTrustedSender(event)) {
      return false;
    }
    return forceTerminate({ reason: 'renderer', relaunch: true });
  });
  ipcMain.handle('app:forceQuit', (event) => {
    if (!isTrustedSender(event)) {
      return false;
    }
    return forceTerminate({ reason: 'renderer', relaunch: false });
  });

  // Native folder picker for choosing a local checkout/clone directory when
  // adding a repository, so the user can browse instead of typing a raw path.
  // Returns the selected absolute path, or null if the dialog was dismissed.
  ipcMain.handle('dialog:selectDirectory', async (event, options) => {
    if (!isTrustedSender(event)) {
      return null;
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    const opts = options && typeof options === 'object' ? options : {};
    const dialogOptions = { properties: ['openDirectory', 'createDirectory'] };
    if (typeof opts.title === 'string' && opts.title) {
      dialogOptions.title = opts.title;
    }
    if (typeof opts.defaultPath === 'string' && opts.defaultPath) {
      dialogOptions.defaultPath = opts.defaultPath;
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  // Detachable tab windows. Tear a session terminal or agent board out of the
  // IDE into its own OS window, and return it. Guarded to our own frame so only
  // the trusted app can spawn windows.
  ipcMain.handle('window:popOut', (event, request) => {
    if (!isTrustedSender(event)) {
      return false;
    }
    const payload = request && typeof request === 'object' ? request : {};
    const tab = payload.tab;
    if (!tab || typeof tab !== 'object' || typeof tab.id !== 'string') {
      return false;
    }
    const label = typeof payload.label === 'string' ? payload.label : '';
    return openPopoutWindow(tab, label);
  });

  // Return the sender's pop-out window to the IDE by closing it; the window's
  // own 'closed' handler re-opens the tab in the main window.
  ipcMain.handle('window:popIn', (event) => {
    if (!isTrustedSender(event)) {
      return false;
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && win !== mainWindow && !win.isDestroyed()) {
      win.close();
      return true;
    }
    return false;
  });

  // Exposes the packaged app version to the renderer's About section.
  ipcMain.handle('app:getVersion', (event) => {
    if (!isTrustedSender(event)) {
      return '';
    }
    return app.getVersion();
  });
  ipcMain.handle('resources:clearHttpCache', createHttpCacheCleanupHandler({
    isTrustedSender,
    getSession: () => session.defaultSession,
    now: () => Date.now(),
    reportError: (message) => safeWrite(process.stderr, `[desktop] HTTP cache cleanup failed: ${message}\n`),
  }));

  // Backend crash evidence, served from the main process so it is still
  // readable when the backend — and therefore its own API — is gone. That is
  // exactly when it is needed.
  ipcMain.handle('diagnostics:backend', (event) => {
    if (!isTrustedSender(event)) {
      return null;
    }
    return {
      logDirectory: failureLog.logDirectory,
      failures: failureLog.recent(10),
    };
  });

  // Auto-update IPC. All guarded to our own frame; the update manager itself is
  // defensive so a rejected/failed update never surfaces as an exception here.
  ipcMain.handle('update:getState', (event) => {
    if (!isTrustedSender(event)) {
      return null;
    }
    return updateManager.getState();
  });
  ipcMain.handle('update:check', (event) => {
    if (!isTrustedSender(event)) {
      return null;
    }
    return updateManager.checkForUpdates(true);
  });
  ipcMain.handle('update:download', (event) => {
    if (!isTrustedSender(event)) {
      return null;
    }
    return updateManager.downloadUpdate();
  });
  ipcMain.handle('update:install', (event) => {
    if (!isTrustedSender(event)) {
      return null;
    }
    return updateManager.installNow();
  });

  // Opens the documentation that ships with the app (same as Help ▸ Documentation).
  ipcMain.on('app:openDocs', (event) => {
    if (!isTrustedSender(event)) {
      return;
    }
    void openDocs();
  });

  // Native clipboard bridge. The renderer's async `navigator.clipboard` API is
  // unreliable under Electron's sandbox (writes silently reject when the
  // document isn't considered focused), so terminal copy/paste is routed
  // through the main process's native clipboard module instead.
  const clipboardBridge = require('./clipboard.cjs').adaptClipboard(clipboard, require('electron').ClipboardItem);
  require('./clipboard.cjs').registerClipboardIpc(ipcMain, clipboardBridge, isTrustedSender);
  if (regression) {
    ipcMain.handle('clipboard:smoke', (event) => {
      if (!isTrustedSender(event)) return { status: 'unsupported' };
      return require('./regression-clipboard.cjs').runClipboardSmoke(clipboardBridge,
        (expression) => event.sender.executeJavaScript(expression));
    });
  }

  ipcMain.handle('clipboard:read', (event) => {
    if (!isTrustedSender(event)) {
      return '';
    }
    return clipboard.readText();
  });

  const getAttachmentStore = () => {
    const { createOwnedAttachmentStore } = require('./owned-attachments.cjs');
    clipboardAttachmentStore ??= createOwnedAttachmentStore({
      root: path.join(app.getPath('userData'), 'clipboard-attachments'),
    });
    return clipboardAttachmentStore;
  };
  const readAttachment = require('./owned-attachments.cjs').createClipboardAttachmentReader({
    clipboard, nativeImage,
  });
  // Return structured paths; only app-created images acquire an owned lease.
  ipcMain.handle('clipboard:readImage', (event, request) => {
    if (!isTrustedSender(event)) {
      return { status: 'error', error: 'untrusted' };
    }
    return readAttachment({ store: getAttachmentStore(), sessionId: request?.sessionId });
  });
  require('./owned-attachments.cjs').registerAttachmentManagementIpc({
    ipcMain, isTrustedSender, getStore: getAttachmentStore,
    confirmRemoval: async ({ count }) => {
      const result = await dialog.showMessageBox({
        type: 'warning', buttons: ['Cancel', 'Delete images'], defaultId: 0, cancelId: 0,
        noLink: true, title: 'Delete retained clipboard images',
        message: `Permanently delete ${count} selected clipboard image${count === 1 ? '' : 's'}?`,
        detail: 'This cannot be undone. Active, previous, or resumed prompts may still reference these images and may stop working. No provider-history safety check is available.',
        checkboxLabel: 'I understand that deleting these images may break prompts that reference them.',
        checkboxChecked: false,
      });
      return result.response === 1 && result.checkboxChecked === true;
    },
  });

  applyContentSecurityPolicy();
}

/**
 * Ensures the external tools the backend depends on are available, provisioning
 * them into the app's data directory on first run when the machine lacks them.
 * Node.js is required (sets CW_NODE_BIN); Git and the GitHub CLI are best-effort.
 * The provisioned bin directories are stashed so startBackend can prepend them
 * to the backend's PATH. Surfaces clearly-labelled progress on the splash.
 */
async function ensureBackendDependencies(splash) {
  const { provisionDependencies } = require('./dependency-provision.cjs');
  const early = require('./early-tool-settings.cjs').readEarlyToolSettings(app.getPath('userData'));
  splash.update('provisioning');
  // Finder/Dock launches on macOS miss the user's PATH; recover it before
  // provisioning so system tools and installed CLIs are found, not re-downloaded.
  process.env.PATH = await require('./shell-path.cjs').hydratePath({
    log: (message) => safeWrite(process.stderr, `[desktop] ${message}\n`),
  });
  const result = await provisionDependencies({
    platform: process.platform,
    arch: process.arch,
    env: early.env,
    runtimeDir: path.join(app.getPath('userData'), 'runtime'),
    signal: startupAbort.signal,
    log: (message) => safeWrite(process.stderr, `[desktop] provision: ${message}\n`),
    onProgress: ({ label, message }) => { if (message) splash.progress(label ? `${label}: ${message}` : message); },
  }).catch((error) => {
    throw new Error(
      `Could not set up the Node.js runtime for the local backend (${error.message}). ` +
      'The first launch downloads a small runtime — check your internet connection and reopen the app.',
    );
  });
  process.env.CW_NODE_BIN_OVERRIDE = early.nodeOverride;
  process.env.CW_NODE_BIN = result.nodeBin;
  provisionedBinDirs = result.binDirs;
  return result;
}

async function bootstrap() {
  startupCancelled = false;
  startupAbort = new AbortController();
  const splash = require('./startup-splash.cjs').createStartupSplash({
    BrowserWindow, ipcMain, icon: appIcon(), theme: readPersistedTheme(), version: app.getVersion(),
    canClose: () => startupCancelled && canQuitDesktop(),
    onClose: () => app.quit(),
  });
  startupSplash = splash;
  await splash.ready;
  if (startupCancelled) return;
  if (!desktopInitialized) {
    initializeDesktop();
    desktopInitialized = true;
  }

  let loadUrl;
  if (IS_DEV) {
    splash.update('development');
    loadUrl = DEV_URL;
  } else {
    splash.update('starting');
    if (!fs.existsSync(BACKEND_ENTRY)) {
      throw new Error(
        `Backend build not found at ${BACKEND_ENTRY}. Run "npm run build" first.`,
      );
    }
    await ensureBackendDependencies(splash);
    if (startupCancelled) return;
    await reapPreviousRun(splash);
    if (startupCancelled) return;
    const port = await stablePort.resolve();
    if (startupCancelled) return;
    startBackend(port);
    void snapshotOwnedProcesses();
    splash.update('connecting');
    await waitForBackend(port);
    // Proven ready: from here a backend exit is a crash worth recovering from.
    supervisedPort = port;
    startOwnedProcessMonitor();
    loadUrl = `http://${HOST}:${port}/`;
  }
  if (startupCancelled) return;
  splash.update('interface');
  setAppOrigin(loadUrl);
  createWindow(loadUrl, splash);

  // Verified Windows installs still need the same owned-backend shutdown gate.
  updateManager.init({
    getWindow: () => mainWindow,
    beforeInstall: () => runAfterBackendStop('update', () => true),
    onInstallFailure: releaseFailedUpdateGate,
  });
}

function reportStartupFailure(error) {
  if (startupCancelled) return;
  safeWrite(process.stderr, `[desktop] Startup failed: ${error}\n`);
  const logPath = path.join(app.getPath('userData'), 'desktop-startup.log');
  let detail = String(error?.message ?? error).slice(0, 1400);
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(logPath, `${new Date().toISOString()}\n${String(error?.stack ?? error).slice(-4096)}\n${backendOwner?.stderrTail || ''}\n`, 'utf8');
    detail += `\nDiagnostics: ${logPath}`;
  } catch (logError) {
    safeWrite(process.stderr, `[desktop] Could not write startup diagnostics: ${logError}\n`);
    detail += '\nStartup diagnostics could not be saved.';
  }
  if (!startupSplash?.fail(new Error(detail))) {
    dialog.showErrorBox('AI Project Studio could not start', detail);
    app.quit();
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null) ||
      (lastWindowUrl && !isBackendShutdownConfirmed() ? createWindow(lastWindowUrl) : null);
    if (win) {
      if (win.isMinimized()) {
        win.restore();
      }
      win.focus();
    }
  });

  app.whenReady().then(bootstrap).catch(reportStartupFailure);

  app.on('activate', () => {
    if (startupSplash && !startupSplash.isDestroyed()) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (lastWindowUrl && !isBackendShutdownConfirmed()) {
        createWindow(lastWindowUrl);
      } else {
        void bootstrap().catch(reportStartupFailure);
      }
    }
  });

  app.on('window-all-closed', () => {
    // Quit on all platforms — including macOS — so closing the window fully
    // shuts the app down instead of leaving it resident in the dock with a
    // stopped backend. `before-quit` performs the cooperative backend stop.
    app.quit();
  });

  // Debounced appearance/theme writes still pending at exit are written now.
  app.on('will-quit', () => {
    appearanceStore?.flushSync();
    themeFile?.flushSync();
  });

  app.on('before-quit', (event) => {
    if (!userQuitConfirmed && !shutdownAction && mainWindow && !mainWindow.isDestroyed() &&
        (backend || isBackendShutdownConfirmed())) {
      event.preventDefault();
      void confirmUserQuit();
      return;
    }
    startupCancelled = true;
    startupAbort.abort();
    // A pending restart must never race a quit into spawning a replacement.
    supervisedPort = null;
    if (backendRestartTimer) {
      clearTimeout(backendRestartTimer);
      backendRestartTimer = null;
    }
    if (exitOnlyOwner === backendOwner && !backend && backendOwner?.outcome != null) return;
    if (exitOnlyPrompt) {
      event.preventDefault();
      return;
    }
    if (startupSplash && !startupSplash.isDestroyed()) startupSplash.update('closing');
    if (isBackendShutdownConfirmed() && shutdownAction?.confirmed && shutdownAction.generation === backendGeneration) {
      shutdownAction = null;
      return;
    }
    if (isBackendShutdownConfirmed() && !shutdownAction) {
      return;
    }
    event.preventDefault();
    if (shutdownAction) {
      return;
    }
    if (!backend && backendOwner?.outcome) {
      void confirmQuitAfterBackendExit();
      return;
    }
    void runAfterBackendStop('quit', () => app.quit());
  });
}
