'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'preload.cjs'),
  'utf8',
);

function loadPreload({ globals = {}, invoke } = {}) {
  const calls = [];
  const zoomFactors = [];
  const ipcRenderer = new EventEmitter();
  ipcRenderer.send = (...args) => calls.push({ kind: 'send', args });
  ipcRenderer.sendSync = (...args) => { calls.push({ kind: 'sendSync', args }); return undefined; };
  ipcRenderer.invoke = async (...args) => {
    calls.push({ kind: 'invoke', args });
    return invoke ? invoke(...args) : { channel: args[0], payload: args[1] };
  };
  let exposed;
  vm.runInNewContext(source, {
    ...globals,
    URL,
    require(name) {
      assert.equal(name, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld(name, api) {
            assert.equal(name, 'desktop');
            exposed = api;
          },
        },
        ipcRenderer,
        webFrame: { setZoomFactor: (factor) => zoomFactors.push(factor) },
      };
    },
  });
  assert.ok(exposed);
  return { bridge: exposed, calls, ipcRenderer, zoomFactors };
}

test('HTTP cache capability exposes only its fixed IPC invocation, not caller options', async () => {
  const { bridge, calls } = loadPreload();
  assert.deepEqual(await bridge.clearHttpCache({ path: 'ignored', cookies: true }), {
    channel: 'resources:clearHttpCache', payload: undefined,
  });
  assert.deepEqual(calls, [{ kind: 'invoke', args: ['resources:clearHttpCache'] }]);
});

test('UI zoom applies only bounded factors and forwards only known menu commands', () => {
  const { bridge, ipcRenderer, zoomFactors } = loadPreload();
  for (const factor of [1.25, 0.4, 2.5, Number.NaN, '1.1', 0.9]) bridge.setZoomFactor(factor);
  assert.deepEqual(zoomFactors, [1.25, 0.9]);
  assert.equal(typeof bridge.onZoomCommand(null), 'function');
  const commands = [];
  const stop = bridge.onZoomCommand((command) => commands.push(command));
  for (const command of ['in', 'out', 'reset', 'explode']) ipcRenderer.emit('ui:zoom', {}, command);
  assert.deepEqual(commands, ['in', 'out', 'reset']);
  stop();
  assert.equal(ipcRenderer.listenerCount('ui:zoom'), 0);
});

test('lifecycle IPC announces readiness and subscribes only to supported states', () => {
  const { bridge, calls, ipcRenderer } = loadPreload();
  bridge.ready();
  assert.deepEqual(calls, [{ kind: 'send', args: ['app:ready'] }]);
  const states = [];
  const stop = bridge.onLifecycleState((state) => states.push(state));
  ipcRenderer.emit('app:lifecycle', {}, 'closing');
  ipcRenderer.emit('app:lifecycle', {}, 'unknown');
  ipcRenderer.emit('app:lifecycle', {}, 'running');
  assert.deepEqual(states, ['closing', 'running']);
  stop();
  assert.equal(ipcRenderer.listenerCount('app:lifecycle'), 0);
});

test('real preload composes retained-image, diagnostics, clipboard, restart, and update journeys', async () => {
  const { bridge, calls, ipcRenderer } = loadPreload();

  assert.deepEqual(
    await bridge.attachments.list(),
    { channel: 'attachments:list', payload: undefined },
  );
  assert.deepEqual(
    await bridge.attachments.remove({ ids: ['opaque-image-id'] }),
    { channel: 'attachments:remove', payload: { ids: ['opaque-image-id'] } },
  );
  assert.deepEqual(
    await bridge.backendDiagnostics(),
    { channel: 'diagnostics:backend', payload: undefined },
  );
  assert.deepEqual(
    await bridge.relaunch(),
    { channel: 'app:relaunch', payload: undefined },
  );
  assert.deepEqual(
    await bridge.readImage({ sessionId: 'session-1' }),
    { channel: 'clipboard:readImage', payload: { sessionId: 'session-1' } },
  );
  assert.deepEqual(
    await bridge.copyText('diagnostics report'),
    { channel: 'clipboard:write', payload: 'diagnostics report' },
  );

  assert.deepEqual(
    await bridge.updates.getState(),
    { channel: 'update:getState', payload: undefined },
  );
  assert.deepEqual(
    await bridge.updates.check(),
    { channel: 'update:check', payload: undefined },
  );
  assert.deepEqual(
    await bridge.updates.download(),
    { channel: 'update:download', payload: undefined },
  );
  assert.deepEqual(
    await bridge.updates.install(),
    { channel: 'update:install', payload: undefined },
  );

  const unavailable = [];
  const stopListening = bridge.onBackendUnavailable((payload) => unavailable.push(payload));
  const updateEvents = [];
  const stopUpdates = bridge.updates.onEvent((type, payload) => {
    updateEvents.push({ type, payload });
  });
  ipcRenderer.emit('backend:unavailable', {}, { reason: 'restart budget exhausted' });
  ipcRenderer.emit('update:event', {}, { status: 'downloaded' });
  ipcRenderer.emit('update:before-quit', {}, { pending: true });
  assert.deepEqual(unavailable, [{ reason: 'restart budget exhausted' }]);
  assert.deepEqual(updateEvents, [
    { type: 'event', payload: { status: 'downloaded' } },
    { type: 'before-quit', payload: { pending: true } },
  ]);
  stopListening();
  stopUpdates();
  ipcRenderer.emit('backend:unavailable', {}, { reason: 'ignored' });
  ipcRenderer.emit('update:event', {}, { status: 'ignored' });
  assert.deepEqual(unavailable, [{ reason: 'restart budget exhausted' }]);
  assert.equal(updateEvents.length, 2);

  assert.deepEqual(
    calls.map(({ kind, args }) => [kind, ...args]),
    [
      ['invoke', 'attachments:list'],
      ['invoke', 'attachments:remove', { ids: ['opaque-image-id'] }],
      ['invoke', 'diagnostics:backend'],
      ['invoke', 'app:relaunch'],
      ['invoke', 'clipboard:readImage', { sessionId: 'session-1' }],
      ['invoke', 'clipboard:write', 'diagnostics report'],
      ['invoke', 'update:getState'],
      ['invoke', 'update:check'],
      ['invoke', 'update:download'],
      ['invoke', 'update:install'],
    ],
  );
});

test('notification bridge forwards only fixed channels and normalizes attention requests', async () => {
  const { bridge, calls, ipcRenderer } = loadPreload();
  const request = { id: 'n-1', title: 'Review finished', body: '', critical: false, onlyWhenBackground: true };
  assert.deepEqual(await bridge.notifications.show(request), { channel: 'notifications:show', payload: request });
  bridge.notifications.setBadgeCount(3);
  bridge.notifications.requestAttention({ critical: 'yes' });
  bridge.notifications.requestAttention(undefined);
  bridge.notifications.setProgress(0.5);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.slice(1))), [
    { kind: 'send', args: ['notifications:badge', 3] },
    { kind: 'send', args: ['notifications:attention', { critical: false }] },
    { kind: 'send', args: ['notifications:attention', { critical: false }] },
    { kind: 'send', args: ['notifications:progress', 0.5] },
  ]);
  assert.equal(typeof bridge.notifications.onActivate(null), 'function');
  const activated = [];
  const stop = bridge.notifications.onActivate((payload) => activated.push(payload));
  ipcRenderer.emit('notifications:activate', {}, { id: 'n-1' });
  stop();
  ipcRenderer.emit('notifications:activate', {}, { id: 'n-2' });
  assert.deepEqual(activated, [{ id: 'n-1' }]);
  assert.equal(ipcRenderer.listenerCount('notifications:activate'), 0);
});
const plain = (value) => JSON.parse(JSON.stringify(value));

function sessionStorage() {
  const items = new Map();
  return { items, getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
}

test('appearance answers first paint from the launch argument without blocking IPC, then refreshes once', async () => {
  const launch = { values: { 'cw-theme': 'light', 'cw-ui-prefs': '{"zoom":1.1}', stray: 'x' }, error: null };
  const storage = sessionStorage();
  const { bridge, calls, ipcRenderer } = loadPreload({
    globals: {
      process: { argv: ['electron', `--cw-appearance=${encodeURIComponent(JSON.stringify(launch))}`] },
      window: { sessionStorage: storage },
    },
    invoke: (channel) => channel === 'appearance:get'
      ? { values: { 'cw-theme': 'dark', 'cw-ui-prefs': '{"zoom":1.1}' }, error: null }
      : { saved: true, error: null },
  });
  const changes = [];
  const stop = bridge.onAppearanceChanged((key, value) => changes.push([key, value]));
  assert.deepEqual(plain(bridge.getAppearance()), { values: { 'cw-theme': 'light', 'cw-ui-prefs': '{"zoom":1.1}' }, error: null });
  bridge.getAppearance();
  assert.equal(calls.filter((call) => call.kind === 'sendSync').length, 0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [{ kind: 'invoke', args: ['appearance:get'] }]);
  assert.deepEqual(changes, [['cw-theme', 'dark']]);
  assert.deepEqual(await bridge.saveAppearance('cw-theme', 'light'), { saved: true, error: null });
  assert.equal(bridge.getAppearance().values['cw-theme'], 'light');
  ipcRenderer.emit('appearance:changed', {}, 'cw-ui-prefs', '{"zoom":1.2}');
  ipcRenderer.emit('appearance:changed', {}, 'unknown', 'value');
  assert.deepEqual(changes.at(-1), ['cw-ui-prefs', '{"zoom":1.2}']);
  stop();
  assert.equal(typeof bridge.onAppearanceChanged(null), 'function');
  // A reload keeps this tab's latest values instead of the stale launch argument.
  const reloaded = loadPreload({
    globals: {
      process: { argv: [`--cw-appearance=${encodeURIComponent(JSON.stringify(launch))}`] },
      window: { sessionStorage: storage },
    },
    invoke: async () => { throw new Error('closing'); },
  });
  assert.deepEqual(plain(reloaded.bridge.getAppearance().values), { 'cw-theme': 'light', 'cw-ui-prefs': '{"zoom":1.2}' });
  await new Promise((resolve) => setImmediate(resolve));
});

test('appearance falls back to empty values for missing or malformed launch data', () => {
  for (const globals of [
    {},
    { process: { argv: ['--cw-appearance=%E0%A4%A'] } },
    { process: { argv: ['--cw-appearance=not-json'] } },
    { process: { argv: [`--cw-appearance=${encodeURIComponent(JSON.stringify({ values: null }))}`] } },
    { process: {}, window: { get sessionStorage() { throw new Error('denied'); } } },
    { window: { sessionStorage: { getItem: () => '{broken', setItem() { throw new Error('quota'); } } } },
  ]) {
    const { bridge } = loadPreload({ globals, invoke: () => null });
    assert.deepEqual(plain(bridge.getAppearance()), { values: {}, error: null });
    void bridge.saveAppearance('cw-theme', 'dark');
    void bridge.saveAppearance('other', 'dark');
    assert.deepEqual(plain(bridge.getAppearance().values), { 'cw-theme': 'dark' });
  }
});
