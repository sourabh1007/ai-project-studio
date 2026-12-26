'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const control = require('../backend-control.cjs');

const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
// Shutdown now always waits for exit proof, even when a transport hint fails,
// so an unconfirmed attempt settles only after the child-exit budget elapses.
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

function childProcess() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.pid = 4242;
  child.signalCode = null;
  child.killed = false;
  child.connected = true;
  child.shutdownRequests = [];
  child.send = (message, callback) => {
    child.shutdownRequests.push(message);
    callback(null);
    return true;
  };
  child.kill = () => assert.fail('root kill is not ownership confirmation');
  child.nonce = 'replacement-fixture-nonce';
  child.acknowledge = (nonce = child.nonce) => child.emit('message', { type: 'shutdown-complete', nonce });
  child.finish = (code = 0, signal = null, acknowledge = true) => {
    if (acknowledge) child.acknowledge();
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
  };
  return child;
}

function fixture({ stopError = false, httpAvailable = true, waitMs = 15, pageError = false, makeUpdater, loadPromise, closeResponse = 0,
  quitResponse = 1, brandedIcon = false, env = {}, platform = 'win32', terminateResult, onTerminate } = {}) {
  const app = new EventEmitter();
  const notifications = [];
  const messages = [];
  const exitWaitBudgets = [];
  const ipc = {};
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, handler) => { ipc[name] = handler; };
  let relaunches = 0;
  let exits = 0;
  let quits = 0;
  let installs = 0;
  let requests = 0;
  let spawned;
  let appQuitting = false;
  const windows = [];
  const timers = [];
  let timerNow = 0;
  const pages = [];
  const closePrompts = [];
  const quitPrompts = [];
  const icon = { isEmpty: () => !brandedIcon };
  const startupRequests = [];
  const startupLogs = [];
  const owned = { calls: [], deps: null, menus: [] };
  const shell = { openExternal: async (url) => {
    if (pageError) throw new Error('private page error');
    pages.push(url);
  } };
  class FakeWindow extends EventEmitter {
    static getAllWindows() { return windows.filter((win) => !win.destroyed); }
    constructor(options) {
      super();
      this.messages = [];
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {},
        send: (channel, payload) => this.messages.push({ channel, payload }),
      });
      this.focuses = 0;
      this.options = options;
      this.shows = 0;
      windows.push(this);
    }
    isDestroyed() { return !!this.destroyed; }
    isMinimized() { return false; }
    focus() { this.focuses++; }
    loadURL() { return loadPromise || Promise.resolve(); }
    show() { this.shows++; }
    close() {
      const event = { prevented: false, preventDefault() { this.prevented = true; } };
      this.emit('close', event);
      if (!event.prevented) this.destroy();
      return event;
    }
    destroy() {
      this.destroyed = true;
      this.emit('closed');
      if (!FakeWindow.getAllWindows().length) app.emit('window-all-closed');
    }
  }
  Object.assign(app, {
    isPackaged: true,
    getPath: () => 'fixture-profile',
    getVersion: () => '0.0.0',
    requestSingleInstanceLock: () => true,
    whenReady: () => new Promise(() => {}),
    relaunch: () => { relaunches++; },
    exit: () => { exits++; },
    quit: () => {
      const event = { prevented: false, preventDefault() { this.prevented = true; } };
      if (appQuitting) return event;
      app.emit('before-quit', event);
      if (!event.prevented) {
        appQuitting = true;
        for (const win of FakeWindow.getAllWindows()) win.close();
        if (!FakeWindow.getAllWindows().length) quits++;
        else appQuitting = false;
      }
      return event;
    },
  });
  const processFake = Object.assign(new EventEmitter(), {
    env, platform, resourcesPath: 'fixture-resources',
    execPath: path.join('fixture-app', 'AI Project Studio.exe'),
    stdout: Object.assign(new EventEmitter(), { write() {} }),
    stderr: Object.assign(new EventEmitter(), { write() {} }),
  });
  const au = makeUpdater ? makeUpdater(app) : new EventEmitter();
  if (!makeUpdater) {
    au.quitAndInstall = () => {
      installs++;
      setImmediate(() => app.quit());
    };
  }
  const updaterContext = {
    module: { exports: {} }, process: processFake,
    setTimeout: () => ({ unref() {} }), setInterval: () => ({ unref() {} }), clearInterval() {},
    require: (name) => name === 'electron' ? { app, shell }
      : name === 'electron-updater' ? { autoUpdater: au } : require(name),
  };
  vm.runInNewContext(source('update-manager.cjs'), updaterContext);
  const updater = updaterContext.module.exports;
  const electron = {
    app, dialog: {
      showErrorBox: (title, message) => notifications.push({ title, message }),
      showMessageBox: async (options) => {
        if (options.title === 'Close AI Project Studio') {
          quitPrompts.push(options);
          return { response: await (typeof quitResponse === 'function' ? quitResponse() : quitResponse) };
        }
        closePrompts.push(options);
        return { response: await (typeof closeResponse === 'function' ? closeResponse(options) : closeResponse) };
      },
    },
    BrowserWindow: FakeWindow, shell,
    Menu: { setApplicationMenu: (menu) => owned.menus.push(menu), buildFromTemplate: (template) => template },
    nativeImage: { createFromPath: () => icon },
    ipcMain,
  };
  const context = {
    process: processFake, URL, AbortController, __dirname: path.join(__dirname, '..'),
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, cleared: false, due: timerNow + delay, fired: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => { if (timer) timer.cleared = true; },
    require: (name) => {
      if (name === 'electron') return electron;
      if (name === './regression-isolation.cjs') return { configure: () => null };
      if (name === './update-manager.cjs') return updater;
      if (name === './ipc-input.cjs') return {};
      if (name === './backend-identity.cjs') return require('../backend-identity.cjs');
      if (name === './force-restart.cjs') return { createDesktopOwnedProcessControl: (deps) => {
        owned.deps = deps;
        return {
          async terminate(request) {
            owned.calls.push({ type: 'terminate', ...request, backendPid: request.backendPid ?? deps.getBackendPid() });
            await onTerminate?.(request);
            return terminateResult ?? { killed: 1, targeted: 1, survivors: [] };
          },
          async reapLeftovers(request) { owned.calls.push({ type: 'reap', ...request }); return null; },
          async snapshot(request) { owned.calls.push({ type: 'snapshot', ...request }); },
          async forgetLaunch(launchId) { owned.calls.push({ type: 'forget', launchId }); },
        };
      } };
      if (name === 'node:fs') return {
        readFileSync: () => { throw Error('fixture has no theme'); },
        mkdirSync() {},
        writeFileSync: (file, text) => startupLogs.push({ file, text }),
      };
      if (name === 'node:http') return {
        get(url, respond) {
          const req = Object.assign(new EventEmitter(), {
            url, respond, destroyed: false,
            setTimeout(_ms, callback) { this.timeout = callback; },
            destroy() { this.destroyed = true; },
          });
          startupRequests.push(req);
          return req;
        },
      };
      if (name === 'node:child_process') return { spawn: (_bin, _args, options) => {
        assert.deepEqual(Array.from(options.stdio), ['ignore', 'pipe', 'pipe', 'ipc']);
        // Packaged builds (app.isPackaged === true in this harness) must hide
        // the backend's console window so a customer never sees a stray prompt.
        assert.equal(options.windowsHide, true);
        spawned = childProcess();
        spawned.nonce = options.env.CW_DESKTOP_SHUTDOWN_NONCE;
        spawned.launchId = options.env.CW_DESKTOP_LAUNCH_ID;
        assert.equal(typeof spawned.nonce, 'string');
        assert.equal(typeof spawned.launchId, 'string');
        // The published identity must never carry the shutdown secret.
        assert.notEqual(spawned.launchId, spawned.nonce);
        return spawned;
      } };
      if (name === './backend-control.cjs') return {
        requestBackendShutdown: async () => { requests++; if (stopError) throw Error('private-path-secret'); return httpAvailable; },
        requestBackendShutdownIpc: (child, nonce) =>
          control.requestBackendShutdownIpc(child, nonce, { timeoutMs: waitMs }),
        waitForChildExit: (child, budget) => {
          exitWaitBudgets.push(budget);
          return control.waitForChildExit(child, waitMs);
        },
      };
      // Relative specifiers in main.cjs are relative to desktop/, not to this
      // test file, so resolve them there before falling back to the real load.
      return require(
        name.startsWith('./') ? path.join(__dirname, '..', name) : name,
      );
    },
  };
  // Evaluate the real entrypoint and its lifecycle registration, without
  // starting Electron, invoking bootstrap, accessing a database, or spawning.
  vm.createContext(context);
  vm.runInContext(source('main.cjs') + `
    globalThis.owner = {
      startBackend, stopBackend, runAfterBackendStop, releaseFailedUpdateGate, createWindow, openPopoutWindow, waitForBackend,
      reportStartupFailure, isBackendShutdownConfirmed, forceTerminate, installApplicationMenu, superviseBackendExit,
      get forcing() { return forcing; },
      get backend() { return backend; },
      setSplash(splash) { startupSplash = splash; },
      supervise(port) { supervisedPort = port; },
      get restarts() { return backendRestarts; },
      replace(child) { ownBackend(child, child.nonce, child.launchId); },
    };
  `, context);
  // Exercise the real production IPC bodies in the same lexical environment.
  const main = source('main.cjs');
  vm.runInContext(`isTrustedSender = (event) => event.trusted;\n` +
    main.slice(main.indexOf("  ipcMain.handle('app:relaunch'"), main.indexOf("  // Opens the documentation")), context);
  updater.init({
    getWindow: () => ({ isDestroyed: () => false, webContents: {
      isDestroyed: () => false, send: (channel, payload) => messages.push({ channel, payload }),
    } }),
    stopBackend: context.owner.stopBackend,
    runAfterBackendStop: context.owner.runAfterBackendStop,
  });
  return {
    app, owner: context.owner, updater, au, ipc, ipcMain, notifications, messages, exitWaitBudgets, windows, pages, shell, timers,
    closePrompts, quitPrompts, icon, startupRequests, startupLogs, owned,
    advanceTimers(ms) {
      const end = timerNow + ms;
      for (;;) {
        const timer = timers.filter((entry) => !entry.cleared && !entry.fired && entry.due <= end)
          .sort((a, b) => a.due - b.due)[0];
        if (!timer) break;
        timerNow = timer.due;
        timer.fired = true;
        timer.callback();
      }
      timerNow = end;
    },
    spawn() { context.owner.startBackend(1234); return spawned; },
    /**
     * Answers a pending readiness probe the way the real backend's /identity
     * route does, so startup exercises the full parse-and-verify path.
     */
    respondIdentity(index, overrides = {}, statusCode = 200) {
      const body = overrides === null ? null : {
        launchId: spawned.launchId,
        pid: spawned.pid,
        version: '0.11.3',
        protocolVersion: 1,
        ...overrides,
      };
      const res = Object.assign(new EventEmitter(), {
        statusCode, resume() {}, setEncoding() {},
      });
      startupRequests[index].respond(res);
      if (body !== null) res.emit('data', JSON.stringify(body));
      res.emit('end');
      return res;
    },
    counts: () => ({ relaunches, exits, quits, installs, requests }),
  };
}

test('a failed spawn reports a missing Node runtime immediately and can quit without cleanup acknowledgement', async () => {
  const f = fixture();
  const child = f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, /Node\.js runtime for the backend could not be located.*CW_NODE_BIN/);
  delete child.pid;
  child.emit('error', Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }));
  await rejected;
  assert.equal(f.startupRequests[0].destroyed, true);
  assert.equal(f.owner.backend, null);
  assert.equal(f.owner.isBackendShutdownConfirmed(), true);
  assert.equal(f.app.quit().prevented, false);
  assert.equal(f.counts().quits, 1);
  assert.equal(f.closePrompts.length, 0);
});

test('early backend exit reports captured stderr instead of waiting for the readiness timeout', async () => {
  const f = fixture();
  const child = f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, /exit code 1[\s\S]*Cannot find module/);
  child.stderr.emit('data', Buffer.from('Error: Cannot find module required-package'));
  child.finish(1, null, false);
  await rejected;
  assert.equal(f.startupRequests[0].destroyed, true);
  assert.equal(child.listenerCount('exit'), 1);
  assert.equal(child.listenerCount('error'), 1);
  assert.equal(f.timers[0].cleared, true);
});

test('an already exited backend is detected before making any readiness request', async () => {
  const f = fixture();
  f.spawn().finish(1, null, false);
  await assert.rejects(f.owner.waitForBackend(1234), /exit code 1/);
  assert.equal(f.startupRequests.length, 0);
});

test('readiness uses the configured API path, rejects HTTP errors, and clears all timers on success', async () => {
  const f = fixture({ env: { CW__api__basePath: 'custom/api/' } });
  const child = f.spawn();
  const ready = f.owner.waitForBackend(1234);
  assert.equal(f.startupRequests[0].url, 'http://127.0.0.1:1234/custom/api/identity');
  f.respondIdentity(0, {}, 404);
  f.timers[1].callback();
  f.respondIdentity(1);
  await ready;
  assert.equal(f.timers[0].cleared, true);
  assert.equal(child.listenerCount('exit'), 1);
  assert.equal(child.listenerCount('error'), 1);
});

test('a cold backend can become ready after the old 30-second deadline without being replaced', async () => {
  const f = fixture();
  const child = f.spawn();
  let settled = false;
  const ready = f.owner.waitForBackend(1234);
  const outcome = ready.then(() => { settled = true; }, (error) => { settled = true; throw error; });
  f.startupRequests[0].emit('error', new Error('ECONNREFUSED'));
  f.advanceTimers(35000);
  await tick();
  assert.equal(settled, false);
  assert.equal(f.owner.backend, child);
  f.respondIdentity(f.startupRequests.length - 1);
  await outcome;
  assert.equal(f.owner.backend, child);
  assert.equal(f.timers[0].cleared, true);
});

test('the extended cold-start wait is still bounded and honors an explicit startup budget', async () => {
  for (const [env, budget] of [[{}, 120000], [{ CW_STARTUP_TIMEOUT_MS: '45000' }, 45000]]) {
    const f = fixture({ env });
    const child = f.spawn();
    const ready = f.owner.waitForBackend(1234);
    const rejected = assert.rejects(ready, /Backend did not start in time/);
    f.advanceTimers(budget);
    await rejected;
    assert.equal(f.startupRequests[0].destroyed, true);
    assert.equal(f.owner.backend, child);
    assert.equal(child.listenerCount('exit'), 1);
  }
});

test('a stranger holding the port never satisfies readiness and is named in the timeout', async () => {
  const f = fixture();
  f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, /did not start in time. Another program is already using this port/);
  // Unparseable output from a proxy is untrusted and keeps the probe retrying.
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, resume() {}, setEncoding() {},
  });
  f.startupRequests[0].respond(res);
  res.emit('data', '<html>proxy error</html>');
  res.emit('end');
  f.timers.at(-1).callback();
  // A squatting server answers 200 with a body that is not our launch.
  assert.equal(f.startupRequests.length, 2);
  f.respondIdentity(1, { launchId: 'someone-else' });
  f.timers[0].callback();
  await rejected;
});

test('a half-upgraded backend fails fast instead of retrying until the readiness timeout', async () => {
  const f = fixture();
  f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, /protocol 1 but the backend \(version 0\.10\.3\) speaks 2[\s\S]*reinstall/i);
  f.respondIdentity(0, { protocolVersion: 2, version: '0.10.3' });
  await rejected;
  // Fatal: no retry was scheduled and the probe was torn down.
  assert.equal(f.startupRequests.length, 1);
  assert.equal(f.startupRequests[0].destroyed, true);
  assert.equal(f.timers[0].cleared, true);
});

test('a foreign process answering for our launch id is refused', async () => {
  const f = fixture();
  const child = f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, new RegExp(`different backend process \\(pid ${child.pid + 1}\\)`));
  f.respondIdentity(0, { pid: child.pid + 1 });
  f.timers[0].callback();
  await rejected;
});

test('readiness cancellation stops requests and retries without releasing a running child', async () => {
  const f = fixture({ stopError: true });
  const child = f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, /Startup cancelled/);
  f.startupRequests[0].emit('error', new Error('ECONNREFUSED'));
  f.app.quit();
  await rejected;
  assert.equal(f.owner.backend, child);
  assert.equal(f.startupRequests[0].destroyed, true);
  assert.ok(f.timers.every((timer) => timer.cleared));
  await tick();
});

test('readiness has a bounded overall timeout even if a request never responds', async () => {
  const f = fixture();
  f.spawn();
  const ready = f.owner.waitForBackend(1234);
  const rejected = assert.rejects(ready, /Backend did not start in time/);
  f.timers[0].callback();
  await rejected;
  assert.equal(f.startupRequests[0].destroyed, true);
});

test('startup diagnostics persist bounded error output and link the file from the splash', () => {
  const f = fixture();
  const child = f.spawn();
  child.stderr.emit('data', Buffer.from('x'.repeat(20000) + '\nActual startup error'));
  let shown;
  f.owner.setSplash({ fail(error) { shown = error.message; return true; } });
  f.owner.reportStartupFailure(new Error('Backend failed'));
  assert.equal(f.startupLogs.length, 1);
  assert.match(f.startupLogs[0].file, /desktop-startup\.log$/);
  assert.match(f.startupLogs[0].text, /Actual startup error/);
  assert.ok(f.startupLogs[0].text.length < 21000);
  assert.match(shown, /Diagnostics:.*desktop-startup\.log/);
});

test('a dead unacknowledged backend can close the desktop with explicit consent but cannot authorize replacement', async () => {
  const f = fixture({ closeResponse: 1 });
  f.spawn().finish(1, null, false);
  const win = f.owner.createWindow('http://fixture');
  assert.equal(f.app.quit().prevented, true);
  await tick();
  assert.equal(f.closePrompts.length, 1);
  assert.match(f.closePrompts[0].detail, /cleanup could not be confirmed/);
  assert.equal(f.counts().quits, 1);
  assert.equal(win.isDestroyed(), true);
  assert.equal(f.owner.isBackendShutdownConfirmed(), false);
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  assert.throws(() => f.spawn(), /still owned/);
  assert.equal(f.counts().relaunches, 0);
});

test('declining dead-backend close keeps the window open and stops misleading closing animation', async () => {
  const f = fixture();
  const failures = [];
  let animated;
  f.owner.setSplash({
    update() { animated = true; }, isDestroyed: () => false,
    fail(error) { animated = false; failures.push(error.message); },
  });
  f.spawn().finish(1, null, false);
  f.app.quit();
  f.app.quit();
  await tick();
  assert.equal(f.closePrompts.length, 1);
  assert.equal(f.counts().quits, 0);
  assert.match(failures.at(-1), /backend has already stopped/);
  assert.equal(f.notifications.length, 0);
  assert.equal(animated, false);
});

test('close consent for a dead backend never authorizes a different generation', async () => {
  let respond;
  const f = fixture({ closeResponse: new Promise((resolve) => { respond = resolve; }) });
  f.spawn().finish(1, null, false);
  f.app.quit();
  const replacement = childProcess();
  f.owner.replace(replacement);
  respond(1);
  await tick();
  assert.equal(f.counts().quits, 0);
  assert.equal(f.owner.backend, replacement);
});

test('a backend crash during cooperative quit offers the same exit-only recovery', async () => {
  const f = fixture({ waitMs: 100, closeResponse: 1 });
  const child = f.spawn();
  f.app.quit();
  await tick();
  child.finish(1, null, false);
  await tick();
  assert.equal(f.closePrompts.length, 1);
  assert.equal(f.counts().quits, 1);
  assert.equal(f.owner.isBackendShutdownConfirmed(), false);
});

test('startup handoff waits for hydrated React, successful loading and a painted main window', async () => {
  let resolveLoad;
  const f = fixture({ loadPromise: new Promise((resolve) => { resolveLoad = resolve; }) });
  let handoffs = 0;
  const splash = { complete(win) { handoffs++; win.show(); }, fail() { assert.fail('unexpected startup failure'); } };
  const win = f.owner.createWindow('http://fixture', splash);
  assert.equal(win.options.show, false);
  win.emit('ready-to-show');
  assert.equal(handoffs, 0);
  resolveLoad();
  await tick();
  assert.equal(handoffs, 0);
  const sender = win.webContents;
  f.ipcMain.emit('app:ready', { sender: {}, senderFrame: sender.mainFrame, trusted: true });
  f.ipcMain.emit('app:ready', { sender, senderFrame: {}, trusted: true });
  f.ipcMain.emit('app:ready', { sender, senderFrame: sender.mainFrame, trusted: false });
  assert.equal(handoffs, 0);
  f.ipcMain.emit('app:ready', { sender, senderFrame: sender.mainFrame, trusted: true });
  assert.equal(handoffs, 1);
  assert.equal(win.shows, 1);
  assert.equal(f.timers[0].cleared, true);
  win.destroy();
  assert.equal(f.ipcMain.listenerCount('app:ready'), 0);
});

test('closing covers every window before cleanup and cancellation restores the existing interface', async () => {
  const f = fixture();
  const child = f.spawn();
  const win = f.owner.createWindow('http://fixture');
  win.close();
  await tick();
  assert.deepEqual(win.messages.at(-1), { channel: 'app:lifecycle', payload: 'closing' });
  assert.equal(win.isDestroyed(), false);
  await settle();
  assert.equal(f.owner.backend, child);
  assert.deepEqual(win.messages.at(-1), { channel: 'app:lifecycle', payload: 'running' });
  assert.equal(win.isDestroyed(), false);
  child.finish();
});

test('branded exit confirmation explains active work and cancellation leaves the backend untouched', async () => {
  const f = fixture({ quitResponse: 0, brandedIcon: true });
  const child = f.spawn();
  const win = f.owner.createWindow('http://fixture');
  win.close();
  assert.equal(f.quitPrompts.length, 1);
  assert.equal(f.quitPrompts[0].icon, f.icon);
  assert.match(f.quitPrompts[0].detail, /reviews.*tasks.*terminals.*warmed metasessions/);
  assert.deepEqual(Array.from(f.quitPrompts[0].buttons), ['Keep open', 'Close app']);
  assert.equal(f.quitPrompts[0].defaultId, 0);
  assert.equal(f.quitPrompts[0].cancelId, 0);
  await tick();
  assert.equal(child.shutdownRequests.length, 0);
  assert.equal(f.counts().requests, 0);
  assert.equal(win.isDestroyed(), false);
  assert.equal(win.messages.length, 0);
});

test('repeated close requests share one confirmation and shutdown only begins after explicit consent', async () => {
  let answer;
  const response = new Promise((resolve) => { answer = resolve; });
  const f = fixture({ quitResponse: response });
  const child = f.spawn();
  const win = f.owner.createWindow('http://fixture');
  win.close(); win.close(); f.app.quit();
  assert.equal(f.quitPrompts.length, 1);
  assert.equal(child.shutdownRequests.length, 0);
  answer(1);
  await tick();
  assert.equal(child.shutdownRequests.length, 1);
  child.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
  assert.equal(win.isDestroyed(), true);
  assert.equal(f.quitPrompts.length, 1);
});

test('exit confirmation still protects a workspace with no running backend', async () => {
  const f = fixture({ quitResponse: 0 });
  const win = f.owner.createWindow('http://fixture');
  win.close();
  await tick();
  assert.equal(win.isDestroyed(), false);
  assert.match(f.quitPrompts[0].detail, /workspace.*stay saved/);
  assert.doesNotMatch(f.quitPrompts[0].detail, /stops active/);
});

test('a failed exit dialog does not stop work and a later deliberate close can retry', async () => {
  let failed = true;
  const f = fixture({ quitResponse: () => failed ? Promise.reject(new Error('dialog failed')) : 1 });
  const child = f.spawn();
  const win = f.owner.createWindow('http://fixture');
  win.close();
  await tick();
  assert.equal(child.shutdownRequests.length, 0);
  assert.equal(win.isDestroyed(), false);
  failed = false;
  win.close();
  await tick();
  child.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
});

test('a destroyed renderer cannot block shutdown notifications or cooperative cleanup', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  const win = f.owner.createWindow('http://fixture');
  win.webContents.send = () => { throw new Error('renderer already destroyed'); };
  win.close();
  await tick();
  child.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
});

test('an interface load failure cannot reveal a blank window and timeout stays visible', async () => {
  const f = fixture({ loadPromise: Promise.reject(new Error('network unavailable')) });
  const failures = [];
  const splash = { complete() { assert.fail('failed page must stay hidden'); }, fail(error) { failures.push(error.message); } };
  const win = f.owner.createWindow('http://fixture', splash);
  win.emit('ready-to-show');
  await tick();
  assert.equal(win.shows, 0);
  f.timers[0].callback();
  assert.match(failures[0], /taking too long/);
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.match(failures[1], /crashed/);
});

test('a splash is not another app window that can bypass backend shutdown', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  const splashWindow = f.owner.createWindow('file://startup');
  const splash = { window: splashWindow, update() {}, isDestroyed: () => false };
  f.owner.setSplash(splash);
  const win = f.owner.createWindow('http://fixture');
  assert.equal(win.close().prevented, true);
  await tick();
  assert.equal(f.counts().quits, 0);
  child.finish();
  await tick();
  assert.equal(f.owner.backend, null);
});

test('production relaunch waits for delayed exit, reports confirmation, and rejects untrusted IPC', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  assert.equal(await f.ipc['app:relaunch']({ trusted: false }), false);
  const result = f.ipc['app:relaunch']({ trusted: true });
  await tick();
  assert.equal(f.counts().relaunches, 0);
  assert.deepEqual(f.exitWaitBudgets, [10000]);
  child.finish();
  assert.equal(await result, true);
  assert.equal(f.counts().relaunches, 1);
  assert.equal(f.counts().exits, 1);
  assert.equal(f.owner.backend, null);
});

test('production stop timeout keeps child owned and permits a deliberate retry, even if killed flag is set', async () => {
  const f = fixture();
  const child = f.spawn();
  child.killed = true;
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  assert.equal(f.owner.backend, child);
  assert.deepEqual(f.counts(), { relaunches: 0, exits: 0, quits: 0, installs: 0, requests: 1 });
  assert.match(f.closePrompts[0].message, /try again/);
  assert.throws(() => f.spawn(), /still owned/);
  const retry = f.ipc['app:relaunch']({ trusted: true });
  await tick();
  child.finish();
  assert.equal(await retry, true);
  assert.equal(f.counts().requests, 2);
});

test('production stop rejection is handled without leaking details or exiting and remains retryable', async () => {
  const f = fixture({ stopError: true });
  const child = f.spawn();
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  assert.equal(f.owner.backend, child);
  assert.equal(f.counts().requests, 2);
  assert.equal(f.counts().relaunches, 0);
  assert.equal(JSON.stringify(f.closePrompts).includes('private-path-secret'), false);
});

test('every before-quit request is prevented while pending; confirmed exit quits exactly once', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  assert.equal(f.app.quit().prevented, true);
  assert.equal(f.app.quit().prevented, true);
  assert.equal(f.app.quit().prevented, true);
  await tick();
  assert.equal(f.counts().requests, 1);
  assert.equal(f.counts().quits, 0);
  child.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
});

test('before-quit timeout does not quit and a later quit retries the owned backend', async () => {
  const f = fixture();
  const child = f.spawn();
  assert.equal(f.app.quit().prevented, true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.counts().quits, 0);
  assert.equal(f.owner.backend, child);
  assert.equal(f.app.quit().prevented, true);
  await tick();
  child.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
  assert.equal(f.counts().requests, 2);
});

test('previous exit events and stop decisions cannot clear or authorize a replacement generation', async () => {
  const f = fixture({ waitMs: 100 });
  const first = f.spawn();
  const result = f.ipc['app:relaunch']({ trusted: true });
  await tick();
  const second = childProcess();
  f.owner.replace(second);
  first.finish();
  assert.equal(await result, false);
  assert.equal(f.owner.backend, second);
  assert.equal(f.counts().relaunches, 0);
  assert.equal(f.app.quit().prevented, true);
  await tick();
  second.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
});

test('confirmed stop does not grant lasting quit permission to a newly started backend', async () => {
  const f = fixture({ waitMs: 100 });
  const first = f.spawn();
  const stopped = f.owner.stopBackend();
  await tick();
  first.finish();
  assert.equal(await stopped, true);
  const second = f.spawn();
  assert.equal(f.app.quit().prevented, true);
  assert.equal(f.counts().quits, 0);
  await tick();
  second.finish();
  await tick();
  assert.equal(f.counts().quits, 1);
});

test('guided update IPC reports page-open failure, retains the download, and retries without installing or quitting', async () => {
  const f = fixture({ pageError: true });
  const child = f.spawn();
  f.au.emit('update-downloaded', { version: '1.0.0' });
  assert.equal(f.au.autoInstallOnAppQuit, false);
  assert.equal(await f.ipc['update:install']({ trusted: true }), false);
  assert.equal(f.counts().installs, 0);
  assert.equal(f.counts().quits, 0);
  assert.equal(f.owner.backend, child);
  assert.equal(f.messages.some((m) => m.channel === 'update:before-quit'), false);
  assert.match(f.updater.getState().error, /Retry opening/);
  assert.equal(f.updater.getState().status, 'downloaded');
  assert.equal(f.updater.getState().canAutoInstall, false);
  f.shell.openExternal = async (url) => f.pages.push(url);
  assert.equal(await f.ipc['update:install']({ trusted: true }), true);
  assert.equal(f.pages.length, 1);
  assert.equal(f.counts().installs, 0);
  assert.equal(f.counts().quits, 0);
  assert.equal(f.owner.backend, child);
  assert.equal(f.messages.filter((m) => m.channel === 'update:before-quit').length, 0);
  assert.equal(f.updater.hasPendingInstall(), false);
});

test('quit with a downloaded update still awaits cooperative shutdown and never invokes an installer', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  f.au.emit('update-downloaded', {});
  assert.equal(f.app.quit().prevented, true);
  assert.equal(f.app.quit().prevented, true);
  assert.equal(f.counts().installs, 0);
  await tick();
  child.finish();
  await tick();
  assert.equal(f.counts().installs, 0);
  assert.equal(f.counts().quits, 1);
});

test('quit with a downloaded update and rejected stop leaves the backend owned', async () => {
  const f = fixture({ stopError: true });
  const child = f.spawn();
  f.au.emit('update-downloaded', {});
  assert.equal(f.app.quit().prevented, true);
  await settle();
  assert.equal(f.counts().installs, 0);
  assert.equal(f.counts().quits, 0);
  assert.equal(f.owner.backend, child);
  assert.equal(f.updater.getState().status, 'downloaded');
  // An unresponsive backend never exits, so it can never report an outcome.
  // The user is offered a force close rather than a dead-end error box, and
  // declining it still leaves the backend owned with no install performed.
  assert.equal(f.closePrompts.length, 1);
  assert.match(f.closePrompts[0].detail, /not responding/);
  // main.cjs runs in a separate vm realm, so compare by value not prototype.
  assert.deepEqual(Array.from(f.closePrompts[0].buttons), ['Keep open', 'Force close']);
  assert.equal(f.notifications.length, 0);
});

test('a hung backend can still be force closed instead of trapping the user', async () => {
  // Previously only a *crashed* backend could be escaped: the exit-based
  // consent path required an outcome, which a hung process never produces, so
  // the app refused to quit forever.
  const f = fixture({ stopError: true, closeResponse: 1 });
  const child = f.spawn();
  // A real SIGKILL is reaped by the OS; the fake child must do the same or the
  // test would be asserting against a process that ignores kill.
  child.kill = () => child.finish(null, 'SIGKILL', false);
  assert.equal(f.app.quit().prevented, true);
  await settle();
  assert.equal(f.closePrompts.length, 1);
  assert.equal(f.counts().quits, 1);
  // Forcing a close must never claim cleanup or start a replacement.
  assert.equal(f.counts().installs, 0);
  assert.equal(f.counts().relaunches, 0);
  assert.equal(f.owner.backend, null);
  // The root alone would orphan its terminals and CLI workers on Windows.
  assert.deepEqual(f.owned.calls, [{ type: 'terminate', kind: 'force-quit', reason: 'backend not responding', backendPid: 4242 }]);
});

test('a crashed backend is restarted automatically once it has proven ready', async () => {
  const f = fixture();
  const child = f.spawn();
  f.owner.supervise(1234);
  child.finish(1, null, false);
  // Restarting is deferred, so a backend that dies on launch cannot spin.
  assert.equal(f.owner.backend, null);
  const scheduled = f.timers.at(-1);
  assert.equal(scheduled.delay, 500);
  scheduled.callback();
  const replacement = f.owner.backend;
  assert.notEqual(replacement, null);
  assert.notEqual(replacement, child);
  // The replacement reuses the proven port so the loaded window keeps working.
  assert.equal(f.owner.isBackendShutdownConfirmed(), false);
});

test('repeated crashes back off and then report the backend as unavailable', async () => {
  const f = fixture();
  f.spawn();
  f.owner.supervise(1234);
  const delays = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    f.owner.backend.finish(1, null, false);
    const scheduled = f.timers.at(-1);
    delays.push(scheduled.delay);
    scheduled.callback();
  }
  assert.deepEqual(delays, [500, 1000, 2000, 5000, 10000]);
  const before = f.timers.length;
  f.owner.backend.finish(1, null, false);
  // The run is bounded: no further restart is scheduled.
  assert.equal(f.timers.length, before);
  // Ownership of a reaped process is released so the user can recover, but
  // nothing claims the backend shut down cleanly.
  assert.equal(f.owner.backend, null);
  assert.equal(f.owner.isBackendShutdownConfirmed(), true);
});

test('an intentional stop is never undone by a restart', async () => {
  const f = fixture();
  const child = f.spawn();
  f.owner.supervise(1234);
  const stopped = f.owner.stopBackend();
  child.finish();
  assert.equal(await stopped, true);
  assert.equal(f.owner.backend, null);
  assert.equal(f.owner.restarts, 0);
});

test('an unsupervised backend that never became ready is not blindly respawned', async () => {
  const f = fixture();
  const child = f.spawn();
  child.finish(1, null, false);
  assert.equal(f.owner.backend, null);
  assert.equal(f.owner.restarts, 0);
});

test('guided install has no updater setImmediate quit window', async () => {
  const f = fixture();
  f.au.emit('update-downloaded', {});
  assert.equal(await f.updater.installNow(), true);
  assert.equal(f.counts().quits, 0);
  assert.equal(f.counts().installs, 0);
  await tick();
  assert.equal(f.counts().quits, 0);
});

test('guided install never invokes even a synchronous failing updater installer', async () => {
  const f = fixture();
  f.au.emit('update-downloaded', {});
  f.au.quitAndInstall = () => assert.fail('unsafe updater API must not be called');
  assert.equal(await f.updater.installNow(), true);
  assert.equal(f.updater.hasPendingInstall(), false);
  assert.equal(f.counts().quits, 0);
  assert.equal(JSON.stringify(f.messages).includes('private installer path'), false);
  assert.equal(await f.updater.installNow(), true);
  assert.equal(f.counts().quits, 0);
});

test('opening a release page behind pending relaunch cannot run an installer', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  f.au.emit('update-downloaded', {});
  const relaunch = f.ipc['app:relaunch']({ trusted: true });
  assert.equal(await f.updater.installNow(), true);
  await tick();
  child.finish();
  assert.equal(await relaunch, true);
  assert.equal(f.counts().installs, 0);
});

test('real preload relaunch and install return the production main acknowledgements', async () => {
  const f = fixture({ stopError: true, pageError: true });
  f.spawn();
  f.au.emit('update-downloaded', {});
  let bridge;
  vm.runInNewContext(source('preload.cjs'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_, value) => { bridge = value; } },
      ipcRenderer: {
        invoke: (name) => f.ipc[name]({ trusted: true }),
        send() { assert.fail('shutdown requests require acknowledgement'); },
      },
    }),
  });
  assert.equal(await bridge.relaunch(), false);
  assert.equal(await bridge.updates.install(), false);
});

for (const [code, signal, acknowledge] of [[1, null, true], [null, 'SIGKILL', true], [0, null, false]]) {
  test(`exit ${code}/${signal} ack=${acknowledge} cannot authorize relaunch or a later quit/retry`, async () => {
    const f = fixture({ waitMs: 100 });
    const child = f.spawn();
    const pending = f.ipc['app:relaunch']({ trusted: true });
    await tick();
    child.finish(code, signal, acknowledge);
    assert.equal(await pending, false);
    assert.equal(f.owner.backend, null);
    assert.equal(await f.owner.stopBackend(), false);
    assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
    assert.throws(() => f.spawn(), /still owned/);
    assert.equal(f.app.quit().prevented, true);
    await tick();
    assert.equal(f.counts().relaunches, 0);
    assert.equal(f.counts().exits, 0);
    assert.equal(f.counts().quits, 0);
    assert.match(f.closePrompts[0].message, /without confirmed cooperative cleanup/);
  });
}

test('wrong-generation acknowledgement and an acknowledgement without exit never prove shutdown', async () => {
  const f = fixture();
  const child = f.spawn();
  child.acknowledge('other-generation');
  child.finish(0, null, false);
  assert.equal(await f.owner.stopBackend(), false);
  const g = fixture();
  const live = g.spawn();
  live.acknowledge();
  assert.equal(await g.owner.stopBackend(), false);
  assert.equal(g.owner.backend, live);
});

test('closed HTTP transport can retry through owned IPC only on a deliberate request', async () => {
  const f = fixture({ httpAvailable: false });
  const child = f.spawn();
  child.send = (message, callback) => {
    child.shutdownRequests.push(message);
    callback(null);
    if (child.shutdownRequests.length === 2) queueMicrotask(() => child.finish());
    return false;
  };
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  assert.equal(f.owner.backend, child);
  assert.equal(child.shutdownRequests.length, 1);
  assert.deepEqual(child.shutdownRequests[0], { type: 'shutdown-request', nonce: child.nonce });
  await tick();
  assert.equal(child.shutdownRequests.length, 1);
  assert.equal(f.counts().relaunches, 0);
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), true);
  assert.equal(child.shutdownRequests.length, 2);
  assert.equal(child.shutdownRequests[1].nonce, child.nonce);
  assert.equal(f.counts().requests, 2);
  assert.equal(f.counts().relaunches, 1);
});

test('IPC callback error is surfaced without releasing ownership and can be retried', async () => {
  const f = fixture({ httpAvailable: false });
  const child = f.spawn();
  child.send = (_message, callback) => { callback(new Error('private IPC path')); return true; };
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  assert.equal(f.owner.backend, child);
  assert.equal(f.counts().relaunches, 0);
  assert.match(f.closePrompts[0].message, /not confirmed/);
  assert.equal(JSON.stringify(f.closePrompts).includes('private IPC path'), false);
  child.send = (message, callback) => {
    child.shutdownRequests.push(message);
    callback(null);
    queueMicrotask(() => child.finish());
    return false;
  };
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), true);
  assert.equal(child.shutdownRequests[0].nonce, child.nonce);
});

test('a queued IPC send without callback times out, remains owned, and does not automatically resend', async () => {
  const f = fixture({ httpAvailable: false });
  const child = f.spawn();
  let sends = 0;
  let complete;
  child.send = (_message, callback) => { sends++; complete = callback; return true; };
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  complete(null);
  await tick();
  assert.equal(sends, 1);
  assert.equal(f.owner.backend, child);
  assert.equal(f.counts().relaunches, 0);
  assert.equal(f.counts().exits, 0);
  assert.match(f.closePrompts[0].message, /not confirmed/);
});

test('last-window close remains visible through timeout and second-instance, then closes after a confirmed retry', async () => {
  const f = fixture();
  const child = f.spawn();
  const win = f.owner.createWindow('http://127.0.0.1:1234/');
  assert.equal(win.close().prevented, true);
  assert.equal(win.close().prevented, true);
  f.app.emit('second-instance');
  assert.equal(win.focuses, 1);
  assert.equal(win.isDestroyed(), false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(win.isDestroyed(), false);
  assert.equal(f.counts().quits, 0);
  f.app.emit('second-instance');
  assert.equal(win.focuses, 2);
  assert.equal(f.counts().requests, 1);
  assert.equal(win.close().prevented, true);
  await tick();
  child.finish();
  await tick();
  assert.equal(win.isDestroyed(), true);
  assert.equal(f.counts().quits, 1);
});

test('on macOS, closing the last window cooperatively stops the backend and quits the app (parity with Windows)', async () => {
  // Regression guard: macOS used to keep the process resident in the dock after
  // the window closed, leaving a stopped backend behind and feeling like the
  // app "never closed". It must now quit through the same cooperative path as
  // Windows/Linux.
  const f = fixture({ platform: 'darwin' });
  const child = f.spawn();
  const win = f.owner.createWindow('http://127.0.0.1:1234/');
  assert.equal(win.close().prevented, true);
  await tick();
  // A cooperative shutdown request went out rather than the window just hiding.
  assert.equal(f.counts().requests, 1);
  child.finish();
  await tick();
  assert.equal(win.isDestroyed(), true);
  assert.equal(f.counts().quits, 1);
});

test('second-instance recovers an unexpectedly destroyed window without spawning another backend', async () => {
  const f = fixture();
  const child = f.spawn();
  const win = f.owner.createWindow('http://127.0.0.1:1234/');
  win.destroy();
  await new Promise((resolve) => setTimeout(resolve, 30));
  f.app.emit('second-instance');
  assert.equal(f.windows.length, 2);
  assert.equal(f.windows[1].isDestroyed(), false);
  assert.equal(f.windows[1].focuses, 1);
  assert.equal(f.owner.backend, child);
  assert.equal(f.counts().quits, 0);
});

test('a failed verified installer releases only its confirmed update gate so deliberate relaunch can recover', async () => {
  const f = fixture();
  const child = f.spawn();
  const stopped = f.owner.runAfterBackendStop('update', () => true);
  child.finish();
  assert.equal(await stopped, true);
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  f.owner.releaseFailedUpdateGate();
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), true);
});

test('second-instance focuses the owned main window rather than an older auxiliary window', () => {
  const f = fixture();
  f.spawn();
  const auxiliary = f.owner.createWindow('file://documentation');
  const main = f.owner.createWindow('http://127.0.0.1:1234/');
  f.app.emit('second-instance');
  assert.equal(main.focuses, 1);
  assert.equal(auxiliary.focuses, 0);
});

test('closing the main window with owned popouts still waits for backend shutdown and closes the popouts', async () => {
  const f = fixture();
  const child = f.spawn();
  const main = f.owner.createWindow('http://127.0.0.1:1234/');
  assert.equal(f.owner.openPopoutWindow({ id: 'tab-1' }, 'Fixture tab'), true);
  const popout = f.windows[1];
  assert.equal(main.close().prevented, true);
  assert.equal(main.isDestroyed(), false);
  assert.equal(popout.isDestroyed(), false);
  child.finish();
  await tick();
  assert.equal(main.isDestroyed(), true);
  assert.equal(popout.isDestroyed(), true);
});

test('a rejected stop keeps the titlebar-close window visible and retryable', async () => {
  const f = fixture({ stopError: true });
  f.spawn();
  const win = f.owner.createWindow('http://127.0.0.1:1234/');
  assert.equal(win.close().prevented, true);
  await tick();
  assert.equal(win.isDestroyed(), false);
  // A second close while the first attempt is still proving exit coalesces onto
  // it rather than issuing a duplicate shutdown request.
  assert.equal(win.close().prevented, true);
  await settle();
  assert.equal(f.counts().requests, 1);
  // Once the unconfirmed attempt settles, closing is retryable and does ask again.
  assert.equal(win.close().prevented, true);
  await settle();
  assert.equal(f.counts().requests, 2);
  assert.equal(f.counts().quits, 0);
  assert.equal(win.isDestroyed(), false);
});

test('app.quit with a visible window never destroys it after abnormal backend exit', async () => {
  const f = fixture({ waitMs: 100 });
  const child = f.spawn();
  const win = f.owner.createWindow('http://127.0.0.1:1234/');
  assert.equal(f.app.quit().prevented, true);
  await tick();
  child.finish(1);
  await tick();
  assert.equal(win.isDestroyed(), false);
  assert.equal(win.close().prevented, true);
  await tick();
  assert.equal(f.counts().quits, 0);
});

function installedNsisUpdater(app) {
  const root = path.dirname(require.resolve('electron-updater'));
  const base = fs.readFileSync(path.join(root, 'BaseUpdater.js'), 'utf8');
  const nsis = fs.readFileSync(path.join(root, 'NsisUpdater.js'), 'utf8');
  // Execute installed production methods, not a simplified quit/install fake.
  // Only their IO ports and unused surrounding class construction are replaced.
  const methods = base.slice(base.indexOf('    quitAndInstall('), base.indexOf('    executeDownload(')) +
    base.slice(base.indexOf('    install('), base.indexOf('    addQuitHandler(')) +
    nsis.slice(nsis.indexOf('    doInstall('), nsis.indexOf('    async differentialDownloadWebPackage('));
  const context = {
    EventEmitter, setImmediate, path, process: { resourcesPath: 'fixture-resources' },
    require: () => ({ autoUpdater: new EventEmitter(), shell: {
      openPath: () => assert.fail('no native installer access'),
    } }),
  };
  vm.runInNewContext(`globalThis.Updater = class extends EventEmitter { ${methods} };`, context);
  const au = new context.Updater();
  au.app = app;
  au._logger = { info() {}, warn() {} };
  au.installerPath = 'fixture-installer.exe';
  au.downloadedUpdateHelper = { downloadedFileInfo: {}, file: au.installerPath };
  au.autoRunAppAfterInstall = true;
  au.spawnCalls = 0;
  au.spawnLog = async () => {
    au.spawnCalls++;
    throw Object.assign(new Error('fixture EPERM'), { code: 'EPERM' });
  };
  au.dispatchError = (error) => au.emit('error', error);
  return au;
}

test('installed NSIS methods reproduce async launch failure followed by an unconditional scheduled quit', async () => {
  let quits = 0;
  const au = installedNsisUpdater({ quit: () => { quits++; } });
  const failures = [];
  au.on('error', (error) => failures.push(error.code));
  assert.equal(au.quitAndInstall(false, true), undefined);
  assert.equal(quits, 0);
  await tick();
  assert.deepEqual(failures, ['EPERM']);
  assert.equal(quits, 1);
});

test('guided production manager cannot trigger the installed NSIS async failure/quit race', async () => {
  const f = fixture({ makeUpdater: installedNsisUpdater, waitMs: 100 });
  const child = f.spawn();
  f.au.emit('update-downloaded', {});
  const cache = f.au.downloadedUpdateHelper;
  assert.equal(await f.ipc['update:install']({ trusted: true }), true);
  await tick();
  assert.equal(f.updater.getState().canAutoInstall, false);
  assert.equal(f.pages.length, 1);
  assert.equal(f.au.spawnCalls, 0);
  assert.equal(f.au.downloadedUpdateHelper, cache);
  assert.equal(f.counts().quits, 0);
  assert.equal(f.owner.backend, child);
  assert.equal(f.app.quit().prevented, true);
  await tick();
  child.finish(1);
  await tick();
  assert.equal(f.counts().quits, 0);
  assert.equal(f.au.spawnCalls, 0);
});

const FORCE_TITLES = new Set(['Force restart', 'Force quit', 'Shutdown not confirmed']);

function recordLifecycle(f, order) {
  const relaunch = f.app.relaunch;
  const exit = f.app.exit;
  f.app.relaunch = () => { order.push('relaunch'); relaunch(); };
  f.app.exit = (code) => { order.push(`exit:${code}`); exit(code); };
}

test('force restart confirms natively, ends the owned tree, then relaunches without the cooperative gate', async () => {
  const order = [];
  const f = fixture({
    closeResponse: (options) => { order.push(`prompt:${options.title}`); return 1; },
    onTerminate: () => order.push('terminate'),
  });
  recordLifecycle(f, order);
  const child = f.spawn();
  f.owner.supervise(1234);
  assert.equal(await f.ipc['app:forceRestart']({ trusted: false }), false);
  assert.equal(f.closePrompts.length, 0);
  assert.equal(await f.ipc['app:forceRestart']({ trusted: true }), true);
  assert.deepEqual(order, ['prompt:Force restart', 'terminate', 'relaunch', 'exit:0']);
  assert.match(f.closePrompts[0].detail, /every CLI, terminal, metasession and MCP process/);
  assert.match(f.closePrompts[0].detail, /Running terminal work .* lost/);
  assert.deepEqual(Array.from(f.closePrompts[0].buttons), ['Cancel', 'Force restart']);
  assert.deepEqual(f.owned.calls, [{ type: 'terminate', kind: 'force-restart', reason: 'renderer', backendPid: 4242 }]);
  // No cooperative shutdown request was needed.
  assert.equal(f.counts().requests, 0);
  assert.ok(f.messages.length === 0 || f.messages.every((m) => m.channel !== 'update:before-quit'));
  // The killed backend is never respawned or recorded as a crash.
  child.finish(null, 'SIGKILL', false);
  f.advanceTimers(20000);
  assert.equal(f.owner.restarts, 0);
  assert.equal(f.owner.forcing, true);
  assert.throws(() => f.spawn(), /still owned|shutdown is in progress/);
});

test('force quit ends the owned tree and exits without relaunching', async () => {
  const f = fixture({ closeResponse: 1 });
  f.spawn();
  assert.equal(await f.ipc['app:forceQuit']({ trusted: false }), false);
  assert.equal(await f.ipc['app:forceQuit']({ trusted: true }), true);
  assert.equal(f.closePrompts[0].title, 'Force quit');
  assert.equal(f.owned.calls[0].kind, 'force-quit');
  assert.deepEqual([f.counts().relaunches, f.counts().exits], [0, 1]);
});

test('cancelling or failing the force confirmation changes nothing', async () => {
  const f = fixture({ closeResponse: 0 });
  const child = f.spawn();
  assert.equal(await f.ipc['app:forceRestart']({ trusted: true }), false);
  const g = fixture({ closeResponse: () => { throw new Error('no dialog'); } });
  g.spawn();
  assert.equal(await g.ipc['app:forceRestart']({ trusted: true }), false);
  for (const fx of [f, g]) {
    assert.deepEqual(fx.owned.calls, []);
    assert.deepEqual([fx.counts().relaunches, fx.counts().exits], [0, 0]);
    assert.equal(fx.owner.forcing, false);
  }
  assert.equal(f.owner.backend, child);
});

test('a cooperative stop that confirms during a force restart never runs its own relaunch or installer', async () => {
  for (const action of ['relaunch', 'update']) {
    let child;
    let proceeded = false;
    const f = fixture({ waitMs: 100, closeResponse: 1, onTerminate: () => child.finish() });
    child = f.spawn();
    const cooperative = f.owner.runAfterBackendStop(action, () => { proceeded = true; });
    await tick();
    assert.equal(await f.ipc['app:forceRestart']({ trusted: true }), true);
    assert.equal(await cooperative, false);
    await settle();
    assert.equal(proceeded, false, `${action} follow-up must not run`);
    assert.deepEqual([f.counts().relaunches, f.counts().exits, f.counts().installs], [1, 1, 0]);
  }
});

test('a pending cooperative stop cannot block a force restart, and its failure prompt is suppressed', async () => {
  const f = fixture({ waitMs: 100, closeResponse: 1 });
  const child = f.spawn();
  const cooperative = f.ipc['app:relaunch']({ trusted: true });
  await tick();
  const concurrent = f.ipc['app:forceRestart']({ trusted: true });
  assert.equal(f.ipc['app:forceRestart']({ trusted: true }), concurrent);
  assert.equal(await concurrent, true);
  assert.deepEqual([f.counts().relaunches, f.counts().exits], [1, 1]);
  assert.equal(await cooperative, false);
  await settle();
  assert.deepEqual(f.closePrompts.map((p) => p.title), ['Force restart']);
  assert.equal(f.notifications.length, 0);
  assert.equal(f.owner.backend, child);
});

test('a relaunch whose shutdown is not confirmed offers Force restart instead of an OK-only dead end', async () => {
  const f = fixture({ closeResponse: (options) => (options.title === 'Shutdown not confirmed' ? 1 : 0) });
  f.spawn();
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  await settle();
  const [prompt] = f.closePrompts;
  assert.equal(f.closePrompts.length, 1);
  assert.match(prompt.message, /Cannot relaunch: backend shutdown was not confirmed[\s\S]*try again/);
  assert.match(prompt.detail, /every CLI, terminal, metasession and MCP process/);
  assert.deepEqual(Array.from(prompt.buttons), ['Cancel', 'Force restart']);
  assert.equal(prompt.cancelId, 0);
  assert.deepEqual(f.owned.calls.map((c) => [c.kind, c.reason]), [['force-restart', 'relaunch not confirmed']]);
  assert.deepEqual([f.counts().relaunches, f.counts().exits], [1, 1]);
  assert.equal(f.notifications.length, 0);
});

test('a quit during another shutdown only informs; the unconfirmed one offers force; an update only ever restarts', async () => {
  const busy = fixture({ waitMs: 100, closeResponse: (options) => (FORCE_TITLES.has(options.title) ? 1 : 0) });
  busy.spawn();
  const pending = busy.owner.runAfterBackendStop('relaunch', () => assert.fail('never confirmed'));
  assert.equal(await busy.owner.runAfterBackendStop('quit', () => assert.fail('never confirmed')), false);
  await settle(10);
  // The relaunch may still succeed: no force action may race it.
  assert.equal(busy.closePrompts[0].title, 'Shutdown in progress');
  assert.deepEqual(Array.from(busy.closePrompts[0].buttons), ['OK']);
  assert.match(busy.closePrompts[0].message, /already finishing a relaunch/);
  assert.deepEqual(busy.owned.calls, []);
  await pending;
  await settle(10);
  const offer = busy.closePrompts.find((prompt) => prompt.title === 'Shutdown not confirmed');
  assert.deepEqual(Array.from(offer.buttons), ['Cancel', 'Force restart']);
  assert.equal(busy.owned.calls[0].kind, 'force-restart');

  const update = fixture({ closeResponse: (options) => (FORCE_TITLES.has(options.title) ? 1 : 0) });
  update.spawn();
  update.au.emit('update-downloaded', {});
  assert.equal(await update.owner.runAfterBackendStop('update', () => true), false);
  await settle();
  assert.deepEqual(Array.from(update.closePrompts[0].buttons), ['Cancel', 'Force restart']);
  assert.match(update.closePrompts[0].message, /Cannot update/);
  assert.deepEqual([update.counts().installs, update.counts().relaunches, update.counts().exits], [0, 1, 1]);
});

test('a failure dialog that cannot be shown falls back to the error box', async () => {
  const f = fixture({ closeResponse: () => { throw new Error('dialog gone'); } });
  f.spawn();
  assert.equal(await f.ipc['app:relaunch']({ trusted: true }), false);
  await settle();
  assert.equal(f.notifications[0].title, 'Shutdown not confirmed');
  assert.match(f.notifications[0].message, /not confirmed/);
  assert.deepEqual(f.owned.calls, []);
});

test('Help ▸ Force Restart… runs in the main process, even with a frozen renderer', async () => {
  const f = fixture({ closeResponse: 1 });
  f.spawn();
  f.owner.installApplicationMenu();
  const help = f.owned.menus.at(-1).find((menu) => menu.role === 'help');
  const item = help.submenu.find((entry) => entry.label === 'Force Restart…');
  item.click();
  await settle(10);
  assert.equal(f.owned.calls[0].reason, 'menu');
  assert.deepEqual([f.counts().relaunches, f.counts().exits], [1, 1]);
});

test('View menu forwards zoom commands to the renderer instead of using zoom roles', () => {
  const f = fixture({});
  f.owner.installApplicationMenu();
  const view = f.owned.menus.at(-1).find((menu) => menu.label === 'View');
  assert.equal(view.submenu.some((entry) => /zoom/i.test(entry.role ?? '')), false);
  const sent = [];
  const win = { webContents: { send: (...args) => sent.push(args) } };
  for (const label of ['Zoom In', 'Zoom Out', 'Actual Size']) {
    const item = view.submenu.find((entry) => entry.label === label);
    assert.equal(item.accelerator, undefined);
    item.click(item, win);
  }
  view.submenu.find((entry) => entry.label === 'Zoom In').click(null, undefined);
  assert.deepEqual(sent, [['ui:zoom', 'in'], ['ui:zoom', 'out'], ['ui:zoom', 'reset']]);
});
test('processes that survive are named to the user and logged, and the app still restarts', async () => {
  const f = fixture({
    closeResponse: 1,
    terminateResult: { killed: 1, targeted: 3, survivors: [{ pid: 7, name: 'copilot.exe' }, { pid: 8, name: '' }] },
  });
  f.spawn();
  assert.equal(await f.ipc['app:forceRestart']({ trusted: true }), true);
  const notice = f.closePrompts.find((p) => p.title === 'Some processes could not be ended');
  assert.match(notice.message, /^2 processes/);
  assert.match(notice.detail, /copilot\.exe \(PID 7\)\nprocess \(PID 8\)/);
  assert.match(notice.detail, /restarts anyway/);
  assert.deepEqual([f.counts().relaunches, f.counts().exits], [1, 1]);
  const single = fixture({
    closeResponse: (options) => {
      if (options.title === 'Some processes could not be ended') throw new Error('gone');
      return 1;
    },
    terminateResult: { killed: 0, targeted: 1, survivors: [{ pid: 9, name: 'x' }] },
  });
  assert.equal(await single.ipc['app:forceQuit']({ trusted: true }), true);
  assert.match(single.closePrompts.at(-1).message, /^1 process started/);
  assert.deepEqual([single.counts().relaunches, single.counts().exits], [0, 1]);
});

test('a force restart that fails midway still relaunches with fresh processes', async () => {
  const f = fixture({ closeResponse: 1, onTerminate: () => { throw new Error('listing exploded'); } });
  f.spawn();
  assert.equal(await f.ipc['app:forceRestart']({ trusted: true }), true);
  assert.deepEqual([f.counts().relaunches, f.counts().exits], [1, 1]);
});

test('a force restart cancels a pending crash restart', async () => {
  const f = fixture({ closeResponse: 1 });
  const child = f.spawn();
  f.owner.supervise(1234);
  child.finish(1, null, false);
  const restart = f.timers.find((timer) => timer.delay === 500);
  assert.ok(restart);
  assert.equal(await f.ipc['app:forceRestart']({ trusted: true }), true);
  assert.equal(restart.cleared, true);
  f.advanceTimers(1000);
  assert.equal(f.owner.backend, null);
});

test('a cooperatively confirmed relaunch forgets that launch in the ledger before relaunching', async () => {
  const order = [];
  const f = fixture({ waitMs: 100 });
  recordLifecycle(f, order);
  const child = f.spawn();
  const pending = f.ipc['app:relaunch']({ trusted: true });
  await tick();
  child.finish();
  assert.equal(await pending, true);
  assert.deepEqual(f.owned.calls, [{ type: 'forget', launchId: child.launchId }]);
  assert.deepEqual(order, ['relaunch', 'exit:0']);
});