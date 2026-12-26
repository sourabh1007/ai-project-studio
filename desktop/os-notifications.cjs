'use strict';

/**
 * Native notifications and taskbar/dock signals for the renderer's
 * notification centre. The renderer decides *what* to say; this module only
 * validates and performs the OS effect, and stays a no-op where the platform
 * has no equivalent. Electron objects are injected so it is testable.
 */

const MAX_TITLE = 200;
const MAX_BODY = 1000;
/** Shown notifications kept referenced so their click handlers survive GC. */
const MAX_LIVE = 20;
const ID = /^[\w:.@-]{1,200}$/;

function boundedText(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max) : '';
}

/** Validates a `notifications:show` payload, or returns null. */
function parseNotificationRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const title = boundedText(value.title, MAX_TITLE).trim();
  if (typeof value.id !== 'string' || !ID.test(value.id) || !title) return null;
  return {
    id: value.id,
    title,
    body: boundedText(value.body, MAX_BODY),
    critical: value.critical === true,
    onlyWhenBackground: value.onlyWhenBackground !== false,
  };
}

/** A non-negative integer badge count, or null when invalid. */
function parseBadgeCount(value) {
  return Number.isInteger(value) && value >= 0 && value <= 100000 ? value : null;
}

/** A progress fraction in [0, 1], -1 to clear, or undefined when invalid. */
function parseProgress(value) {
  if (value === null) return -1;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
}

/**
 * A 16×16 BGRA bitmap of a filled red dot with a soft edge, used as the Windows
 * taskbar overlay badge (no image assets or dependencies needed).
 */
function renderBadgeDot(size = 16) {
  const buffer = Buffer.alloc(size * size * 4);
  const centre = (size - 1) / 2;
  const radius = size / 2 - 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - centre, y - centre);
      const alpha = Math.max(0, Math.min(1, radius - distance + 0.5));
      const offset = (y * size + x) * 4;
      buffer[offset] = 0x38; // B
      buffer[offset + 1] = 0x34; // G
      buffer[offset + 2] = 0xd1; // R
      buffer[offset + 3] = Math.round(alpha * 255);
    }
  }
  return buffer;
}

function createDesktopNotifier({ Notification, app, nativeImage, platform, getWindow, icon }) {
  const live = new Map();
  const flashing = new WeakSet();
  let badgeImage;

  const usableWindow = () => {
    const win = getWindow();
    return win && !win.isDestroyed() ? win : null;
  };
  const foreground = (win) => win.isVisible() && !win.isMinimized() && win.isFocused();

  function focusWindow() {
    const win = usableWindow();
    if (!win) return null;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    return win;
  }

  function show(request) {
    if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) {
      return { shown: false, reason: 'unsupported' };
    }
    const win = usableWindow();
    if (request.onlyWhenBackground && win && foreground(win)) return { shown: false, reason: 'foreground' };
    const notification = new Notification({
      title: request.title,
      body: request.body,
      silent: false,
      ...(icon ? { icon } : {}),
      ...(platform === 'linux' ? { urgency: request.critical ? 'critical' : 'normal' } : {}),
      ...(platform === 'win32' && request.critical ? { timeoutType: 'never' } : {}),
    });
    const forget = () => {
      if (live.get(request.id) === notification) live.delete(request.id);
    };
    notification.on('click', () => {
      forget();
      const target = focusWindow();
      if (target) target.webContents.send('notifications:activate', { id: request.id });
    });
    notification.on('close', forget);
    live.get(request.id)?.close();
    live.set(request.id, notification);
    while (live.size > MAX_LIVE) live.delete(live.keys().next().value);
    notification.show();
    return { shown: true };
  }

  function setBadgeCount(count) {
    if (platform === 'win32') {
      const win = usableWindow();
      if (!win || typeof win.setOverlayIcon !== 'function') return;
      if (count === 0) {
        win.setOverlayIcon(null, '');
        return;
      }
      badgeImage ??= nativeImage.createFromBitmap(renderBadgeDot(), { width: 16, height: 16 });
      win.setOverlayIcon(badgeImage, `${count} unread notification${count === 1 ? '' : 's'}`);
      return;
    }
    if (typeof app.setBadgeCount === 'function') app.setBadgeCount(count);
  }

  function requestAttention({ critical }) {
    if (platform === 'darwin') {
      app.dock?.bounce(critical ? 'critical' : 'informational');
      return;
    }
    const win = usableWindow();
    if (!win || foreground(win)) return;
    win.flashFrame(true);
    if (flashing.has(win)) return;
    flashing.add(win);
    win.once('focus', () => {
      flashing.delete(win);
      if (!win.isDestroyed()) win.flashFrame(false);
    });
  }

  function setProgress(value) {
    usableWindow()?.setProgressBar(value);
  }

  return { show, setBadgeCount, requestAttention, setProgress, liveCount: () => live.size };
}

/**
 * Registers the notification IPC. `notifications:show` is allowed from any
 * trusted app frame (pop-outs too); badge and progress only from the main
 * window so a pop-out can never fight it for the taskbar.
 */
function registerNotificationIpc({ ipcMain, isTrustedSender, isMainWindowSender, notifier }) {
  ipcMain.handle('notifications:show', (event, payload) => {
    if (!isTrustedSender(event)) return { shown: false, reason: 'untrusted' };
    const request = parseNotificationRequest(payload);
    return request ? notifier.show(request) : { shown: false, reason: 'invalid' };
  });
  ipcMain.on('notifications:badge', (event, count) => {
    const valid = parseBadgeCount(count);
    if (valid !== null && isTrustedSender(event) && isMainWindowSender(event)) notifier.setBadgeCount(valid);
  });
  ipcMain.on('notifications:attention', (event, request) => {
    if (!isTrustedSender(event)) return;
    notifier.requestAttention({ critical: request?.critical === true });
  });
  ipcMain.on('notifications:progress', (event, value) => {
    const valid = parseProgress(value);
    if (valid !== undefined && isTrustedSender(event) && isMainWindowSender(event)) notifier.setProgress(valid);
  });
}

module.exports = {
  createDesktopNotifier,
  parseBadgeCount,
  parseNotificationRequest,
  parseProgress,
  registerNotificationIpc,
  renderBadgeDot,
};
