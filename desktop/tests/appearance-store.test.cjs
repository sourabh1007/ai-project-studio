'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  appearanceArgument, createAppearanceStore, createDebouncedJsonFile, registerAppearanceIpc,
} = require('../appearance-store.cjs');

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-appearance-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('appearance survives a fresh process store without depending on backend port', async (t) => {
  const file = path.join(tempRoot(t), 'appearance.json');
  const first = createAppearanceStore(file, fs, { delayMs: 1 });
  assert.deepEqual(first.read(), { values: {}, error: null });
  const prefs = JSON.stringify({ accent: '#123456', font: 'reading', density: 'comfortable',
    radius: 'round', textSize: 'large', motion: 'off', terminalFont: 'fira-code',
    terminalTextSize: 'x-large', terminalTextColor: '#abcdef' });
  assert.equal((await first.save('cw-ui-prefs', prefs)).saved, true);
  assert.equal((await first.save('cw-theme', 'system')).saved, true);
  assert.deepEqual(createAppearanceStore(file).read(), {
    values: { 'cw-ui-prefs': prefs, 'cw-theme': 'system' }, error: null,
  });
  assert.equal((await first.save('arbitrary-file', 'secret')).saved, false);
  assert.equal((await first.save('cw-theme', 'unknown')).saved, false);
  for (const value of ['null', '[]', 'invalid', 'x'.repeat(8193)]) {
    assert.equal((await first.save('cw-ui-prefs', value)).saved, false);
  }
  const brokenIo = { ...fs, promises: { ...fs.promises, rename: async () => { throw new Error('Disk denied'); } } };
  const broken = createAppearanceStore(file, brokenIo, { delayMs: 1 });
  assert.deepEqual(await broken.save('cw-theme', 'light'), { saved: false, error: 'Disk denied' });
  // A failed write rolls memory back to the last durable value.
  assert.equal(broken.read().values['cw-theme'], 'system');
  assert.equal(createAppearanceStore(file).read().values['cw-theme'], 'system');
  fs.writeFileSync(file, '{broken');
  const corrupt = createAppearanceStore(file);
  assert.ok(corrupt.read().error);
  assert.equal((await corrupt.save('cw-theme', 'dark')).saved, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('a burst of appearance changes becomes one atomic asynchronous write', async (t) => {
  const root = tempRoot(t);
  const file = path.join(root, 'appearance.json');
  const writes = [];
  const io = { ...fs, promises: { ...fs.promises, writeFile: async (...args) => { writes.push(args[0]); return fs.promises.writeFile(...args); } } };
  const store = createAppearanceStore(file, io, { delayMs: 20 });
  // Before: each of these was a synchronous IPC round trip plus a synchronous file write (10 writes).
  const saves = [];
  for (let i = 0; i < 10; i++) saves.push(store.save('cw-ui-prefs', JSON.stringify({ zoom: i })));
  assert.equal(store.read().values['cw-ui-prefs'], JSON.stringify({ zoom: 9 }));
  const results = await Promise.all(saves);
  assert.ok(results.every((result) => result.saved));
  assert.equal(writes.length, 1);
  assert.match(path.basename(writes[0]), /^appearance\.json\.\d+\.\d+\.tmp$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'cw-ui-prefs': JSON.stringify({ zoom: 9 }) });
  assert.deepEqual(fs.readdirSync(root), ['appearance.json']);
  // A still-pending write is completed synchronously at shutdown.
  const pending = store.save('cw-theme', 'light');
  store.flushSync();
  assert.deepEqual(await pending, { saved: true, error: null });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['cw-theme'], 'light');
  store.flushSync();
  await store.flush();
});

test('debounced JSON writes report synchronous shutdown failures and serialize later writes', async (t) => {
  const file = path.join(tempRoot(t), 'nested', 'theme.json');
  const failing = createDebouncedJsonFile(file, { io: { ...fs, renameSync() { throw new Error('locked'); } }, delayMs: 1000 });
  const pending = failing.write({ mode: 'light' });
  failing.flushSync();
  assert.deepEqual(await pending, { saved: false, error: 'locked' });
  const writer = createDebouncedJsonFile(file, { delayMs: 1 });
  const first = writer.write({ mode: 'dark' });
  await writer.flush();
  assert.deepEqual(await first, { saved: true, error: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { mode: 'dark' });
});

test('appearance IPC rejects untrusted requests and acknowledges durable writes before notifying windows', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  const changed = [];
  const store = {
    read: () => ({ values: { 'cw-theme': 'dark' }, error: null }),
    save: async (key, value) => ({ saved: key === 'cw-theme' && value === 'light', error: null }),
  };
  registerAppearanceIpc({ ipcMain, store, isTrustedSender: (event) => event.trusted,
    changed: (...args) => changed.push(args) });
  const event = { trusted: false, sender: 'window' };
  assert.ok((await handlers.get('appearance:get')(event)).error);
  assert.equal((await handlers.get('appearance:save')(event, 'cw-theme', 'light')).saved, false);
  assert.equal(changed.length, 0);
  event.trusted = true;
  assert.equal((await handlers.get('appearance:get')(event)).values['cw-theme'], 'dark');
  assert.equal((await handlers.get('appearance:save')(event, 'cw-theme', 'dark')).saved, false);
  assert.equal(changed.length, 0);
  assert.equal((await handlers.get('appearance:save')(event, 'cw-theme', 'light')).saved, true);
  assert.deepEqual(changed, [['cw-theme', 'light', 'window']]);
});

test('the launch argument round-trips the saved appearance', () => {
  const snapshot = { values: { 'cw-theme': 'light', 'cw-ui-prefs': '{"a":"b c&d"}' }, error: null };
  const argument = appearanceArgument(snapshot);
  assert.ok(argument.startsWith('--cw-appearance='));
  assert.doesNotMatch(argument, /\s/);
  assert.deepEqual(JSON.parse(decodeURIComponent(argument.slice('--cw-appearance='.length))), snapshot);
});
