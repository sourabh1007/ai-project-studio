/**
 * The single source of truth for the Electron preload bridge (`window.desktop`,
 * see desktop/preload.cjs).
 *
 * Six call sites used to each declare their own private view of this object,
 * and several declared methods as *required*. That was never true: the bridge
 * is absent entirely in a browser, and an installed shell only exposes what its
 * own preload happened to ship. A required declaration turns a missing method
 * into an unchecked call and a runtime TypeError deep inside a render.
 *
 * So every capability here is optional, on purpose. Call sites must probe
 * before calling, and the compiler now enforces that.
 */

import type { ClipboardAttachmentResult, ClipboardResult } from './clipboard.js';
import type { ResolvedTheme } from './theme.js';
import type { UpdateSnapshot } from './update-state.js';

export interface RetainedImage {
  id: string;
  name: string;
  bytes: number;
  createdAt: string;
}

export interface RetainedImagesSnapshot {
  status: 'ready';
  items: RetainedImage[];
  totalBytes: number;
  limits: { files: number; totalBytes: number; fileBytes: number };
}

export interface AttachmentsBridge {
  list(): Promise<RetainedImagesSnapshot | { status: 'error'; error: string }>;
  remove(request: { ids: string[] }): Promise<
    | { status: 'deleted'; deleted: number }
    | { status: 'cancelled' }
    | { status: 'error'; error: string; deleted?: number }
  >;
}

export interface DesktopUpdatesBridge {
  getState?(): Promise<UpdateSnapshot>;
  check?(): Promise<UpdateSnapshot | void>;
  download?(): Promise<UpdateSnapshot | void>;
  install?(): Promise<boolean>;
  onEvent?(cb: (type: string, payload?: UpdateSnapshot) => void): () => void;
}

interface PopoutTabRequest {
  tab: unknown;
  label?: string;
}

export interface DesktopWindowsBridge {
  popOut?(request: PopoutTabRequest): Promise<boolean>;
  popIn?(): Promise<boolean>;
  onReturn?(cb: (payload: { tab: unknown; label?: string }) => void): () => void;
}

export interface OsNotificationRequest {
  id: string;
  title: string;
  body: string;
  critical: boolean;
  /** The shell skips the notification while its window is focused. */
  onlyWhenBackground: boolean;
}

export interface DesktopNotificationsBridge {
  show?(request: OsNotificationRequest): Promise<{ shown: boolean; reason?: string }>;
  setBadgeCount?(count: number): void;
  requestAttention?(request: { critical: boolean }): void;
  /** A fraction in [0, 1], or null to clear. */
  setProgress?(value: number | null): void;
  /** Fires when the user clicks a native notification (the window is already focused). */
  onActivate?(cb: (payload: { id: string }) => void): () => void;
}

export interface DesktopBridge {
  ready?(): void;
  onLifecycleState?(callback: (state: 'closing' | 'running') => void): () => void;
  /** Synchronous: the preload answers from the launch snapshot without IPC. */
  getAppearance?(): { values: Record<string, string>; error: string | null };
  /** Resolves once the main process has written the value durably (debounced). */
  saveAppearance?(key: string, value: string): Promise<{ saved: boolean; error: string | null }> | { saved: boolean; error: string | null };
  onAppearanceChanged?(callback: (key: string, value: string) => void): () => void;
  clearHttpCache?(): Promise<{
    status: 'completed' | 'failed' | 'unavailable';
    scope: 'electron-http-cache';
    completedAt: number;
    error: string | null;
  }>;
  setTheme?(mode: ResolvedTheme): void;
  /** Native page zoom for this window (0.5–2; the UI offers 0.9–1.5). */
  setZoomFactor?(factor: number): void;
  /** View-menu zoom commands; returns an unsubscribe function. */
  onZoomCommand?(callback: (command: 'in' | 'out' | 'reset') => void): () => void;
  revealFile?(path: string): void;
  openExternal?(url: string): void;
  copyText?(text: string): Promise<ClipboardResult>;
  clearClipboard?(): Promise<ClipboardResult>;
  runClipboardSmoke?(): Promise<unknown>;
  readText?(): Promise<string>;
  readImage?(request: { sessionId: string }): Promise<ClipboardAttachmentResult>;
  relaunch?(): Promise<boolean>;
  /** Ends every app-owned process after a native confirmation, then relaunches. */
  forceRestart?(): Promise<boolean>;
  forceQuit?(): Promise<boolean>;
  chooseDirectory?(options?: {
    title?: string;
    defaultPath?: string;
  }): Promise<string | null>;
  onBackendUnavailable?(
    cb: (detail: { reason?: string; stderrTail?: string }) => void,
  ): () => void;
  getVersion?(): Promise<string>;
  backendDiagnostics?(): Promise<unknown>;
  openDocs?(): void;
  attachments?: AttachmentsBridge;
  notifications?: DesktopNotificationsBridge;
  updates?: DesktopUpdatesBridge;
  windows?: DesktopWindowsBridge;
}

/**
 * Every capability this UI knows how to use, grouped by the namespace that
 * carries it. A contract test compares this against what preload.cjs actually
 * exposes, in both directions, so the two can never drift apart silently.
 */
export const DESKTOP_BRIDGE_CAPABILITIES = {
  root: [
    'attachments', 'backendDiagnostics', 'chooseDirectory', 'clearClipboard', 'clearHttpCache', 'copyText',
    'forceQuit', 'forceRestart',
    'getAppearance', 'getVersion', 'notifications',
    'onAppearanceChanged', 'onBackendUnavailable', 'onLifecycleState', 'onZoomCommand',
    'openDocs', 'openExternal', 'readImage', 'readText', 'ready', 'relaunch', 'revealFile',
    'runClipboardSmoke', 'saveAppearance', 'setTheme', 'setZoomFactor', 'updates', 'windows',
  ],
  attachments: ['list', 'remove'],
  notifications: ['onActivate', 'requestAttention', 'setBadgeCount', 'setProgress', 'show'],
  updates: ['check', 'download', 'getState', 'install', 'onEvent'],
  windows: ['onReturn', 'popIn', 'popOut'],
} as const;

/** The namespaces above that are objects of methods rather than methods. */
export const DESKTOP_BRIDGE_NAMESPACES = ['attachments', 'notifications', 'updates', 'windows'] as const;

function bridgeObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The live bridge, or undefined when running outside the desktop shell.
 * Never assume a property on the result exists.
 */
export function desktopBridge(): DesktopBridge | undefined {
  return bridgeObject((globalThis as { desktop?: unknown }).desktop) as
    | DesktopBridge
    | undefined;
}

/** The updates namespace, present only when this shell ships auto-update. */
export function desktopUpdatesBridge(): DesktopUpdatesBridge | undefined {
  return bridgeObject(desktopBridge()?.updates) as
    | DesktopUpdatesBridge
    | undefined;
}

/**
 * Which declared capabilities the given bridge does not provide, as dotted
 * names. An empty list means the shell satisfies everything this UI may call.
 * A missing namespace is reported as the namespace itself rather than as each
 * of its members, because the whole feature is simply absent.
 */
export function missingDesktopCapabilities(bridge: unknown): string[] {
  const root = bridgeObject(bridge);
  if (!root) return [...DESKTOP_BRIDGE_CAPABILITIES.root];
  const missing: string[] = [];
  for (const name of DESKTOP_BRIDGE_CAPABILITIES.root) {
    const value = root[name];
    const isNamespace = (DESKTOP_BRIDGE_NAMESPACES as readonly string[]).includes(name);
    const present = isNamespace ? bridgeObject(value) !== undefined : typeof value === 'function';
    if (!present) {
      missing.push(name);
      continue;
    }
    if (!isNamespace) continue;
    const members = DESKTOP_BRIDGE_CAPABILITIES[name as typeof DESKTOP_BRIDGE_NAMESPACES[number]];
    const namespace = bridgeObject(value) as Record<string, unknown>;
    for (const member of members) {
      if (typeof namespace[member] !== 'function') missing.push(`${name}.${member}`);
    }
  }
  return missing;
}
