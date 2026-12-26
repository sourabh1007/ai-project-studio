'use strict';

const fs = require('node:fs');
const path = require('node:path');

const KEYS = new Set(['cw-theme', 'cw-ui-prefs']);

function valid(key, value) {
  if (!KEYS.has(key) || typeof value !== 'string' || value.length > 8192) return false;
  if (key === 'cw-theme') return ['system', 'light', 'dark'].includes(value);
  try {
    const prefs = JSON.parse(value);
    return prefs !== null && typeof prefs === 'object' && !Array.isArray(prefs);
  } catch { return false; }
}

/**
 * Persists a JSON value without blocking the main process: writes are
 * debounced (a burst of changes becomes one write), serialized, and atomic
 * (unique temp file + rename) so a crash never leaves a torn file. Every
 * caller's promise resolves with the result of the write that included its
 * value. `flushSync` writes a still-pending value synchronously at shutdown.
 */
function createDebouncedJsonFile(file, { io = fs, delayMs = 150, mode } = {}) {
  let pending = null;
  let timer = null;
  let chain = Promise.resolve();
  let sequence = 0;
  const options = mode === undefined ? { encoding: 'utf8' } : { encoding: 'utf8', mode };
  const temporaryName = () => `${file}.${process.pid}.${++sequence}.tmp`;

  function take() {
    const batch = pending;
    pending = null;
    if (timer) clearTimeout(timer);
    timer = null;
    return batch;
  }

  function settle(batch, result) {
    for (const resolve of batch.waiters) resolve(result);
  }

  async function writeAsync(value) {
    const temporary = temporaryName();
    await io.promises.mkdir(path.dirname(file), { recursive: true });
    await io.promises.writeFile(temporary, JSON.stringify(value), options);
    await io.promises.rename(temporary, file);
  }

  /** Starts writing any pending value now; resolves once queued writes finish. */
  function flush() {
    const batch = take();
    if (batch) {
      chain = chain.then(() => writeAsync(batch.value)).then(
        () => settle(batch, { saved: true, error: null }),
        (error) => settle(batch, { saved: false, error: error.message }),
      );
    }
    return chain;
  }

  return {
    write(value) {
      return new Promise((resolve) => {
        if (!pending) pending = { value, waiters: [] };
        pending.value = value;
        pending.waiters.push(resolve);
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, delayMs);
      });
    },
    flush,
    flushSync() {
      const batch = take();
      if (!batch) return;
      const temporary = temporaryName();
      try {
        io.mkdirSync(path.dirname(file), { recursive: true });
        io.writeFileSync(temporary, JSON.stringify(batch.value), options);
        io.renameSync(temporary, file);
        settle(batch, { saved: true, error: null });
      } catch (error) {
        settle(batch, { saved: false, error: error.message });
      }
    },
  };
}

function createAppearanceStore(file, io = fs, { delayMs } = {}) {
  let values = {};
  let readError = null;
  // Read once at startup; every later read is served from memory.
  try {
    const raw = JSON.parse(io.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        Object.entries(raw).some(([key, value]) => !valid(key, value))) {
      throw new Error('Invalid saved appearance settings.');
    }
    values = raw;
  } catch (error) {
    if (error.code !== 'ENOENT') readError = error.message;
  }
  let committed = values;
  const writer = createDebouncedJsonFile(file, { io, delayMs, mode: 0o600 });
  return {
    read: () => ({ values: { ...values }, error: readError }),
    /** Updates memory at once (new windows start from it); resolves after the durable write. */
    async save(key, value) {
      if (!valid(key, value)) return { saved: false, error: 'Invalid appearance setting.' };
      if (readError) return { saved: false, error: `Cannot safely update appearance settings: ${readError}` };
      const next = { ...values, [key]: value };
      values = next;
      const result = await writer.write(next);
      if (result.saved) committed = next;
      else if (values === next) values = committed;
      return result;
    },
    flush: () => writer.flush(),
    flushSync: () => writer.flushSync(),
  };
}

function registerAppearanceIpc({ ipcMain, store, isTrustedSender, changed }) {
  ipcMain.handle('appearance:get', (event) => (isTrustedSender(event)
    ? store.read() : { values: {}, error: 'Untrusted appearance request.' }));
  ipcMain.handle('appearance:save', async (event, key, value) => {
    if (!isTrustedSender(event)) return { saved: false, error: 'Untrusted appearance request.' };
    const result = await store.save(key, value);
    if (result.saved) changed(key, value, event.sender);
    return result;
  });
}

/**
 * The renderer's first-paint appearance, passed as a window launch argument so
 * the preload can answer `getAppearance()` synchronously without IPC.
 */
const APPEARANCE_ARGUMENT = '--cw-appearance=';
function appearanceArgument(snapshot) {
  return `${APPEARANCE_ARGUMENT}${encodeURIComponent(JSON.stringify(snapshot))}`;
}

module.exports = {
  APPEARANCE_ARGUMENT, appearanceArgument, createAppearanceStore, createDebouncedJsonFile, registerAppearanceIpc,
};
