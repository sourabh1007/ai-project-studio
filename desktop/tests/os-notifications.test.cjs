'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const {
  createDesktopNotifier, parseBadgeCount, parseNotificationRequest, parseProgress, registerNotificationIpc, renderBadgeDot,
} = require('../os-notifications.cjs');

function fakeWindow({ focused = false, minimized = false, visible = true } = {}) {
  const win = new EventEmitter();
  Object.assign(win, {
    calls: [], sent: [], destroyed: false, focused, minimized, visible,
    isDestroyed: () => win.destroyed,
    isFocused: () => win.focused,
    isMinimized: () => win.minimized,
    isVisible: () => win.visible,
    restore() { win.calls.push('restore'); win.minimized = false; },
    show() { win.calls.push('show'); win.visible = true; },
    focus() { win.calls.push('focus'); win.focused = true; },
    flashFrame(on) { win.calls.push(`flash:${on}`); },
    setOverlayIcon(image, description) { win.calls.push(['overlay', image, description]); },
    setProgressBar(value) { win.calls.push(['progress', value]); },
    webContents: { send: (...args) => win.sent.push(args) },
  });
  return win;
}

function fakeNotificationClass({ supported = true } = {}) {
  const created = [];
  class FakeNotification extends EventEmitter {
    static isSupported() { return supported; }
    constructor(options) {
      super();
      this.options = options;
      this.shown = false;
      this.closed = false;
      created.push(this);
    }
    show() { this.shown = true; }
    close() { this.closed = true; this.emit('close'); }
  }
  return { FakeNotification, created };
}

function notifier(overrides = {}) {
  const win = overrides.win === undefined ? fakeWindow() : overrides.win;
  const { FakeNotification, created } = fakeNotificationClass(overrides);
  const appCalls = [];
  const app = {
    setBadgeCount: (count) => appCalls.push(['badge', count]),
    dock: { bounce: (type) => appCalls.push(['bounce', type]) },
  };
  const nativeImage = { createFromBitmap: (buffer, size) => ({ buffer, size }) };
  const instance = createDesktopNotifier({
    Notification: FakeNotification, app, nativeImage, platform: overrides.platform ?? 'win32',
    getWindow: () => win, icon: overrides.icon,
  });
  return { instance, win, created, appCalls };
}

test('notification requests are validated, bounded and stripped of control characters', () => {
  assert.equal(parseNotificationRequest(null), null);
  assert.equal(parseNotificationRequest([]), null);
  assert.equal(parseNotificationRequest({ id: 'bad id!', title: 'x' }), null);
  assert.equal(parseNotificationRequest({ id: 'n-1', title: '   ' }), null);
  assert.deepEqual(parseNotificationRequest({ id: 'n-1', title: ` A\u0007${'t'.repeat(300)}`, body: 5 }), {
    id: 'n-1', title: `A${'t'.repeat(198)}`, body: '', critical: false, onlyWhenBackground: true,
  });
  assert.deepEqual(parseNotificationRequest({ id: 'n-2', title: 'T', body: 'line\nnext', critical: true, onlyWhenBackground: false }), {
    id: 'n-2', title: 'T', body: 'line\nnext', critical: true, onlyWhenBackground: false,
  });
  assert.equal(parseBadgeCount(3), 3);
  for (const bad of [-1, 1.5, '2', 100001]) assert.equal(parseBadgeCount(bad), null);
  assert.equal(parseProgress(null), -1);
  assert.equal(parseProgress(0.5), 0.5);
  for (const bad of [-0.1, 1.1, Number.NaN, '0.5', undefined]) assert.equal(parseProgress(bad), undefined);
});

test('shows a native notification in the background and focuses the window with the entry id on click', () => {
  const { instance, win, created } = notifier({ icon: 'icon', win: fakeWindow({ minimized: true, visible: false }) });
  assert.deepEqual(instance.show({ id: 'n-1', title: 'Review finished', body: 'PR #1', critical: true, onlyWhenBackground: true }), { shown: true });
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].options, { title: 'Review finished', body: 'PR #1', silent: false, icon: 'icon', timeoutType: 'never' });
  assert.equal(created[0].shown, true);
  created[0].emit('click');
  assert.deepEqual(win.calls, ['restore', 'show', 'focus']);
  assert.deepEqual(win.sent, [['notifications:activate', { id: 'n-1' }]]);
  assert.equal(instance.liveCount(), 0);
});

test('skips notifications while focused unless asked, and when unsupported', () => {
  const { instance, created } = notifier({ win: fakeWindow({ focused: true }) });
  assert.deepEqual(instance.show({ id: 'a', title: 'T', body: '', critical: false, onlyWhenBackground: true }), { shown: false, reason: 'foreground' });
  assert.deepEqual(instance.show({ id: 'a', title: 'T', body: '', critical: false, onlyWhenBackground: false }), { shown: true });
  assert.equal(created.length, 1);
  assert.deepEqual(notifier({ supported: false }).instance.show({ id: 'a', title: 'T', body: '', critical: false, onlyWhenBackground: false }),
    { shown: false, reason: 'unsupported' });
  assert.deepEqual(createDesktopNotifier({ getWindow: () => null }).show({ id: 'a', title: 'T' }), { shown: false, reason: 'unsupported' });
});

test('replaces a repeated id, keeps references bounded and survives a destroyed window', () => {
  const { instance, win, created } = notifier({ platform: 'linux' });
  instance.show({ id: 'same', title: 'One', body: '', critical: true, onlyWhenBackground: true });
  instance.show({ id: 'same', title: 'Two', body: '', critical: false, onlyWhenBackground: true });
  assert.equal(created[0].closed, true);
  assert.equal(created[0].options.urgency, 'critical');
  assert.equal(created[1].options.urgency, 'normal');
  assert.equal(instance.liveCount(), 1);
  for (let index = 0; index < 25; index += 1) instance.show({ id: `n-${index}`, title: 'T', body: '', critical: false, onlyWhenBackground: true });
  assert.equal(instance.liveCount(), 20);
  win.destroyed = true;
  created.at(-1).emit('click');
  assert.deepEqual(win.sent, []);
});

test('badge uses a Windows overlay dot and the app badge elsewhere', () => {
  const windows = notifier();
  windows.instance.setBadgeCount(2);
  windows.instance.setBadgeCount(1);
  windows.instance.setBadgeCount(0);
  const [first, second, cleared] = windows.win.calls;
  assert.equal(first[0], 'overlay');
  assert.equal(first[1].size.width, 16);
  assert.equal(first[2], '2 unread notifications');
  assert.equal(second[1], first[1]);
  assert.equal(second[2], '1 unread notification');
  assert.deepEqual(cleared, ['overlay', null, '']);
  notifier({ win: null }).instance.setBadgeCount(3);

  const mac = notifier({ platform: 'darwin' });
  mac.instance.setBadgeCount(4);
  assert.deepEqual(mac.appCalls, [['badge', 4]]);
  const bare = createDesktopNotifier({ app: {}, platform: 'linux', getWindow: () => null });
  bare.setBadgeCount(1);
});

test('attention bounces the dock on macOS and flashes an unfocused window until it is focused', () => {
  const mac = notifier({ platform: 'darwin' });
  mac.instance.requestAttention({ critical: true });
  mac.instance.requestAttention({ critical: false });
  assert.deepEqual(mac.appCalls, [['bounce', 'critical'], ['bounce', 'informational']]);
  createDesktopNotifier({ app: {}, platform: 'darwin', getWindow: () => null }).requestAttention({ critical: true });

  const win = notifier();
  win.instance.requestAttention({ critical: false });
  win.instance.requestAttention({ critical: false });
  assert.deepEqual(win.win.calls, ['flash:true', 'flash:true']);
  win.win.emit('focus');
  assert.deepEqual(win.win.calls.at(-1), 'flash:false');
  win.instance.requestAttention({ critical: false });
  win.win.destroyed = true;
  win.win.emit('focus');
  assert.equal(win.win.calls.filter((call) => call === 'flash:false').length, 1);

  const focused = notifier({ win: fakeWindow({ focused: true }) });
  focused.instance.requestAttention({ critical: true });
  assert.deepEqual(focused.win.calls, []);
  notifier({ win: null }).instance.requestAttention({ critical: true });
});

test('progress is forwarded to the window', () => {
  const { instance, win } = notifier();
  instance.setProgress(0.25);
  instance.setProgress(-1);
  assert.deepEqual(win.calls, [['progress', 0.25], ['progress', -1]]);
  notifier({ win: null }).instance.setProgress(0.5);
});

test('IPC rejects untrusted senders, validates payloads and keeps taskbar state to the main window', async () => {
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  const calls = [];
  const notifierStub = {
    show: (request) => { calls.push(['show', request.id]); return { shown: true }; },
    setBadgeCount: (count) => calls.push(['badge', count]),
    requestAttention: (request) => calls.push(['attention', request.critical]),
    setProgress: (value) => calls.push(['progress', value]),
  };
  registerNotificationIpc({ ipcMain, isTrustedSender: (event) => event.trusted, isMainWindowSender: (event) => event.main, notifier: notifierStub });
  const show = handlers.get('notifications:show');
  assert.deepEqual(await show({ trusted: false }, { id: 'a', title: 'T' }), { shown: false, reason: 'untrusted' });
  assert.deepEqual(await show({ trusted: true }, { id: 'a' }), { shown: false, reason: 'invalid' });
  assert.deepEqual(await show({ trusted: true }, { id: 'a', title: 'T' }), { shown: true });

  const popout = { trusted: true, main: false };
  const main = { trusted: true, main: true };
  ipcMain.emit('notifications:badge', popout, 2);
  ipcMain.emit('notifications:badge', { trusted: false, main: true }, 2);
  ipcMain.emit('notifications:badge', main, -2);
  ipcMain.emit('notifications:badge', main, 2);
  ipcMain.emit('notifications:attention', { trusted: false }, { critical: true });
  ipcMain.emit('notifications:attention', popout, { critical: true });
  ipcMain.emit('notifications:attention', popout, null);
  ipcMain.emit('notifications:progress', popout, 0.5);
  ipcMain.emit('notifications:progress', main, 'x');
  ipcMain.emit('notifications:progress', { trusted: false, main: true }, 0.5);
  ipcMain.emit('notifications:progress', main, null);
  assert.deepEqual(calls, [['show', 'a'], ['badge', 2], ['attention', true], ['attention', false], ['progress', -1]]);
});

test('the overlay dot is an opaque centre fading to a transparent corner', () => {
  const dot = renderBadgeDot();
  assert.equal(dot.length, 16 * 16 * 4);
  const alpha = (x, y) => dot[(y * 16 + x) * 4 + 3];
  assert.equal(alpha(8, 8), 255);
  assert.equal(alpha(0, 0), 0);
  assert.deepEqual([...dot.subarray(0, 3)], [0x38, 0x34, 0xd1]);
});
