import { useEffect, useSyncExternalStore } from 'react';
import {
  parseServerEvent,
  MAX_LIVE_EVENT_CHARACTERS,
  type LiveState,
} from '../lib/stream.js';
import { resolveApiBase } from '../lib/api-base.js';
import { failActivity } from '../lib/activity.js';
import { IDE_COMMAND_EVENT, parseIdeCommand } from '../lib/ide-commands.js';
import { acquireUsageStream } from '../lib/usage-stream-source.js';
import { liveStore } from '../lib/live-store.js';

const STREAM_EVENT_NAMES = [
  'session.started',
  'session.ended',
  'session.updated',
  'session.file',
  'session.notice',
  'usage.recorded',
  'meta.usage.updated',
  'repository.context.updated',
  'context.status',
  'automation.updated',
  'automation.removed',
  'subagent.updated',
  'review.board.activity',
  'pr.review.updated',
] as const;

let connection: { users: number; close: () => void } | null = null;

function openConnection(): () => void {
  const base = resolveApiBase(window.__CW_API_BASE__, import.meta.env.VITE_API_BASE);
  const lease = acquireUsageStream(`${base}/stream?output=0`);
  const { source } = lease;
  const dispatch = liveStore.dispatch;
  const interrupted = () => dispatch({ type: 'stream.interrupted' });
  const reconnected = () => dispatch({ type: 'stream.reconnected' });
  source.addEventListener('error', interrupted);
  source.addEventListener('open', reconnected);
  const handlers = STREAM_EVENT_NAMES.map((name) => {
    const handler = (raw: MessageEvent<string>) => {
      if (raw.data.length > MAX_LIVE_EVENT_CHARACTERS) {
        dispatch({ type: 'stream.truncated' });
        return;
      }
      const parsed = parseServerEvent(name, raw.data);
      if (!parsed) {
        return;
      }
      // A self-recovery failure surfaces on the status bar rather than the
      // live session state, so route error notices straight to the activity
      // store and skip the reducer.
      if (parsed.type === 'session.notice') {
        if (parsed.level === 'error') {
          failActivity(parsed.message);
        }
        return;
      }
      dispatch(parsed);
    };
    source.addEventListener(name, handler as EventListener);
    return { name, handler };
  });
  // Console commands are executed by the IDE command host, not the live-state reducer.
  const onIdeCommand = (raw: MessageEvent<string>) => {
    const command = parseIdeCommand(raw.data);
    if (command) window.dispatchEvent(new CustomEvent(IDE_COMMAND_EVENT, { detail: command }));
  };
  source.addEventListener('ide.command', onIdeCommand as EventListener);
  return () => {
    source.removeEventListener('ide.command', onIdeCommand as EventListener);
    source.removeEventListener('error', interrupted);
    source.removeEventListener('open', reconnected);
    for (const { name, handler } of handlers) {
      source.removeEventListener(name, handler as EventListener);
    }
    lease.release();
    // The next connection starts from a clean slate, as a fresh page load does.
    liveStore.reset();
  };
}

/**
 * Feeds the window-wide live store from the backend SSE usage stream while at
 * least one caller holds the returned release. Terminal output uses its own
 * WebSocket. The base path is config-driven via VITE_API_BASE and defaults to
 * the Vite-proxied /api.
 */
export function connectLiveStream(): () => void {
  connection ??= { users: 0, close: openConnection() };
  const current = connection;
  current.users += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    current.users -= 1;
    if (current.users === 0) {
      connection = null;
      current.close();
    }
  };
}

/** Keeps the live stream connected without subscribing the caller to updates. */
export function useLiveStreamConnection(): void {
  useEffect(() => connectLiveStream(), []);
}

/**
 * Connects the live stream and returns the whole reduced state, re-rendering on
 * every published batch. Prefer `useLiveStreamConnection` plus `useLiveSelector`.
 */
export function useUsageStream(): LiveState {
  useLiveStreamConnection();
  return useSyncExternalStore(liveStore.subscribe, liveStore.getState);
}
