import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectLiveStream, useUsageStream } from './use-usage-stream.js';
import { MAX_LIVE_EVENT_CHARACTERS, liveSignal } from '../lib/stream.js';
import { liveStore } from '../lib/live-store.js';

/** Delivers stream events and publishes the batch they form. */
const publish = (deliver: () => void) => act(() => { deliver(); liveStore.flush(); });

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, EventListener>();
  readonly close = vi.fn();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: EventListener): void {
    this.listeners.set(name, listener);
  }

  removeEventListener(name: string, listener: EventListener): void {
    if (this.listeners.get(name) === listener) {
      this.listeners.delete(name);
    }
  }

  emit(name: string, data: string): void {
    this.listeners.get(name)?.(new MessageEvent(name, { data }));
  }
}

describe('useUsageStream', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opts out of redundant output and does not accumulate frames from legacy servers', () => {
    const { result, unmount } = renderHook(() => useUsageStream());
    const source = FakeEventSource.instances[0];
    expect(source.url).toMatch(/\/stream\?output=0$/);
    expect(source.listeners.has('session.output')).toBe(false);
    const initial = result.current;
    publish(() => {
      for (let index = 0; index < 1000; index++) {
        source.emit('session.output', JSON.stringify({
          sessionId: `session-${index}`,
          event: { type: 'stdout', line: 'output'.repeat(100) },
        }));
      }
    });
    expect(result.current).toBe(initial);
    expect(result.current).not.toHaveProperty('outputBySession');
    publish(() => {
      source.emit('session.file', JSON.stringify({ sessionId: 's1' }));
    });
    expect(result.current.fileChangesBySession.s1).toBe(1);
    unmount();
    expect(source.listeners.size).toBe(0);
    expect(source.close).toHaveBeenCalledOnce();
  });

  it('reports stream gaps, refreshes the stats signal on reconnect and bounds legacy payload parsing', () => {
    const { result, unmount } = renderHook(() => useUsageStream());
    const source = FakeEventSource.instances[0];
    publish(() => source.emit('error', ''));
    expect(result.current.streamInterrupted).toBe(true);
    expect(result.current.usageHistoryTruncated).toBe(true);
    const revision = liveSignal(result.current);
    publish(() => source.emit('open', ''));
    expect(liveSignal(result.current)).toBe(revision + 1);
    // Reconnecting resynchronizes: the stale overlay is dropped and the view
    // stops reporting itself as degraded, rather than needing a page reload.
    expect(result.current.streamInterrupted).toBeUndefined();
    expect(result.current.usageHistoryTruncated).toBeUndefined();
    publish(() => source.emit('usage.recorded', 'x'.repeat(MAX_LIVE_EVENT_CHARACTERS + 1)));
    expect(result.current.liveCacheTruncated).toBe(true);
    expect(result.current.usageByKey).toEqual({});
    unmount();
    expect(source.listeners.size).toBe(0);
  });

  it('routes notices to the status bar, forwards IDE commands and drops malformed events', async () => {
    const activity = await import('../lib/activity.js');
    const { IDE_COMMAND_EVENT } = await import('../lib/ide-commands.js');
    const commands = vi.fn();
    window.addEventListener(IDE_COMMAND_EVENT, commands);
    const { result, unmount } = renderHook(() => useUsageStream());
    const source = FakeEventSource.instances[0];
    const initial = result.current;
    publish(() => {
      source.emit('session.file', '{}');
      source.emit('session.notice', JSON.stringify({ sessionId: 's', level: 'info', message: 'fyi' }));
      source.emit('session.notice', JSON.stringify({ sessionId: 's', level: 'error', message: 'Recovery failed' }));
      source.emit('ide.command', 'not json');
      source.emit('ide.command', JSON.stringify({ id: 'c1', command: 'open' }));
    });
    expect(result.current).toBe(initial);
    expect(activity.getActivitySnapshot().error).toBe('Recovery failed');
    activity.clearActivityError();
    expect(commands).toHaveBeenCalledOnce();
    expect((commands.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ id: 'c1', command: 'open' });
    window.removeEventListener(IDE_COMMAND_EVENT, commands);
    unmount();
  });

  it('shares one connection and live state across consumers until the last one releases', () => {
    const release = connectLiveStream();
    const { result, unmount } = renderHook(() => useUsageStream());
    expect(FakeEventSource.instances).toHaveLength(1);
    const source = FakeEventSource.instances[0];
    publish(() => source.emit('session.file', JSON.stringify({ sessionId: 's1' })));
    expect(result.current.fileChangesBySession.s1).toBe(1);
    unmount();
    expect(source.close).not.toHaveBeenCalled();
    expect(liveStore.getState().fileChangesBySession.s1).toBe(1);
    release();
    release();
    expect(source.close).toHaveBeenCalledOnce();
    expect(liveStore.getState().fileChangesBySession).toEqual({});
  });
});