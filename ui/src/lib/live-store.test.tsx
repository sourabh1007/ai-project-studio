import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIVE_NOTIFY_DELAY_MS,
  LiveStoreProvider,
  createLiveStore,
  liveStore,
  pickEntries,
  shallowEqual,
  useLiveSelector,
  useLiveState,
} from './live-store.js';
import { initialLiveState, type LiveState } from './stream.js';
import type { Session } from './types.js';

const session = (id: string, status = 'running') => ({ id, featureId: 'f', status } as Session);
const started = (id: string, status?: string) => ({ type: 'session.started' as const, session: session(id, status) });

afterEach(() => vi.useRealTimers());

describe('createLiveStore', () => {
  it('reduces events immediately but publishes a burst once per batch window', () => {
    vi.useFakeTimers();
    const store = createLiveStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.dispatch(started('a'));
    store.dispatch(started('b'));
    store.dispatch({ type: 'session.notice', sessionId: 'a', level: 'info', message: 'ignored' });
    expect(store.getState()).toBe(initialLiveState);
    vi.advanceTimersByTime(LIVE_NOTIFY_DELAY_MS);
    expect(listener).toHaveBeenCalledOnce();
    expect(Object.keys(store.getState().sessions)).toEqual(['a', 'b']);
    store.flush();
    expect(listener).toHaveBeenCalledOnce();
    store.dispatch(started('c'));
    store.flush();
    expect(listener).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(LIVE_NOTIFY_DELAY_MS);
    expect(listener).toHaveBeenCalledTimes(2);
    store.reset();
    expect(store.getState()).toBe(initialLiveState);
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    store.dispatch(started('d'));
    store.flush();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe('useLiveSelector', () => {
  it('re-renders only when the selected slice changes', () => {
    const renders = vi.fn();
    function Status({ id }: { id: string }) {
      const status = useLiveSelector((state) => state.sessions[id]?.status ?? 'none');
      renders(id, status);
      return <span>{id}:{status}</span>;
    }
    render(<><Status id="a" /><Status id="b" /></>);
    expect(renders).toHaveBeenCalledTimes(2);
    act(() => { liveStore.dispatch(started('a')); liveStore.flush(); });
    expect(screen.getByText('a:running')).toBeInTheDocument();
    expect(renders).toHaveBeenCalledTimes(3);
    act(() => { liveStore.dispatch({ type: 'session.file', sessionId: 'a' }); liveStore.flush(); });
    expect(renders).toHaveBeenCalledTimes(3);
  });

  it('keeps equal selections referentially stable and follows a changed selector', () => {
    const selections: unknown[] = [];
    const { rerender } = renderHook(({ ids }: { ids: string[] }) => {
      const picked = useLiveSelector((state) => pickEntries(state.sessions, ids), { equal: shallowEqual });
      selections.push(picked);
      return picked;
    }, { initialProps: { ids: ['a'] } });
    act(() => { liveStore.dispatch(started('a')); liveStore.flush(); });
    const renders = selections.length;
    act(() => { liveStore.dispatch(started('b')); liveStore.flush(); });
    expect(selections).toHaveLength(renders);
    rerender({ ids: ['a', 'b'] });
    expect(Object.keys(selections.at(-1) as object)).toEqual(['a', 'b']);
    rerender({ ids: ['a', 'b'] });
    expect(selections.at(-1)).toBe(selections.at(-2));
  });

  it('reads an explicit snapshot instead of the shared store, for a subtree too', () => {
    const live: LiveState = { ...initialLiveState, sessions: { x: session('x', 'ended') } };
    const { result } = renderHook(() => useLiveState(live));
    expect(result.current).toBe(live);
    function Status() {
      return <span>{useLiveSelector((state) => state.sessions.x?.status ?? 'none')}</span>;
    }
    const { rerender } = render(<LiveStoreProvider live={live}><Status /></LiveStoreProvider>);
    expect(screen.getByText('ended')).toBeInTheDocument();
    rerender(<LiveStoreProvider><Status /></LiveStoreProvider>);
    expect(screen.getByText('none')).toBeInTheDocument();
  });
});

describe('shallowEqual and pickEntries', () => {
  it('compares one level deep', () => {
    const shared = { a: 1 };
    expect(shallowEqual(shared, shared)).toBe(true);
    expect(shallowEqual({ a: 1, b: shared }, { a: 1, b: shared })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual<Record<string, number>>({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(shallowEqual<Record<string, unknown>>({ a: undefined }, { b: undefined })).toBe(false);
    expect(shallowEqual<unknown>({ a: 1 }, null)).toBe(false);
    expect(shallowEqual<unknown>(1, 2)).toBe(false);
    expect(shallowEqual([1, 2], [1, 2])).toBe(true);
  });

  it('picks only present keys', () => {
    expect(pickEntries({ a: 1, b: 2 }, ['b', 'c'])).toEqual({ b: 2 });
  });
});
