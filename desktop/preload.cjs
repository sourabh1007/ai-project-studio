'use strict';

const { contextBridge, ipcRenderer, webFrame } = require('electron');

function isExternalUrl(value) {
  if (typeof value !== 'string' || value.length === 0) {
    return false;
  }
  try {
    const protocol = new URL(value).protocol;
    return (
      protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

const APPEARANCE_ARGUMENT = '--cw-appearance=';
const APPEARANCE_KEYS = new Set(['cw-theme', 'cw-ui-prefs']);
const RELOAD_SNAPSHOT_KEY = 'cw-desktop-appearance';

function parseSnapshot(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.values !== 'object' || parsed.values === null) return null;
    const values = {};
    for (const [key, value] of Object.entries(parsed.values)) {
      if (APPEARANCE_KEYS.has(key) && typeof value === 'string') values[key] = value;
    }
    return { values, error: typeof parsed.error === 'string' ? parsed.error : null };
  } catch {
    return null;
  }
}

function reloadStorage() {
  try {
    return globalThis.window?.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * First-paint appearance without blocking IPC. The main process passes the
 * saved snapshot as a window launch argument; a reload prefers the copy this
 * tab kept in sessionStorage (launch arguments do not change on reload). The
 * first read then refreshes from the main process asynchronously and replays
 * any value that changed meanwhile through `onAppearanceChanged`.
 */
function launchAppearance() {
  const kept = reloadStorage()?.getItem(RELOAD_SNAPSHOT_KEY);
  const fromReload = kept ? parseSnapshot(kept) : null;
  if (fromReload) return fromReload;
  const argv = typeof process === 'undefined' || !Array.isArray(process.argv) ? [] : process.argv;
  const argument = argv.find((value) => typeof value === 'string' && value.startsWith(APPEARANCE_ARGUMENT));
  let decoded = null;
  try {
    decoded = argument ? decodeURIComponent(argument.slice(APPEARANCE_ARGUMENT.length)) : null;
  } catch {
    decoded = null;
  }
  return (decoded && parseSnapshot(decoded)) || { values: {}, error: null };
}

const appearance = launchAppearance();
const appearanceListeners = new Set();
let appearanceRefreshed = false;

function rememberAppearance() {
  try {
    reloadStorage()?.setItem(RELOAD_SNAPSHOT_KEY, JSON.stringify(appearance));
  } catch {
    /* Reload caching is best effort; the launch argument still applies. */
  }
}

function applyAppearance(key, value) {
  if (!APPEARANCE_KEYS.has(key) || typeof value !== 'string' || appearance.values[key] === value) return;
  appearance.values[key] = value;
  rememberAppearance();
  for (const listener of appearanceListeners) listener(key, value);
}

// Started by the first appearance read or subscription, not at preload load.
function refreshAppearance() {
  if (appearanceRefreshed) return;
  appearanceRefreshed = true;
  ipcRenderer.on('appearance:changed', (_event, key, value) => applyAppearance(key, value));
  Promise.resolve(ipcRenderer.invoke('appearance:get')).then((latest) => {
    const snapshot = latest && parseSnapshot(JSON.stringify(latest));
    if (!snapshot) return;
    appearance.error = snapshot.error;
    for (const [key, value] of Object.entries(snapshot.values)) applyAppearance(key, value);
  }, () => undefined);
}

/**
 * Minimal, safe bridge exposed to the renderer. Lets the web UI tell the main
 * process which theme is active so the native window chrome (title bar and
 * menu bar) can match instead of staying light in dark mode.
 */
contextBridge.exposeInMainWorld('desktop', {
  ready() {
    ipcRenderer.send('app:ready');
  },
  onLifecycleState(callback) {
    const listener = (_event, state) => {
      if (state === 'closing' || state === 'running') callback(state);
    };
    ipcRenderer.on('app:lifecycle', listener);
    return () => ipcRenderer.removeListener('app:lifecycle', listener);
  },
  getAppearance() {
    refreshAppearance();
    return { values: { ...appearance.values }, error: appearance.error };
  },
  /** Resolves with the main process's durable-write acknowledgement. */
  saveAppearance(key, value) {
    if (APPEARANCE_KEYS.has(key) && typeof value === 'string') {
      appearance.values[key] = value;
      rememberAppearance();
    }
    return ipcRenderer.invoke('appearance:save', key, value);
  },
  onAppearanceChanged(callback) {
    if (typeof callback !== 'function') return () => {};
    refreshAppearance();
    appearanceListeners.add(callback);
    return () => { appearanceListeners.delete(callback); };
  },
  setTheme(mode) {
    if (mode === 'light' || mode === 'dark') {
      ipcRenderer.send('theme:set', mode);
    }
  },
  /** Applies the persisted UI zoom preference as native page zoom. */
  setZoomFactor(factor) {
    if (typeof factor === 'number' && Number.isFinite(factor) && factor >= 0.5 && factor <= 2) {
      webFrame.setZoomFactor(factor);
    }
  },
  /** View-menu Zoom In/Out/Actual Size; the renderer owns the preference. */
  onZoomCommand(callback) {
    if (typeof callback !== 'function') {
      return () => {};
    }
    const listener = (_event, command) => {
      if (command === 'in' || command === 'out' || command === 'reset') callback(command);
    };
    ipcRenderer.on('ui:zoom', listener);
    return () => ipcRenderer.removeListener('ui:zoom', listener);
  },
  revealFile(filePath) {
    if (typeof filePath === 'string' && filePath.length > 0) {
      ipcRenderer.send('file:reveal', filePath);
    }
  },
  openExternal(url) {
    if (isExternalUrl(url)) {
      ipcRenderer.send('link:open', url);
    }
  },
  copyText(text) {
    return ipcRenderer.invoke('clipboard:write', text);
  },
  clearClipboard() {
    return ipcRenderer.invoke('clipboard:clear');
  },
  /** Clears only Electron's HTTP cache; never cookies, auth or session storage. */
  clearHttpCache() {
    return ipcRenderer.invoke('resources:clearHttpCache');
  },
  // No handler exists in ordinary launches; only the isolated regression shell.
  runClipboardSmoke() {
    return ipcRenderer.invoke('clipboard:smoke');
  },
  readText() {
    return ipcRenderer.invoke('clipboard:read');
  },
  /**
   * @param {{ sessionId: string }} request
   * @returns {Promise<import('../ui/src/lib/clipboard.js').ClipboardAttachmentResult>}
   */
  readImage(request) {
    return ipcRenderer.invoke('clipboard:readImage', request);
  },
  attachments: {
    list() {
      return ipcRenderer.invoke('attachments:list');
    },
    remove(request) {
      return ipcRenderer.invoke('attachments:remove', request);
    },
  },
  /**
   * Native OS notifications and taskbar/dock signals for the notification
   * centre. The main process validates every payload and owns the OS calls.
   */
  notifications: {
    /** @param {{ id: string, title: string, body: string, critical: boolean, onlyWhenBackground: boolean }} request */
    show(request) {
      return ipcRenderer.invoke('notifications:show', request);
    },
    setBadgeCount(count) {
      ipcRenderer.send('notifications:badge', count);
    },
    /** @param {{ critical: boolean }} request */
    requestAttention(request) {
      ipcRenderer.send('notifications:attention', { critical: request?.critical === true });
    },
    /** @param {number | null} value a fraction in [0, 1], or null to clear */
    setProgress(value) {
      ipcRenderer.send('notifications:progress', value);
    },
    /** Fires with `{ id }` when the user clicks a native notification. */
    onActivate(cb) {
      if (typeof cb !== 'function') {
        return () => {};
      }
      const handler = (_e, payload) => cb(payload);
      ipcRenderer.on('notifications:activate', handler);
      return () => ipcRenderer.removeListener('notifications:activate', handler);
    },
  },
  relaunch() {
    return ipcRenderer.invoke('app:relaunch');
  },
  /**
   * Ends every process the app started (after a native confirmation in the
   * main process) and starts fresh. Resolves false when cancelled.
   */
  forceRestart() {
    return ipcRenderer.invoke('app:forceRestart');
  },
  forceQuit() {
    return ipcRenderer.invoke('app:forceQuit');
  },
  /**
   * Opens a native folder picker for choosing a local checkout/clone
   * directory. Resolves to the selected absolute path, or null if dismissed.
   * @param {{ title?: string, defaultPath?: string }} [options]
   * @returns {Promise<string | null>}
   */
  chooseDirectory(options) {
    return ipcRenderer.invoke('dialog:selectDirectory', options);
  },
  /**
   * Subscribes to the notice that the backend stopped and could not be
   * restarted, so the UI can say so and offer a restart instead of leaving
   * every request to fail silently. Returns an unsubscribe function.
   */
  onBackendUnavailable(cb) {
    if (typeof cb !== 'function') {
      return () => {};
    }
    const onUnavailable = (_e, payload) => cb(payload);
    ipcRenderer.on('backend:unavailable', onUnavailable);
    return () => ipcRenderer.removeListener('backend:unavailable', onUnavailable);
  },
  getVersion() {
    return ipcRenderer.invoke('app:getVersion');
  },
  openDocs() {
    ipcRenderer.send('app:openDocs');
  },
  /**
   * Backend crash evidence recorded by the main process. Readable while the
   * backend is down, which is the only time it matters.
   */
  backendDiagnostics() {
    return ipcRenderer.invoke('diagnostics:backend');
  },
  updates: {
    getState() {
      return ipcRenderer.invoke('update:getState');
    },
    check() {
      return ipcRenderer.invoke('update:check');
    },
    download() {
      return ipcRenderer.invoke('update:download');
    },
    install() {
      return ipcRenderer.invoke('update:install');
    },
    /**
     * Subscribes to update state changes and the pre-install "flush your work"
     * signal. Returns an unsubscribe function. `cb` receives (type, payload)
     * where type is 'event' (state snapshot) or 'before-quit'.
     */
    onEvent(cb) {
      if (typeof cb !== 'function') {
        return () => {};
      }
      const onState = (_e, payload) => cb('event', payload);
      const onBeforeQuit = (_e, payload) => cb('before-quit', payload);
      ipcRenderer.on('update:event', onState);
      ipcRenderer.on('update:before-quit', onBeforeQuit);
      return () => {
        ipcRenderer.removeListener('update:event', onState);
        ipcRenderer.removeListener('update:before-quit', onBeforeQuit);
      };
    },
  },
  /**
   * Detachable windows. Lets a workspace tab (a session's live terminal, or an
   * agent board) be torn out of the IDE into its own OS window, and popped back
   * in. The main window subscribes to `onReturn` so a closed/returned pop-out
   * re-appears as a tab.
   */
  windows: {
    /** @param {{ tab: unknown, label?: string }} request */
    popOut(request) {
      return ipcRenderer.invoke('window:popOut', request);
    },
    /** Closes the current pop-out window (returning its tab to the IDE). */
    popIn() {
      return ipcRenderer.invoke('window:popIn');
    },
    /**
     * Main-window subscription: fires with `{ tab, label }` when a pop-out is
     * returned, so the workspace can re-open its tab. Returns an unsubscribe
     * function.
     */
    onReturn(cb) {
      if (typeof cb !== 'function') {
        return () => {};
      }
      const handler = (_e, payload) => cb(payload);
      ipcRenderer.on('tab:return', handler);
      return () => ipcRenderer.removeListener('tab:return', handler);
    },
  },
});
