import { useEffect, useRef, useState } from 'react';
import { useStartupPending } from '../app/desktop-lifecycle.js';
import { Terminal } from '@xterm/xterm';
import type { ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { resolveApiBase } from '../lib/api-base.js';
import { buildTerminalWsUrl } from '../lib/terminal-url.js';
import { ApiError, createApiClient } from '../lib/api.js';
import {
  classifyTextPaste, textPasteBody, textPasteReference,
  INLINE_PASTE_BYTES, TEXT_PASTE_TIMEOUT_MS,
} from '../lib/terminal-paste.js';
import {
  decodeServerMessage,
  encodeClientMessage,
  type TerminalState,
  type ServerMessage,
} from '../lib/terminal-protocol.js';
import { createTerminalDelivery } from '../lib/terminal-delivery.js';
import { consoleLinkAt } from '../lib/console-links.js';
import { queueWorkspaceAction } from '../lib/ide-commands.js';
import { failActivity } from '../lib/activity.js';
import { fileTabId, fileTabLabel } from '../features/workspace/workspace-tabs.js';
import { desktopBridge as appDesktopBridge } from '../lib/desktop-bridge.js';
import { createTerminalHealth, type TerminalHealth } from '../lib/terminal-health.js';
import {
  createTerminalInputDiagnostics,
  type TerminalInputObservation,
  type TerminalInputRecord,
  type TerminalInputSource,
} from '../lib/terminal-input-diagnostics.js';
import { ActivityIcon, AiIcon, TrashIcon } from './icons.js';
import { BrandedLoader, LoadingGlyph } from './loading.js';
import { Button, Modal } from './ui.js';
import {
  toClipboardText, decodeOsc52, createPasteGuard, attachmentPasteText, attachmentFailureMessage, copyFailureMessage,
  type ClipboardAttachmentResult, type DesktopClipboardBridge,
} from '../lib/clipboard.js';
import { copyText, isInternalClipboardFocusTransfer } from '../hooks/clipboard-write.js';
import {
  COLOR_QUERY_OSC_IDENTS,
  suppressOscColor,
  stripTerminalColorReports,
  isTerminalReply,
} from '../lib/terminal-input.js';
import { hasOpenModalDialog } from '../lib/focus-ownership.js';
import { desktopBridge as sharedDesktopBridge } from '../lib/desktop-bridge.js';
import { useUiPreferences } from '../hooks/use-ui-preferences.js';
import {
  primaryFontFamily,
  terminalAppearance,
  type TerminalAppearance,
} from '../lib/ui-preferences.js';
import { resolveTerminalScheme, terminalTheme } from '../lib/terminal-schemes.js';
import { resizeWithoutReflow } from '../lib/terminal-reflow.js';
import { CURSOR_SETTLED_SHOW, createCursorSettleGate } from '../lib/terminal-cursor.js';
import { clearControlRow, readPromptDraft } from '../lib/terminal-prompt-anchor.js';
import { HANDSHAKE_TIMEOUT_CLOSE, HEARTBEAT_TIMEOUT_CLOSE, reconnectDelay, shouldReconnect } from '../lib/terminal-reconnect.js';
import { onTerminalInsert } from '../lib/terminal-insert.js';
import { PromptImproveDialog } from './prompt-improve-dialog.js';
import { TerminalPermissions, TERMINAL_PERMISSION_CHANGED } from './terminal-permissions.js';
import { useTransitionNotification } from '../features/notifications/use-transition-notification.js';
import { terminalInputNotification } from '../features/notifications/notification-events.js';
import { isAppInBackground } from '../lib/notification-os.js';

type ThemeMode = 'light' | 'dark';
/** Minimum gap between interaction-driven re-sends of the console size. */
export const GEOMETRY_REASSERT_MS = 1000;
interface PendingTextPaste {
  controller: AbortController;
  timeout?: number;
  startTimer?: number;
}

/** Reads the app theme from the `data-theme` attribute set on `<html>`. */
function currentThemeMode(): ThemeMode {
  return document.documentElement.getAttribute('data-theme') === 'light'
    ? 'light'
    : 'dark';
}

/** The xterm palette for the chosen scheme (`auto` follows IDE palette + theme). */
function xtermTheme(mode: ThemeMode, appearance: TerminalAppearance): ITheme {
  return terminalTheme(
    resolveTerminalScheme(appearance.scheme, appearance.palette, mode),
    appearance.foreground,
  );
}

/** Ask the browser for a bundled face now so xterm measures the real glyphs. */
function requestTerminalFont(appearance: TerminalAppearance): Promise<unknown> | undefined {
  const fonts = document.fonts;
  if (typeof fonts?.load !== 'function') return undefined;
  const family = primaryFontFamily(appearance.fontFamily);
  return fonts.load(`${appearance.fontWeight} ${appearance.fontSize}px "${family}"`).catch(() => undefined);
}

/** The subset of the Electron preload bridge this component uses. */
interface DesktopClipboard extends DesktopClipboardBridge {
  openExternal?: (url: string) => void;
}

function desktopBridge(): DesktopClipboard | undefined {
  return sharedDesktopBridge();
}

function isAllowedExternalUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return (
      protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

function openExternal(url: string): void {
  if (!isAllowedExternalUrl(url)) {
    return;
  }
  const bridge = desktopBridge();
  if (bridge?.openExternal) {
    bridge.openExternal(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Opens a file the console printed: beside the console in the IDE, or — in a
 * popped-out console window, which has no workspace — in a window of its own.
 * Reading it first checks the session may open it and resolves its full path.
 */
async function openConsoleFile(api: ReturnType<typeof createApiClient>, sessionId: string, path: string): Promise<void> {
  const [content, session] = await Promise.all([api.getSessionFileContent(sessionId, path), api.getSession(sessionId)]);
  const popout = new URLSearchParams(window.location.search).get('popout') === 'tab';
  const popOut = appDesktopBridge()?.windows?.popOut;
  if (popout && popOut) {
    const label = fileTabLabel(content.path);
    void popOut({ tab: { kind: 'file', id: fileTabId(sessionId, content.path), label, session, path: content.path }, label });
    return;
  }
  queueWorkspaceAction({ type: 'open-file', session, path: content.path });
}

/**
 * Normalises copied terminal text to the host's clipboard line-ending
 * convention (CRLF on Windows, LF elsewhere) via the pure `toClipboardText`
 * helper. Detecting the platform here keeps that helper DOM-free and testable.
 */
function hostIsWindows(): boolean {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
}

/**
 * Terminal-only normalization; the shared writer reports acknowledged outcomes.
 */
function copyToClipboard(text: string) {
  return copyText(toClipboardText(text, hostIsWindows()));
}

/** Reads text from the OS clipboard, preferring the native desktop bridge. */
async function readClipboard(): Promise<string> {
  const bridge = desktopBridge();
  if (bridge?.readText) {
    try {
      return await bridge.readText();
    } catch {
      return '';
    }
  }
  if (navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Reads an image or copied file from the clipboard via the native desktop
 * bridge. Failure is distinct from absence and never permits text fallback.
 */
async function readClipboardAttachment(sessionId: string): Promise<ClipboardAttachmentResult> {
  const bridge = desktopBridge();
  if (bridge?.readImage) {
    try {
      return await bridge.readImage({ sessionId });
    } catch {
      return { status: 'error', error: 'attachment-unavailable' };
    }
  }
  return { status: 'error', error: 'attachment-unavailable' };
}

/**
 * Embeds a live interactive CLI terminal for a single session. Renders an
 * xterm.js terminal, opens a WebSocket to the backend PTY bridge, and pipes
 * keystrokes and resize events to the process while writing its output back.
 * Keyed by sessionId so switching sessions remounts a fresh terminal.
 */
export function TerminalView({
  sessionId,
  onExit,
  diagnosticsOpen = false,
  onCloseDiagnostics,
}: {
  sessionId: string;
  onExit?: (code: number | null) => void;
  diagnosticsOpen?: boolean;
  onCloseDiagnostics?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const focusTokenRef = useRef(0);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const termRef = useRef<Terminal | null>(null);
  const appearanceFitRef = useRef<(() => void) | null>(null);
  const repaintRef = useRef<(() => void) | null>(null);
  const { prefs } = useUiPreferences();
  const appearance = terminalAppearance(prefs);
  const appearanceRef = useRef<TerminalAppearance>(appearance);
  appearanceRef.current = appearance;
  const [connectionStatus, setConnectionStatus] = useState<{ state: TerminalState; notice: string }>({ state: 'connecting', notice: '' });
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ sessionId: string }>).detail?.sessionId === sessionId) {
        setConnectionAttempt((value) => value + 1);
      }
    };
    window.addEventListener(TERMINAL_PERMISSION_CHANGED, changed);
    return () => window.removeEventListener(TERMINAL_PERMISSION_CHANGED, changed);
  }, [sessionId]);
  const [worktreeSelection, setWorktreeSelection] = useState<{
    choices: Extract<ServerMessage, { type: 'worktree-selection' }>['choices'];
    respond(choiceId: string | null): void;
  } | null>(null);
  const [startupDetail, setStartupDetail] = useState('');
  // A CLI setup question blocks queued work: tell the user when they are not looking at this console.
  useTransitionNotification(connectionStatus.state === 'awaiting-input', (previous, awaiting) =>
    previous === false && awaiting && (isAppInBackground() || hostRef.current?.checkVisibility?.() !== true)
      ? terminalInputNotification(sessionId, startupDetail) : null);
  const [hasOutput, setHasOutput] = useState(false);
  const [startupSeconds, setStartupSeconds] = useState(0);
  const [health, setHealth] = useState<TerminalHealth | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [inputTrace] = useState(() => createTerminalInputDiagnostics(() => performance.now()));
  const [traceEnabled, setTraceEnabled] = useState(false);
  const [inputRecords, setInputRecords] = useState<TerminalInputRecord[]>([]);
  // Set by the console effect below for as long as the view is mounted.
  const sendEscapeRef = useRef<(() => void) | null>(null);
  const clearInputRef = useRef<(() => boolean) | null>(null);
  const readDraftRef = useRef<(() => string) | null>(null);
  const insertPromptRef = useRef<((text: string) => boolean) | null>(null);
  const improveApiRef = useRef<((draft: string) => Promise<string>) | null>(null);
  const [improveDraft, setImproveDraft] = useState<string | null>(null);
  const pendingInsertRef = useRef<string | null>(null);
  // Plan-studio suggestion chips (and similar panels) type into this console.
  useEffect(() => onTerminalInsert(sessionId, (text) => insertPromptRef.current!(text)), [sessionId]);
  useEffect(() => {
    if (improveDraft !== null || pendingInsertRef.current === null) return;
    const text = pendingInsertRef.current;
    pendingInsertRef.current = null;
    const frame = requestAnimationFrame(() => {
      if (!insertPromptRef.current?.(text)) {
        setAttachmentError('The improved prompt was not inserted because the console was not ready. Open Improve prompt again, or copy it.');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [improveDraft]);
  const diagnosticsShown = showDiagnostics || diagnosticsOpen;
  const healthProblem = health?.connection === 'unresponsive' || (health?.pendingInputSeconds ?? 0) >= 10;
  const preparing = ['connecting', 'bootstrapping', 'reconnecting'].includes(connectionStatus.state);
  useStartupPending(preparing && !worktreeSelection && !connectionStatus.notice);
  const statusHidden = connectionStatus.state === 'ready'
    && !healthProblem
    && !connectionStatus.notice
    && !diagnosticsShown;
  useEffect(() => {
    setStartupSeconds(0);
    if (!preparing) return;
    const start = Date.now();
    const timer = window.setInterval(() => setStartupSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [preparing, sessionId, connectionAttempt]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [savingTextPaste, setSavingTextPaste] = useState(false);
  const [textPasteNotice, setTextPasteNotice] = useState<string | null>(null);
  const cancelTextPasteRef = useRef<(() => void) | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(currentThemeMode);
  const themeModeRef = useRef(themeMode);
  themeModeRef.current = themeMode;
  const schemeBackground = xtermTheme(themeMode, appearance).background;

  // Track the app theme (set as `data-theme` on <html>) so the terminal can
  // switch its palette live — white shell with dark text in light mode.
  useEffect(() => {
    const sync = () => setThemeMode(currentThemeMode());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Re-theme the live terminal instance when the app theme toggles, without
  // remounting it (which would drop scrollback and the WebSocket).
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = xtermTheme(
        themeMode,
        appearanceRef.current,
      );
      // WebGL caches glyphs (including the cell background) in a texture atlas
      // that a bare `options.theme` assignment does NOT invalidate — without
      // this the renderer keeps painting the previous theme's background (e.g.
      // a white shell lingering after switching to the dark theme).
      repaintRef.current?.();
    }
  }, [themeMode]);

  // Apply the user's terminal font/size/colour preferences live. Font metrics
  // change the cell size, so refit and repaint after updating the options.
  useEffect(() => {
    const term = termRef.current;
    if (!term) {
      return;
    }
    term.options.fontFamily = appearance.fontFamily;
    term.options.fontSize = appearance.fontSize;
    term.options.fontWeight = appearance.fontWeight;
    term.options.fontWeightBold = appearance.fontWeightBold;
    term.options.lineHeight = appearance.lineHeight;
    term.options.theme = xtermTheme(themeModeRef.current, appearanceRef.current);
    // The same guarded path must update both xterm and the PTY grid. A direct
    // FitAddon call here resized only the renderer, and bypassed replay/drag.
    appearanceFitRef.current?.();
    void requestTerminalFont(appearanceRef.current)?.then(() => appearanceFitRef.current?.());
  }, [appearance.fontFamily, appearance.fontSize, appearance.fontWeight, appearance.fontWeightBold, appearance.lineHeight, appearance.foreground, appearance.scheme, appearance.palette]);

  useEffect(() => {
    // The host div is always rendered, so React has attached it before effects run.
    const host = hostRef.current!;
    setAttachmentError(null);
    setSavingTextPaste(false);
    setTextPasteNotice(null);
    host.dataset.focusOwner = `terminal:${sessionId}`;
    host.dataset.focusToken = String(focusTokenRef.current);

    const windowsPtyOptions = hostIsWindows()
      ? { windowsPty: { backend: 'conpty' as const } }
      : {};
    const term = new Terminal({
      cursorBlink: false,
      cursorStyle: 'block',
      // Native TUIs own cursor visibility/position. Don't leave a second caret
      // on their last redraw when unfocused or synthesize arrows on Alt-click.
      cursorInactiveStyle: 'none',
      altClickMovesCursor: false,
      fontFamily: appearanceRef.current.fontFamily,
      fontSize: appearanceRef.current.fontSize,
      fontWeight: appearanceRef.current.fontWeight,
      fontWeightBold: appearanceRef.current.fontWeightBold,
      lineHeight: appearanceRef.current.lineHeight,
      letterSpacing: 0,
      allowProposedApi: true,
      // Keep faint (SGR-dim) and low-contrast CLI colours legible against the
      // shell background by nudging any pair below this ratio apart. Without it
      // dimmed prose renders near-invisible on the dark theme.
      minimumContrastRatio: 3,
      linkHandler: {
        activate: (_event, uri) => openExternal(uri),
        allowNonHttpProtocols: true,
      },
      scrollback: 5000,
      theme: xtermTheme(themeModeRef.current, appearanceRef.current),
      ...windowsPtyOptions,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const webLinks = new WebLinksAddon((_event, uri) => openExternal(uri));
    term.loadAddon(webLinks);
    term.open(host);
    termRef.current = term;

    // Suppress xterm's automatic reply to the CLI's OSC color-palette *queries*
    // at the source. xterm answers OSC 4/10/11/12 `?` queries by emitting the
    // reply through onData (the PTY stdin channel); the hosted CLI mis-parses it
    // and injects the printable body (`4;0;rgb:2e2e/3434/3636…`) into its input
    // line. A custom OSC handler that returns true marks the sequence handled so
    // xterm's built-in responder never runs — killing the reply before it can be
    // generated, regardless of onData chunking. `suppressOscColor` also locks
    // the default fg/bg/cursor (OSC 10/11/12) to the app theme so the CLI can't
    // repaint the shell white on ready; indexed-palette (OSC 4) *sets* still
    // fall through so 16-colour output themes correctly. The onData strip below
    // stays as defense-in-depth.
    for (const ident of COLOR_QUERY_OSC_IDENTS) {
      term.parser.registerOscHandler(ident, (payload) =>
        suppressOscColor(ident, payload),
      );
    }
    // The hosted CLI copies via OSC 52 (`ESC ] 52 ; c ; <base64> ST`) and prints
    // its own "Copied" confirmation. xterm has no built-in OSC 52 handler, so
    // without this the sequence is silently dropped: the CLI claims success while
    // the OS clipboard is never written — the user copies, sees "Copied", then
    // pastes nothing. Decode the payload and route it through the same native
    // clipboard bridge the manual copy paths use. A read query (`?`) or malformed
    // payload decodes to null and is swallowed (return true) so the terminal
    // never leaks clipboard contents back to the CLI.
    term.parser.registerOscHandler(52, (payload) => {
      const text = decodeOsc52(payload);
      if (text) {
        void copyToClipboard(text);
      }
      return true;
    });
    const focusTerminal = (respectExternalFocus: boolean) => {
      if (hasOpenModalDialog()) {
        return;
      }
      const active = document.activeElement;
      if (
        respectExternalFocus &&
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        active !== host &&
        !host.contains(active)
      ) {
        return;
      }
      try {
        term.focus();
      } catch {
        /* terminal may be disposed during teardown; ignore */
      }
    };

    // Focus immediately on open so keyboard copy (Ctrl/Cmd+C on a selection)
    // works right away on a fresh session, but never steal it from an existing
    // dialog or an explicit user target outside the terminal host.
    focusTerminal(true);

    // Render with the GPU (WebGL) instead of xterm's default DOM renderer.
    // The DOM renderer positions each row as a separate element and, when the
    // viewport is scrolled back over output a full-screen TUI drew with cursor
    // moves, leaves misaligned/overlapping rows — the "garbled, unreadable"
    // scrollback the user saw. The WebGL renderer paints every cell onto one
    // grid canvas, so scrollback stays pixel-aligned and legible.
    //
    // A GPU context can be lost at runtime (driver reset, sleep/resume, the
    // browser reclaiming contexts when many are open). xterm does NOT recreate
    // the renderer on its own, so a one-shot "dispose on loss" leaves the
    // terminal permanently degraded to the DOM renderer — which is exactly how
    // the garbled scrollback silently returns mid-session until an app restart.
    // Instead we recover: on loss we dispose the dead addon and re-create a
    // fresh one shortly after, repainting so scrollback stays crisp. Only after
    // repeated failures do we give up and let xterm fall back to the DOM
    // renderer (the repaint-on-scroll below is the safety net for that case).
    let webgl: WebglAddon | null = null;
    let webglRetryTimer: number | undefined;
    let webglRecoveries = 0;
    const MAX_WEBGL_RECOVERIES = 3;
    const loadWebgl = (): void => {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          if (webgl === addon) webgl = null;
          if (disposed || webglRecoveries >= MAX_WEBGL_RECOVERIES) return;
          webglRecoveries += 1;
          window.clearTimeout(webglRetryTimer);
          // Unmount clears this timer, and only it reloads, so no addon is live here.
          webglRetryTimer = window.setTimeout(() => {
            loadWebgl();
            repaintViewport();
          }, 500);
        });
        term.loadAddon(addon);
        webgl = addon;
      } catch {
        /* WebGL unavailable: xterm keeps its DOM renderer */
      }
    };
    loadWebgl();

    const repaintViewport = () => {
      if (replayAwaitingTerminalSettle) {
        pendingFitNeedsRepaint = true;
        return;
      }
      webgl?.clearTextureAtlas();
      termRef.current?.refresh(0, term.rows - 1);
    };
    repaintRef.current = repaintViewport;

    // A lighter repaint that re-marks the visible rows dirty WITHOUT discarding
    // the WebGL glyph atlas. Row alignment on scroll only needs the rows
    // repainted at their new positions; the cached glyph bitmaps are unchanged.
    // Clearing the atlas here (as a full repaint does) forces every glyph to be
    // re-rasterized, which shows up as a whole-viewport flicker on each scroll —
    // and streaming output scrolls continuously, so it flickers the whole time.
    const refreshViewport = () => {
      if (replayAwaitingTerminalSettle) {
        pendingFitNeedsRepaint = true;
        return;
      }
      termRef.current?.refresh(0, term.rows - 1);
    };

    // The FitAddon can only size the terminal once xterm has measured a
    // character cell (which happens asynchronously after `open`). Firing a
    // single fit synchronously leaves the terminal at its default 24 rows, so
    // retry across a few frames/delays until the pane is filled.
    const rafIds: number[] = [];
    const timeoutIds = new Set<number>();
    const scheduleTimeout = (callback: () => void, delay: number) => {
      const id = window.setTimeout(() => {
        timeoutIds.delete(id);
        callback();
      }, delay);
      timeoutIds.add(id);
      return id;
    };
    const cancelTrackedTimeout = (id: number | undefined) => {
      if (id === undefined) {
        return;
      }
      if (timeoutIds.delete(id)) {
        window.clearTimeout(id);
      }
    };
    // Draw the caret only where the CLI settles it; see lib/terminal-cursor.
    const cursorGate = createCursorSettleGate({
      schedule: scheduleTimeout,
      cancel: cancelTrackedTimeout,
      row: () => term.buffer.active.cursorY,
      show: () => { if (!disposed) term.write(CURSOR_SETTLED_SHOW); },
    });
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => cursorGate.mode(params, true));
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => cursorGate.mode(params, false));

    const base = resolveApiBase(
      window.__CW_API_BASE__,
      import.meta.env.VITE_API_BASE,
    );
    const pasteApi = createApiClient({ baseUrl: base });
    let ws: WebSocket;
    let disposed = false;
    let reconnects = 0;
    // The CLI exited; its socket closing afterwards is final, not a drop.
    let sessionClosed = false;
    let reconnectTimer: number | undefined;
    let handshakeTimer: number | undefined;
    let healthMonitor = createTerminalHealth(Date.now);
    let inputGeneration = 0;
    let terminalGeneration = 0;
    let activePasteOperation: number | null = null;
    let pasteDeliveryAccepted = true;
    let injectingPaste = false;
    let pendingTextPaste: PendingTextPaste | null = null;
    const observeInput = (
      source: TerminalInputSource,
      fields: Partial<Pick<TerminalInputObservation,
        'operation' | 'trusted' | 'outcome' | 'sequence' | 'cols' | 'rows' | 'composing' | 'fromPaste'>> = {},
      text = '',
    ) => {
      if (!inputTrace.enabled()) return;
      inputTrace.record({
        source, operation: null, trusted: null, outcome: 'observed',
        focused: host.contains(document.activeElement), generation: terminalGeneration,
        focusEpoch: inputGeneration, bytes: new TextEncoder().encode(text).byteLength, ...fields,
      });
      setInputRecords(inputTrace.snapshot());
    };
    const delivery = createTerminalDelivery({
      send: (message) => {
        if (ws.readyState !== WebSocket.OPEN) throw new Error('Socket is not open');
        ws.send(encodeClientMessage(message));
        if (message.type === 'input') observeInput('transport-input', {
          operation: activePasteOperation, sequence: message.seq,
        }, message.data);
        if (message.type === 'resize') observeInput('transport-resize', { cols: message.cols, rows: message.rows });
        healthMonitor.sent(message);
      },
      status: (state, notice) => setConnectionStatus({ state, notice }),
    });
    setConnectionStatus({ state: 'connecting', notice: '' });
    setHasOutput(false);
    setStartupDetail('');
    setHealth(null);
    setShowDiagnostics(false);
    sendEscapeRef.current = () => delivery.offer('\x1b');
    let lastHealthTick = Date.now();
    const healthTimer = window.setInterval(() => {
      const now = Date.now();
      if (document.visibilityState === 'hidden' || now - lastHealthTick > 15_000) healthMonitor.resume();
      lastHealthTick = now;
      if (document.visibilityState === 'hidden' || ws.readyState !== WebSocket.OPEN) return;
      const probe = healthMonitor.probe();
      if (probe) {
        try { ws.send(encodeClientMessage(probe)); }
        catch { setConnectionStatus((previous) => ({ ...previous, notice: 'Connection health check could not be sent. Reconnect to check the existing CLI.' })); }
      }
      const snapshot = healthMonitor.snapshot();
      setHealth(snapshot);
      // A socket that silently stopped answering heartbeats never fires close;
      // drop it so the backoff reattaches to the same CLI (input is not replayed).
      if (snapshot.connection === 'unresponsive') ws.close(HEARTBEAT_TIMEOUT_CLOSE, 'Heartbeat timed out');
    }, 1000);

    const sendResize = () => {
      delivery.resize(term.cols, term.rows);
    };

    let replayBarrierId = 0;
    let replayPendingWrites = 0;
    let replayBarrierSealed = false;
    let replayAwaitingTerminalSettle = false;
    let replayNeedsRepaint = false;
    const cancelReplayBarrier = () => {
      replayBarrierId += 1;
      replayPendingWrites = 0;
      replayBarrierSealed = false;
      replayAwaitingTerminalSettle = false;
      replayNeedsRepaint = false;
    };
    const settleReplayBarrier = () => {
      if (!replayAwaitingTerminalSettle || !replayBarrierSealed) {
        return;
      }
      if (replayPendingWrites > 0) {
        return;
      }
      const repaint = replayNeedsRepaint;
      cancelReplayBarrier();
      requestFit({ repaint });
    };
    const beginReplayBarrier = () => {
      replayBarrierId += 1;
      replayPendingWrites = 0;
      replayBarrierSealed = false;
      replayAwaitingTerminalSettle = true;
      replayNeedsRepaint = true;
    };
    const sealReplayBarrier = () => {
      if (!replayAwaitingTerminalSettle) {
        return;
      }
      replayBarrierSealed = true;
      settleReplayBarrier();
    };
    const trackReplayWrite = () => {
      if (!replayAwaitingTerminalSettle || replayBarrierSealed) {
        return null;
      }
      const barrierId = replayBarrierId;
      replayPendingWrites += 1;
      return () => {
        if (disposed || barrierId !== replayBarrierId) {
          return;
        }
        replayPendingWrites = Math.max(0, replayPendingWrites - 1);
        settleReplayBarrier();
      };
    };

    let pendingFit = false;
    let pendingFitNeedsRepaint = false;
    let pendingFitForce = false;
    let dragActive = false;
    const performFit = (force: boolean) => {
      if (replayAwaitingTerminalSettle || dragActive) {
        return false;
      }
      if (host.clientWidth === 0 || host.clientHeight === 0) {
        return false;
      }
      // Never refit while the user has an active selection. FitAddon.fit() calls
      // term.resize(), and xterm clears the visual selection on any real resize.
      // On a fresh session the initial fit-retry burst (0/60/160/320/600ms)
      // would otherwise wipe a selection the instant the user makes it, so
      // Ctrl+C / copy-on-select appears to "do nothing" until the burst ends —
      // then starts working once fits settle. Deferring the fit keeps the
      // selection intact so copying works immediately, even on a new session.
      //
      // A `force` fit (a real container resize, e.g. the sidebar collapsing)
      // bypasses this guard: the resize already invalidates the on-screen
      // selection, and deferring here would otherwise strand xterm at its old
      // column count for as long as the stale selection lingered — the sidebar
      // collapse leaving the terminal narrow with blank space on the right.
      if (!force && term.hasSelection()) {
        return false;
      }
      try {
        resizeWithoutReflow(term, () => fit.fit());
        return true;
      } catch {
        /* xterm throws if measured before layout; ignore and retry */
        return false;
      }
    };
    const flushPendingFit = () => {
      if (!pendingFit) {
        return;
      }
      if (!performFit(pendingFitForce)) {
        return;
      }
      pendingFit = false;
      pendingFitForce = false;
      sendResize();
      if (pendingFitNeedsRepaint) {
        pendingFitNeedsRepaint = false;
        repaintViewport();
      }
    };
    const requestFit = ({
      repaint = false,
      force = false,
    }: { repaint?: boolean; force?: boolean } = {}) => {
      pendingFit = true;
      pendingFitNeedsRepaint ||= repaint;
      pendingFitForce ||= force;
      flushPendingFit();
    };
    let appearanceRetryIds: number[] = [];
    appearanceFitRef.current = () => {
      for (const id of appearanceRetryIds) cancelTrackedTimeout(id);
      requestFit({ repaint: true });
      appearanceRetryIds = [60, 160, 320, 600].map((delay) =>
        scheduleTimeout(() => requestFit({ repaint: true }), delay));
    };
    const onFontsLoaded = () => requestFit({ repaint: true });
    const fonts = document.fonts;
    fonts?.addEventListener('loadingdone', onFontsLoaded);
    void fonts?.ready.then(() => {
      if (!disposed) onFontsLoaded();
    });
    void requestTerminalFont(appearanceRef.current)?.then(() => {
      if (!disposed) onFontsLoaded();
    });

    // Coalesce bursts of resize events (e.g. the sidebar collapse/expand
    // animation fires the ResizeObserver on every frame) into a single fit at
    // the settled width. Refitting mid-animation sizes xterm to intermediate
    // widths and floods the CLI TUI with resizes, which garbles/truncates its
    // reflowed output. Debouncing to the trailing edge sends one clean final
    // fit+resize once the width stops changing, then redraws.
    let settleTimer: number | undefined;
    const applyFitSettled = () => {
      cancelTrackedTimeout(settleTimer);
      settleTimer = scheduleTimeout(() => {
        settleTimer = undefined;
        // Clear cached glyphs and repaint so any stale cells from the old width
        // cannot survive into the newly wrapped viewport. Force the fit: a real
        // container resize already invalidated any on-screen selection, so it
        // must not be deferred behind one (which left the terminal narrow with
        // blank space on the right after a sidebar collapse).
        requestFit({ repaint: true, force: true });
      }, 120);
    };

    rafIds.push(requestAnimationFrame(() => requestFit()));
    for (const delay of [0, 60, 160, 320, 600]) {
      scheduleTimeout(() => requestFit(), delay);
    }

    const dataSub = term.onData((data) => {
      if (pendingTextPaste && !isTerminalReply(data)) return;
      // Include bracketed-paste framing without allowing a bypass to feed an
      // unbounded payload through xterm's input/transport callbacks.
      if (data.length > INLINE_PASTE_BYTES + 12 ||
          new TextEncoder().encode(data).byteLength > INLINE_PASTE_BYTES + 12) {
        pasteDeliveryAccepted = false;
        setAttachmentError('Large terminal input was blocked. Use Paste to save the text as a file instead.');
        return;
      }
      // Strip xterm's OSC color-query replies before they reach the PTY: the
      // hosted CLI mis-parses them and injects their printable body into its
      // input line, mixing garbage like `4;0;rgb:2e2e/3434/3636` into what the
      // user is typing. Keystrokes and CSI cursor/DA replies are unaffected.
      const outbound = stripTerminalColorReports(data);
      observeInput('xterm-data', { operation: activePasteOperation }, outbound);
      const accepted = delivery.offer(outbound);
      if (injectingPaste && !accepted) pasteDeliveryAccepted = false;
    });

    const writeClipboard = (text: string) => {
      const pending = copyToClipboard(text);
      void pending.then((result) => {
        if (!disposed) setCopyError(result.ok ? null : copyFailureMessage(result));
      });
      return pending;
    };

    // Copy-on-select, done right. The hosted CLI enables any-event mouse
    // tracking, so every mouse move is reported to the app, which re-renders and
    // can clear xterm's visual selection mid-drag — often before a following
    // Ctrl+C could read it. So we CACHE the latest non-empty selection here (a
    // cheap ref update, NOT a clipboard write) and copy it once at the end of a
    // drag (see the mouseup handler). Writing to the OS clipboard on every
    // selection change — as this did before — clobbered whatever the user had
    // copied elsewhere on any stray click/drag in the terminal.
    let lastSelection = '';
    let selectedDuringDrag = false;
    const selectionSub = term.onSelectionChange(() => {
      const selection = term.getSelection();
      if (selection) {
        lastSelection = selection;
        selectedDuringDrag = true;
      } else if (!dragActive) {
        flushPendingFit();
      }
    });

    // The WebGL renderer can leave stale, shifted rows behind when the user
    // scrolls back over reflowed/wrapped output: rows that scroll into view keep
    // pixels from whatever was previously painted at that grid position, so the
    // scrollback looks garbled and horizontally clipped until the next write.
    // Re-marking the visible rows dirty on scroll keeps what is shown pixel-
    // aligned with the buffer, whichever direction the user scrolls. Coalesce to
    // one repaint per frame so continuous streaming output (which scrolls on
    // every written line) can't flood the renderer and flicker the viewport.
    let scrollRepaintScheduled = false;
    const scrollSub = term.onScroll(() => {
      if (scrollRepaintScheduled) {
        return;
      }
      scrollRepaintScheduled = true;
      const id = requestAnimationFrame(() => {
        scrollRepaintScheduled = false;
        refreshViewport();
      });
      rafIds.push(id);
    });

    // Keep the clear-input control inside the console, at the right end of the
    // CLI's input line (bottom row when none is visible), like a text field's
    // clear button, instead of in a reserved gutter beside the console.
    let clearPlacementScheduled = false;
    const placeClearInput = () => {
      const viewport = host.parentElement!;
      const button = viewport.querySelector<HTMLElement>('.terminal-clear-input')!;
      const improve = viewport.querySelector<HTMLElement>('.terminal-improve-input')!;
      const screen = host.querySelector<HTMLElement>('.xterm-screen');
      if (!screen || term.rows <= 0) return;
      const buffer = term.buffer.active;
      const rows = Array.from({ length: term.rows }, (_, row) =>
        buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '');
      const cellWidth = screen.clientWidth / term.cols;
      const covered = Math.ceil((screen.getBoundingClientRect().right - improve.getBoundingClientRect().left) / cellWidth);
      const cursor = { x: buffer.cursorX, y: buffer.baseY + buffer.cursorY - buffer.viewportY };
      // Never cover typed text or the caret: move above/below the input line, or hide.
      const row = clearControlRow(rows, term.cols, Number.isFinite(covered) && covered > 0 ? covered : 3, cursor);
      for (const control of [button, improve]) control.style.visibility = row === null ? 'hidden' : '';
      if (row === null) return;
      const cell = screen.clientHeight / term.rows;
      const offset = screen.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      const top = `${Math.max(0, offset + row * cell + (cell - button.offsetHeight) / 2)}px`;
      button.style.top = top;
      improve.style.top = top;
    };
    const scheduleClearPlacement = () => {
      if (clearPlacementScheduled) return;
      clearPlacementScheduled = true;
      rafIds.push(requestAnimationFrame(() => {
        clearPlacementScheduled = false;
        if (!disposed) placeClearInput();
      }));
    };
    const renderSub = term.onRender(scheduleClearPlacement);
    const termResizeSub = term.onResize(scheduleClearPlacement);

    const pasteGuard = createPasteGuard();
    let clipboardMounted = true;
    const finishTextPaste = (pending: PendingTextPaste) => {
      if (pendingTextPaste !== pending) return false;
      pendingTextPaste = null;
      cancelTrackedTimeout(pending.startTimer);
      cancelTrackedTimeout(pending.timeout);
      if (!disposed) setSavingTextPaste(false);
      return true;
    };
    const cancelTextPaste = (message: string) => {
      const pending = pendingTextPaste;
      if (!pending || !finishTextPaste(pending)) return;
      pending.controller.abort();
      if (!disposed) setAttachmentError(message);
    };
    cancelTextPasteRef.current = () => cancelTextPaste('Text paste cancelled. Nothing was inserted; any saved file is retained.');
    const invalidateClipboardRead = () => {
      inputGeneration++;
      cancelTextPaste('Text paste cancelled because the terminal target changed. Nothing was inserted.');
    };
    const syncFocusToken = () => {
      host.dataset.focusOwner = `terminal:${sessionId}`;
      host.dataset.focusToken = String(focusTokenRef.current);
    };
    const invalidateFocusToken = () => {
      focusTokenRef.current += 1;
      syncFocusToken();
    };
    const onClipboardFocusOut = (event: FocusEvent) => {
      if (!isInternalClipboardFocusTransfer(event)) invalidateClipboardRead();
      observeInput('focusout', { trusted: event.isTrusted });
    };
    const onWindowBlur = () => {
      invalidateClipboardRead();
      observeInput('window-blur');
      dragActive = false;
      selectedDuringDrag = false;
      lastSelection = '';
    };
    host.addEventListener('focusout', onClipboardFocusOut);
    window.addEventListener('blur', onWindowBlur);
    const captureInput = () => {
      const generation = inputGeneration;
      const target = document.activeElement;
      return () => clipboardMounted && generation === inputGeneration &&
        !hasOpenModalDialog() && !!target && host.contains(target) && target === document.activeElement;
    };
    const paste = (text: string, operation: number | null) => {
      if (!text) return;
      observeInput('paste-call', { operation, outcome: 'accepted' }, text);
      activePasteOperation = operation;
      pasteDeliveryAccepted = true;
      injectingPaste = true;
      try {
        term.paste(text);
        if (!pasteDeliveryAccepted) throw new Error('Terminal input was not accepted');
      } finally {
        activePasteOperation = null;
        injectingPaste = false;
      }
    };
    const pasteText = (text: string, operation: number | null, ownsInput: () => boolean) => {
      if (pendingTextPaste) {
        setAttachmentError('A text paste is already being saved. Wait for it to finish or cancel it first.');
        return;
      }
      const kind = classifyTextPaste(text);
      if (kind === 'too-large') {
        setAttachmentError('Pasted text exceeds the 4 MiB limit. Save it as a file and reference that file instead.');
        return;
      }
      setAttachmentError(null);
      setTextPasteNotice(null);
      if (kind === 'inline') {
        try {
          paste(text, operation);
        } catch {
          setAttachmentError('Paste delivery is unconfirmed. Check the terminal before retrying; input was not replayed.');
        }
        return;
      }
      if (!delivery.writable()) {
        setAttachmentError('The terminal is not ready. Nothing was pasted; wait for the session and retry.');
        return;
      }
      const pending: PendingTextPaste = { controller: new AbortController() };
      pendingTextPaste = pending;
      setSavingTextPaste(true);
      pending.timeout = scheduleTimeout(() => cancelTextPaste(
        'Saving pasted text timed out. Nothing was inserted; file storage is unconfirmed. Retry explicitly.',
      ), TEXT_PASTE_TIMEOUT_MS);
      pending.startTimer = scheduleTimeout(() => {
        pending.startTimer = undefined;
        void (async () => {
          try {
            const body = textPasteBody(text);
            const result = await pasteApi.createSessionTextAttachment(sessionId, body, pending.controller.signal);
            if (pendingTextPaste !== pending) return;
            if (!ownsInput() || !delivery.writable()) {
              cancelTextPaste('The terminal target changed. The text may be saved, but nothing was inserted.');
              return;
            }
            const reference = textPasteReference(result, sessionId, hostIsWindows());
            finishTextPaste(pending);
            try {
              paste(reference, operation);
              setAttachmentError(null);
              setTextPasteNotice('Pasted text was saved as a file; only its reference was inserted. Press Enter when ready.');
            } catch {
              setAttachmentError('The text file was saved, but reference delivery is unconfirmed. Check the terminal before retrying; input was not replayed.');
            }
          } catch (error) {
            if (!finishTextPaste(pending)) return;
            setAttachmentError(error instanceof ApiError && error.code === 'quota'
              ? 'Pasted-text storage is full. Manage retained text files in Settings > Diagnostics > Retained pasted text. Deleting files may break earlier prompts; nothing is deleted automatically.'
              : error instanceof ApiError && error.status === 413
              ? 'Pasted text exceeds the attachment size limit. Save it as a file and reference that file instead.'
              : error instanceof Error && error.message.startsWith('Pasted text exceeds')
                ? error.message
                : 'Pasted text could not be saved or its response was invalid. Nothing was pasted; check session storage and retry explicitly.');
          }
        })();
      }, 0);
    };
    clearInputRef.current = () => {
      if (disposed || pendingTextPaste || !delivery.writable() || hasOpenModalDialog()) return false;
      focusTerminal(false);
      if (!host.contains(document.activeElement)) return false;
      return delivery.offer('\x01\x0b');
    };
    readDraftRef.current = () => {
      const buffer = term.buffer.active;
      const rows = Array.from({ length: term.rows }, (_, row) =>
        buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '');
      return readPromptDraft(rows, term.cols);
    };
    // Called after the dialog closes: replace the input line, never submit.
    insertPromptRef.current = (text) => {
      if (!clearInputRef.current?.()) return false;
      try {
        paste(text, null);
        return true;
      } catch {
        return false;
      }
    };
    improveApiRef.current = async (draft) => (await pasteApi.improvePrompt(draft)).prompt;

    // Bridge-based paste for the right-click path only (a context-menu paste
    // fires no native `paste` event, so xterm won't handle it). This path is
    // text-only; the keyboard path does NOT use it — see onPaste.
    const pasteFromClipboard = async (operation: number | null) => {
      const ownsInput = captureInput();
      if (!ownsInput()) return;
      const text = await readClipboard();
      if (ownsInput() && text) {
        pasteText(text, operation, ownsInput);
      } else if (!ownsInput()) {
        observeInput('context-menu', { operation, outcome: 'ownership-lost' });
      }
      // Deliberately TEXT-only. A right-click carries no paste intent for a
      // binary image, so silently attaching whatever bitmap happens to sit on
      // the clipboard (as a temp-file path) would splice that path into text the
      // user is composing. Image/file attach stays on the explicit Ctrl/Cmd+V
      // paste path (`onPaste`), which the user invokes on purpose.
    };

    // Terminal clipboard shortcuts. Ctrl/Cmd+C copies when there is a
    // selection (otherwise it must fall through as SIGINT); Ctrl/Cmd+V pastes.
    // The explicit Shift variants always copy/paste, matching common terminals.
    term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
      if (e.type !== 'keydown') {
        return true;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (pendingTextPaste) {
        if (e.key === 'Escape' || (mod && e.key.toLowerCase() === 'c' && !e.shiftKey && !term.hasSelection())) {
          cancelTextPaste('Text paste cancelled. Nothing was inserted; any saved file is retained.');
          e.preventDefault();
          return false;
        } else if (!(mod && e.key.toLowerCase() === 'c')) {
          e.preventDefault();
          return false;
        }
      }
      if (e.key === 'Enter' && !e.isComposing) observeInput('submit-key', {
        operation: inputTrace.operation(e), trusted: e.isTrusted,
      });
      if (!mod) {
        return true;
      }
      const key = e.key.toLowerCase();

      if (key === 'c') {
        if (term.hasSelection()) {
          e.preventDefault();
          writeClipboard(term.getSelection());
          return false;
        }
        // No selection: swallow the explicit Ctrl+Shift+C, let plain Ctrl+C
        // through so it still sends an interrupt to the running process.
        return !e.shiftKey;
      }

      if (key === 'v') {
        observeInput('paste-key', { operation: inputTrace.operation(e), trusted: e.isTrusted, composing: e.isComposing });
        // Only block xterm from emitting a literal ^V (0x16). Do NOT paste here:
        // returning false makes xterm ignore the key WITHOUT calling
        // preventDefault, so the browser still fires a native `paste` event —
        // which our capture-phase `onPaste` listener owns and handles once.
        return false;
      }

      return true;
    });

    // We OWN the paste completely. This capture-phase listener sits on the host
    // (an ancestor of xterm's element/textarea), so it runs first and can shut
    // down every other paste path:
    //   - `preventDefault()` stops the browser's default action, which would
    //     otherwise insert the pasted text into xterm's hidden textarea; xterm's
    //     input handler then re-sends it — the source of the double paste. Note
    //     xterm 5.5.0's own `handlePasteEvent` only calls `stopPropagation()`,
    //     NOT `preventDefault()`, so it does not prevent this on its own.
    //   - `stopImmediatePropagation()` prevents the event from ever reaching
    //     xterm's own `paste` listeners (bound to both textarea and element), so
    //     xterm never pastes a second time either.
    // We then paste exactly once: the text directly, or a shell-ready path from
    // the native bridge for an image/copied file with no text.
    const onPaste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const data = event.clipboardData;
      const text = data?.getData('text/plain') ?? '';
      const operation = inputTrace.operation(event);
      const hasImageOrFile =
        !!data &&
        ((data.files?.length ?? 0) > 0 ||
          Array.from(data.items ?? []).some((it) => it.kind === 'file'));
      // JS-dispatched events are not native clipboard evidence. Browser/menu
      // editing events may be trusted; the menu must not create a second path.
      if (!event.isTrusted) {
        observeInput('paste-event', { operation, trusted: false, outcome: 'untrusted' },
          text.length <= INLINE_PASTE_BYTES ? text : '');
        return;
      }
      if (!pasteGuard.shouldPaste(event)) {
        observeInput('paste-event', { operation, trusted: true, outcome: 'duplicate-event' },
          text.length <= INLINE_PASTE_BYTES ? text : '');
        return;
      }
      const ownsInput = captureInput();
      observeInput('paste-event', { operation, trusted: true, outcome: ownsInput() ? 'accepted' : 'ownership-lost' },
        text.length <= INLINE_PASTE_BYTES ? text : '');
      if (!ownsInput()) return;
      if (text) {
        pasteText(text, operation, ownsInput);
        return;
      }
      if (hasImageOrFile) {
        setAttachmentError(null);
        void readClipboardAttachment(sessionId).then((result) => {
          if (!ownsInput()) {
            observeInput('paste-event', { operation, outcome: 'ownership-lost' });
            return;
          }
          if (!result || result.status === 'error' || result.status === 'none') {
            setAttachmentError(attachmentFailureMessage(result?.status === 'error' ? result.error : 'attachment-unavailable'));
            return;
          }
          let text: string;
          try {
            if (result.source === 'clipboard-image' && result.sessionId !== sessionId) throw new Error('Session changed');
            text = attachmentPasteText(result, hostIsWindows());
          } catch {
            setAttachmentError(attachmentFailureMessage('invalid-response'));
            return;
          }
          try {
            paste(text, operation);
          } catch {
            setAttachmentError('Attachment delivery is unconfirmed. Check the terminal before retrying; input was not replayed.');
          }
        });
      }
    };
    host.addEventListener('paste', onPaste, { capture: true });
    const onInputEvent = (event: Event) => {
      observeInput(event.type as TerminalInputSource, {
        operation: inputTrace.operation(event), trusted: event.isTrusted,
        composing: event instanceof InputEvent && event.isComposing,
        fromPaste: event instanceof InputEvent && event.inputType === 'insertFromPaste',
      }, event instanceof InputEvent || event instanceof CompositionEvent ? event.data ?? '' : '');
    };
    const inputEventTypes = ['beforeinput', 'input', 'compositionstart', 'compositionend'] as const;
    for (const type of inputEventTypes) host.addEventListener(type, onInputEvent, { capture: true });
    const onCopy = (event: ClipboardEvent) => {
      if (!term.hasSelection()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const selection = term.getSelection();
      // Filling the event's own clipboard data is synchronous and needs no focus
      // or permission, so a native Copy cannot lose a race with focus changes.
      try {
        if (event.clipboardData) {
          event.clipboardData.setData('text/plain', toClipboardText(selection, hostIsWindows()));
          setCopyError(null);
          return;
        }
      } catch {
        /* fall through to the explicit bridge, which reports its own failure */
      }
      void writeClipboard(selection);
    };
    host.addEventListener('copy', onCopy, { capture: true });

    // Right-click acts as copy-when-selected / paste-otherwise, the familiar
    // Windows-terminal convention, so text can be copied without a shortcut.
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      const operation = inputTrace.operation(event);
      observeInput('context-menu', { operation, trusted: event.isTrusted });
      if (term.hasSelection()) {
        const selection = term.getSelection();
        const ownsInput = captureInput();
        void writeClipboard(selection).then((result) => {
          if (result.ok && ownsInput() && term.getSelection() === selection) term.clearSelection();
        });
      } else {
        void pasteFromClipboard(operation);
      }
    };
    host.addEventListener('contextmenu', onContextMenu);

    // The terminal can silently lose DOM focus (clicking the sidebar/another
    // panel, or the OS window losing then regaining focus). An unfocused
    // terminal swallows keystrokes and can look hung, so aggressively refocus:
    // any pointer press inside the host, and whenever the window regains focus.
    const refocus = () => {
      flushPendingFit();
      focusTerminal(true);
      // Occlusion, sleep/resume or a display change can leave the GPU canvas
      // stale without changing CSS size, so nothing else would repaint it.
      refreshViewport();
      reassertSize();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        repaintViewport();
        reassertSize();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    // Keep the CLI drawing at the width of the console in use. Another console on
    // the same session (a pop-out window) can resize the PTY; a CLI wider than
    // this console wraps every row, leaving its scrollbar mid-console when the
    // user scrolls. Re-send this console's size on interaction, throttled; the
    // server ignores an unchanged size. Capture phase sends it before xterm turns
    // a scroll into keys, so the CLI redraws at the right width first.
    let lastReassert = Number.NEGATIVE_INFINITY;
    function reassertSize() {
      const now = Date.now();
      if (now - lastReassert < GEOMETRY_REASSERT_MS) return;
      lastReassert = now;
      delivery.reassertGeometry();
    }
    const interactionTypes = ['wheel', 'keydown'] as const;
    for (const type of interactionTypes) host.addEventListener(type, reassertSize, { capture: true, passive: true });
    let refocusTimer: number | undefined;
    const onHostMouseDown = () => {
      // Start of a fresh interaction: reset the copy-on-select capture so a
      // plain click (no drag) never copies and never clobbers the clipboard.
      selectedDuringDrag = false;
      lastSelection = '';
      dragActive = true;
      reassertSize();
      // Defer so xterm's own selection/focus handling runs first.
      cancelTrackedTimeout(refocusTimer);
      refocusTimer = scheduleTimeout(() => {
        refocusTimer = undefined;
        focusTerminal(false);
      }, 0);
    };
    host.addEventListener('mousedown', onHostMouseDown);
    // Ctrl/Cmd+Click opens what is under the pointer: web links in the browser,
    // file paths in the IDE beside this console. Handled in the capture phase
    // because a CLI with mouse tracking on would otherwise receive the click.
    const onLinkClick = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return;
      const screen = host.querySelector('.xterm-screen');
      if (!screen) return;
      const rect = screen.getBoundingClientRect();
      const col = Math.floor((event.clientX - rect.left) / (rect.width / term.cols));
      const row = Math.floor((event.clientY - rect.top) / (rect.height / term.rows));
      if (col < 0 || row < 0 || col >= term.cols || row >= term.rows) return;
      const buffer = term.buffer.active;
      const clicked = buffer.viewportY + row;
      let first = clicked;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
      let text = '';
      for (let index = first; ; index += 1) {
        const line = buffer.getLine(index);
        if (!line) break;
        text += line.translateToString(false);
        if (!buffer.getLine(index + 1)?.isWrapped) break;
      }
      const link = consoleLinkAt(text, (clicked - first) * term.cols + col);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      if (link.kind === 'url') {
        openExternal(link.target);
        return;
      }
      void openConsoleFile(pasteApi, sessionId, link.target).catch((error: unknown) => {
        failActivity(`Could not open ${link.target}: ${error instanceof Error ? error.message : String(error)}`);
      });
    };
    host.addEventListener('mousedown', onLinkClick, { capture: true });
    // Copy-on-select fires exactly once, at the END of a drag that actually
    // selected text — using the cached selection so it survives the TUI's
    // mid-drag re-render. A click with no drag selects nothing and copies
    // nothing, so the user's existing clipboard is left untouched. The listener
    // lives on `window` (not the host) so a drag that ends OUTSIDE the terminal
    // — e.g. selecting down to the last line and releasing past its edge, a very
    // common gesture — still copies instead of silently dropping the selection.
    const onDocumentMouseUp = () => {
      if (!dragActive) {
        return;
      }
      dragActive = false;
      if (selectedDuringDrag && lastSelection) {
        writeClipboard(lastSelection);
      }
      flushPendingFit();
    };
    window.addEventListener('mouseup', onDocumentMouseUp);
    window.addEventListener('focus', refocus);

    let renderedOutput = false;
    const connect = () => {
      setWorktreeSelection(null);
      window.clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      healthMonitor = createTerminalHealth(Date.now);
      setHealth(null);
      ws = new WebSocket(buildTerminalWsUrl(base, sessionId, window.location));
      setStartupDetail('');
      handshakeTimer = window.setTimeout(() => {
        invalidateClipboardRead();
        invalidateFocusToken();
        cancelReplayBarrier();
        setStartupDetail('The backend did not acknowledge the terminal connection within 30 seconds. Retrying automatically.');
        ws.close(HANDSHAKE_TIMEOUT_CLOSE, 'Terminal handshake timed out');
      }, 30_000);
      ws.onopen = () => {
        requestFit();
      };
      ws.onmessage = (event) => {
        const message = decodeServerMessage(String(event.data));
        if (!message) {
          invalidateClipboardRead();
          invalidateFocusToken();
          cancelReplayBarrier();
          delivery.disconnect(false);
          ws.close(4400, 'Incompatible terminal protocol');
          return;
        }
        healthMonitor.receive(message);
        if (message.type === 'worktree-selection') {
          const socket = ws;
          const generation = terminalGeneration;
          setWorktreeSelection({
            choices: message.choices,
            respond: (choiceId) => {
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(encodeClientMessage({ type: 'worktree-selection', generation, requestId: message.requestId, choiceId }));
              }
              setWorktreeSelection(null);
            },
          });
        }
        if (message.type === 'checkout-recovery') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeClientMessage({ type: 'checkout-recovery', generation: terminalGeneration, requestId: message.requestId, approved: false }));
          }
        }
        if (message.type === 'state') {
          if (message.state === 'failed' || message.state === 'closed' || message.state === 'ready') setWorktreeSelection(null);
          window.clearTimeout(handshakeTimer);
          setHealth(healthMonitor.snapshot());
          setStartupDetail(message.detail ?? '');
          if (
            (terminalGeneration !== 0 && terminalGeneration !== message.generation) ||
            message.state === 'reconnecting' ||
            message.state === 'failed'
          ) {
            invalidateClipboardRead();
            invalidateFocusToken();
            cancelReplayBarrier();
          }
          if (message.state === 'closed') {
            sessionClosed = true;
            invalidateClipboardRead();
            invalidateFocusToken();
          }
          terminalGeneration = message.generation;
          observeInput('generation');
          syncFocusToken();
        }
        delivery.receive(message);
        if (message.type === 'ack') observeInput('input-ack', { sequence: message.seq });
        if (message.type === 'state' && message.state === 'closed') {
          sealReplayBarrier();
        }
        if (message.type === 'state' && (message.state === 'ready' || message.state === 'awaiting-input')) {
          reconnects = 0;
          if (replayAwaitingTerminalSettle) {
            sealReplayBarrier();
          } else {
            requestFit();
          }
        }
        if (message.type === 'output') {
          if (!renderedOutput) setHasOutput(true);
          renderedOutput = true;
          const onWritten = trackReplayWrite();
          if (onWritten) {
            term.write(message.data, onWritten);
          } else {
            term.write(message.data);
          }
        } else if (message.type === 'resize' && message.phase === 'boundary') {
          // A later size change inside the same replay. xterm parses queued
          // writes asynchronously, so resize only after everything before this
          // point has been parsed at the previous size; later writes queue behind it.
          const onWritten = trackReplayWrite();
          term.write('', () => {
            if (disposed) return;
            if (message.cols > 0 && message.rows > 0) {
              try {
                resizeWithoutReflow(term, () => term.resize(message.cols, message.rows));
              } catch {
                /* xterm may reject before layout; the fit burst still recovers */
              }
            }
            onWritten?.();
          });
        } else if (message.type === 'resize') {
          // Replay uses the capture grid, then the existing fit path restores
          // the pane dimensions after the retained output has been written.
          // The server sends this once per attach, immediately before it replays
          // the retained stream. On a reconnect the old screen is still in xterm;
          // replaying cursor-addressed frames over it duplicates rows and leaves
          // stale cells, so start the replay from a clean terminal.
          if (renderedOutput) {
            term.reset();
            renderedOutput = false;
          }
          beginReplayBarrier();
          if (message.cols > 0 && message.rows > 0) {
            try {
              resizeWithoutReflow(term, () => term.resize(message.cols, message.rows));
            } catch {
              /* xterm may reject before layout; the fit burst still recovers */
            }
          }
        } else if (message.type === 'exit') {
          invalidateClipboardRead();
          observeInput('terminal-exit');
          invalidateFocusToken();
          const footer = `\r\n\x1b[90m[session ended${
            message.code === null ? '' : ` · exit ${message.code}`
          }]\x1b[0m\r\n`;
          // xterm processes writes FIFO: this finite fence also covers any
          // replay or live output already queued before the exit footer.
          beginReplayBarrier();
          // A just-begun, unsealed barrier always tracks the write.
          term.write(footer, trackReplayWrite()!);
          sealReplayBarrier();
          onExitRef.current?.(message.code);
        }
      };
      ws.onerror = () => {
        invalidateClipboardRead();
        invalidateFocusToken();
        cancelReplayBarrier();
        setConnectionStatus((previous) => ({
          ...previous,
          notice: 'Terminal connection failed; waiting for reconnect.',
        }));
      };
      ws.onclose = (event) => {
        setWorktreeSelection(null);
        window.clearTimeout(handshakeTimer);
        if (disposed) return;
        invalidateClipboardRead();
        observeInput('socket-close');
        invalidateFocusToken();
        cancelReplayBarrier();
        const retry = !sessionClosed && shouldReconnect(event.code);
        delivery.disconnect(retry);
        if (retry) reconnectTimer = window.setTimeout(connect, reconnectDelay(reconnects++));
      };
    };
    connect();
    // A dropped console reattaches as soon as the window is visible again or the
    // network returns, instead of waiting out its backoff.
    const reconnectNow = () => {
      if (disposed || reconnectTimer === undefined || document.visibilityState === 'hidden') return;
      connect();
    };
    window.addEventListener('online', reconnectNow);
    document.addEventListener('visibilitychange', reconnectNow);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => applyFitSettled())
        : null;
    observer?.observe(host);
    window.addEventListener('resize', applyFitSettled);
    // A monitor/DPI change can leave the CSS dimensions unchanged. Re-arm the
    // resolution query each time so repeated display moves repaint the atlas.
    let resolutionQuery: MediaQueryList | undefined;
    const watchResolution = () => {
      if (typeof window.matchMedia !== 'function') return;
      resolutionQuery?.removeEventListener('change', onResolutionChange);
      resolutionQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolutionQuery.addEventListener('change', onResolutionChange);
    };
    const onResolutionChange = () => {
      watchResolution();
      applyFitSettled();
    };
    watchResolution();

    return () => {
      clipboardMounted = false;
      disposed = true;
      cancelTextPasteRef.current = null;
      window.clearInterval(healthTimer);
      sendEscapeRef.current = null;
      clearInputRef.current = null;
      readDraftRef.current = null;
      insertPromptRef.current = null;
      improveApiRef.current = null;
      window.clearTimeout(reconnectTimer);
      window.removeEventListener('online', reconnectNow);
      document.removeEventListener('visibilitychange', reconnectNow);
      window.clearTimeout(handshakeTimer);
      window.clearTimeout(webglRetryTimer);
      invalidateClipboardRead();
      invalidateFocusToken();
      cancelReplayBarrier();
      cancelTrackedTimeout(refocusTimer);
      cancelTrackedTimeout(settleTimer);
      host.removeEventListener('focusout', onClipboardFocusOut);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', applyFitSettled);
      resolutionQuery?.removeEventListener('change', onResolutionChange);
      window.removeEventListener('focus', refocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const type of interactionTypes) host.removeEventListener(type, reassertSize, { capture: true });
      window.removeEventListener('mouseup', onDocumentMouseUp);
      host.removeEventListener('mousedown', onHostMouseDown);
      host.removeEventListener('mousedown', onLinkClick, { capture: true });
      host.removeEventListener('contextmenu', onContextMenu);
      host.removeEventListener('paste', onPaste, { capture: true });
      for (const type of inputEventTypes) host.removeEventListener(type, onInputEvent, { capture: true });
      host.removeEventListener('copy', onCopy, { capture: true });
      observer?.disconnect();
      fonts?.removeEventListener('loadingdone', onFontsLoaded);
      for (const id of rafIds) {
        cancelAnimationFrame(id);
      }
      for (const id of timeoutIds) {
        window.clearTimeout(id);
      }
      timeoutIds.clear();
      dataSub.dispose();
      selectionSub.dispose();
      scrollSub.dispose();
      renderSub.dispose();
      termResizeSub.dispose();
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      webgl?.dispose();
      webLinks.dispose();
      term.dispose();
      termRef.current = null;
      appearanceFitRef.current = null;
      repaintRef.current = null;
      delete host.dataset.focusOwner;
      delete host.dataset.focusToken;
    };
  }, [sessionId, connectionAttempt, inputTrace]);

  return <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
    <TerminalPermissions sessionId={sessionId} onChanged={() => undefined} />
    {worktreeSelection && <Modal title="Choose a task worktree" onClose={() => worktreeSelection.respond(null)} size="md">
      <p>This feature has multiple task checkouts. Choose one for this session. The choice is saved for future reconnects.</p>
      {worktreeSelection.choices.map((choice) => <p key={choice.id}>
        <Button variant="secondary" onClick={() => worktreeSelection.respond(choice.id)}>{choice.ref}</Button>
        <br /><code>{choice.checkoutPath}</code>
      </p>)}
      <div className="modal-actions">
        <Button variant="secondary" onClick={() => worktreeSelection.respond(null)}>Cancel launch</Button>
      </div>
    </Modal>}
    {!statusHidden && <div role="status" aria-live="polite" className="terminal-status" style={{ flexShrink: 0, fontSize: 12 }}>
      {preparing && <span style={{ marginRight: 6, display: 'inline-flex', verticalAlign: 'middle' }}><LoadingGlyph size={13} /></span>}
      {startupDetail || (connectionStatus.state === 'ready' && health
        ? health.connection === 'unresponsive' ? 'Backend heartbeat missing'
          : (health.pendingInputSeconds ?? 0) >= 10 ? `Input delivery unconfirmed for ${health.pendingInputSeconds}s`
          : health.quiet ? `No terminal output for ${health.outputAgeSeconds}s`
          : health.connection === 'live' ? (
            <span
              className="terminal-live-badge"
              role="img"
              aria-label="Terminal connection live"
              title="Terminal connection live"
            >
              <span className="terminal-live-dot" aria-hidden="true" />
              <ActivityIcon size={13} />
            </span>
          ) : 'Terminal connected'
        : `Terminal: ${connectionStatus.state}`)}
      {preparing && <span aria-hidden="true"> · {startupSeconds}s</span>}
      {connectionStatus.notice && <span> — {connectionStatus.notice}</span>}
      {(connectionStatus.state === 'failed' || connectionStatus.state === 'closed') &&
        <button onClick={() => setConnectionAttempt((value) => value + 1)}>Reconnect (input is not replayed)</button>}
      {connectionStatus.state === 'ready' &&
        <button type="button" className="terminal-diagnostics-toggle" aria-label="Session diagnostics" title="Session diagnostics" aria-expanded={diagnosticsShown || healthProblem} onClick={() => {
          setShowDiagnostics(!diagnosticsShown);
          if (diagnosticsShown) onCloseDiagnostics?.();
        }}><ActivityIcon size={14} /></button>}
    </div>}
    {connectionStatus.state === 'ready' && health && (diagnosticsShown || healthProblem) &&
      <section className="terminal-diagnostics" aria-label="Session diagnostics">
        <dl>
          <dt>Backend connection</dt><dd>{health.connection === 'live'
            ? `Responding; heartbeat ${health.heartbeatAgeSeconds}s ago`
            : health.connection === 'unresponsive' ? 'No heartbeat reply within 20s. The connection or backend may be unavailable.'
            : health.connection === 'unsupported' ? 'Heartbeat unavailable on this backend; connection health is unconfirmed.'
            : 'Checking connection...'}</dd>
          <dt>Terminal output</dt><dd>{health.outputAgeSeconds}s since the last output, or since attaching if none arrived. Redraws and spinners do not prove model progress.</dd>
          <dt>Input delivery</dt><dd>{health.pendingInputSeconds !== null
            ? `Waiting ${health.pendingInputSeconds}s for the CLI input-write acknowledgement. Do not submit again; it may already have executed.`
            : health.inputAgeSeconds === null ? 'No input sent from this view.'
            : `Last input sent ${health.inputAgeSeconds}s ago; terminal write acknowledged, not command completion.`}</dd>
          <dt>Provider progress</dt><dd>The CLI does not report structured progress to this connection. It may be thinking, waiting for a tool or permission, idle, or stalled. The IDE cannot confirm which from a spinner alone.</dd>
        </dl>
        <p>Check the CLI for a question or error. If it remains stuck, send Esc to request an interrupt. Reconnecting only reattaches to an existing live CLI; input is never replayed. CPU/RAM pressure can be checked in App resources.</p>
        <div className="terminal-diagnostics-actions">
          <button disabled={health.connection !== 'live' || health.pendingInputSeconds !== null} onClick={() => sendEscapeRef.current?.()}>Send Esc to CLI</button>
          <button onClick={() => setConnectionAttempt((value) => value + 1)}>Reconnect terminal</button>
        </div>
        <label>
          <input type="checkbox" checked={traceEnabled} onChange={(event) => {
            const enabled = event.target.checked;
            inputTrace.setEnabled(enabled);
            setTraceEnabled(enabled);
            setInputRecords([]);
          }} /> Record terminal input metadata (opt-in)
        </label>
        {traceEnabled && <>
          <p>Last 128 events, in memory only. No clipboard text, prompts, paths or content hashes.
            Disable to erase. Operation IDs identify handler events, not physical gestures.
            Buffered transport frames may have no operation ID.</p>
          <pre aria-label="Terminal input metadata" style={{ maxHeight: 160, overflow: 'auto' }}>{JSON.stringify(inputRecords, null, 2)}</pre>
        </>}
      </section>}
    {savingTextPaste && <div role="status" aria-live="polite" style={{ flexShrink: 0, fontSize: 12 }}>
      <LoadingGlyph size={13} /> Saving pasted text as a file. Terminal input is paused.
      <button type="button" onClick={() => cancelTextPasteRef.current?.()}>Cancel text paste</button>
    </div>}
    {textPasteNotice && <div role="status" aria-live="polite" style={{ flexShrink: 0, fontSize: 12 }}>{textPasteNotice}</div>}
    {attachmentError && <div role="alert" style={{ flexShrink: 0, fontSize: 12 }}>{attachmentError}</div>}
    {copyError && <div role="alert" style={{ flexShrink: 0, fontSize: 12 }}>{copyError}</div>}
    <div className="terminal-viewport" style={{ background: schemeBackground }}>
      <div className="terminal-host" style={{ position: 'relative', inset: 'auto', flex: 1, minHeight: 0, background: schemeBackground }} ref={hostRef} />
      {preparing && !hasOutput && !worktreeSelection && <div className="terminal-startup-overlay" aria-hidden="true">
        <BrandedLoader compact
          title={connectionStatus.state === 'bootstrapping' ? 'Launching CLI' : connectionStatus.state === 'reconnecting' ? 'Re-attaching console' : 'Opening console'}
          hints={['Connecting to the session host', 'The CLI prompt appears here as soon as it starts', 'Questions from the CLI show here; answer them to continue']} />
      </div>}
      <Button variant="ghost" className="terminal-clear-input" ariaLabel="Clear input line"
        title="Clear the current input line (Ctrl+A, Ctrl+K). Use at the CLI prompt; does not submit or interrupt."
        disabled={connectionStatus.state !== 'ready' || savingTextPaste}
        onClick={() => {
          if (!clearInputRef.current?.()) setAttachmentError('Clear input was not sent. Wait for the terminal to be ready and retry explicitly.');
        }}><TrashIcon size={13} /></Button>
      <Button variant="ghost" className="terminal-improve-input" ariaLabel="Improve prompt"
        title="Improve the prompt you are typing with AI. You review it before it replaces the input line; nothing is submitted."
        disabled={connectionStatus.state !== 'ready' || savingTextPaste}
        onClick={() => setImproveDraft(readDraftRef.current!())}><AiIcon size={13} /></Button>
    </div>
    {improveDraft !== null && <PromptImproveDialog initialDraft={improveDraft}
      improve={(draft) => improveApiRef.current!(draft)}
      onInsert={(text) => { pendingInsertRef.current = text; return true; }}
      onClose={() => setImproveDraft(null)} />}
  </div>;
}
