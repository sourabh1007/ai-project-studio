import { act, render, renderHook, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useActivity } from './use-activity.js';
import { usePersistentState } from './use-persistent-state.js';
import { useUnavailableFeatures } from './use-unavailable-features.js';
import { useVirtualWindow } from './use-virtual-window.js';
import { usePrImportEvents, usePrImports } from './use-pr-imports.js';
import { beginActivity, endActivity } from '../lib/activity.js';
import { UNAVAILABLE_FEATURES_CHANGED, UNAVAILABLE_FEATURES_KEY } from '../lib/provider-features.js';
import { PrImportStore, type PrImportApi } from '../lib/pr-import-store.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useActivity', () => {
  it('reflects in-flight work', () => {
    const { result } = renderHook(() => useActivity());
    let token!: symbol;
    act(() => { token = beginActivity('Saving…'); });
    expect(result.current.pending).toBe(1);
    act(() => endActivity(token));
    expect(result.current.pending).toBe(0);
  });
});

describe('usePersistentState', () => {
  it('validates, normalizes and persists values in a supplied store', () => {
    const data = new Map<string, string>([['width', '900']]);
    const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
    const onPersist = vi.fn();
    const { result } = renderHook(() => usePersistentState('width', 200, {
      store, onPersist,
      validate: (value): value is number => typeof value === 'number',
      normalize: (value) => Math.min(value, 500),
    }));
    expect(result.current[0]).toBe(500);
    act(() => result.current[1]((prev) => prev - 100));
    expect(result.current[0]).toBe(400);
    act(() => result.current[1](9000));
    expect(result.current[0]).toBe(500);
    expect(data.get('width')).toBe('500');
    expect(onPersist).toHaveBeenLastCalledWith(true);
  });

  it('degrades to in-memory state when storage is unavailable', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('denied'); });
    const onPersist = vi.fn();
    const { result } = renderHook(() => usePersistentState('k', 'initial', { onPersist }));
    expect(result.current[0]).toBe('initial');
    act(() => result.current[1]('next'));
    expect(result.current[0]).toBe('next');
    expect(onPersist).toHaveBeenLastCalledWith(false);
  });

  it('accepts any defined stored value by default', () => {
    window.localStorage.setItem('k', JSON.stringify({ a: 1 }));
    expect(renderHook(() => usePersistentState('k', {})).result.current[0]).toEqual({ a: 1 });
  });
});

describe('useUnavailableFeatures', () => {
  it('syncs across hook instances, windows and invalid payloads', () => {
    const a = renderHook(() => useUnavailableFeatures());
    const b = renderHook(() => useUnavailableFeatures());
    expect(a.result.current[0]).toBe(false);
    act(() => a.result.current[1](true));
    expect(b.result.current[0]).toBe(true);
    act(() => { window.dispatchEvent(new CustomEvent(UNAVAILABLE_FEATURES_CHANGED, { detail: 'yes' })); });
    expect(b.result.current[0]).toBe(true);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'other', newValue: 'false' })); });
    expect(b.result.current[0]).toBe(true);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: UNAVAILABLE_FEATURES_KEY, newValue: 'false' })); });
    expect(b.result.current[0]).toBe(false);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: 'true' })); });
    expect(a.result.current[0]).toBe(true);
    window.localStorage.setItem(UNAVAILABLE_FEATURES_KEY, '"not boolean"');
    expect(renderHook(() => useUnavailableFeatures()).result.current[0]).toBe(false);
  });
});

describe('useVirtualWindow', () => {
  function List({ observer, onWindow }: { observer: boolean; onWindow: (start: number, end: number) => void }) {
    const { ref, window: w } = useVirtualWindow<HTMLDivElement>({ rowHeight: 10, rowCount: 1000, overscan: 0 });
    useEffect(() => onWindow(w.startIndex, w.endIndex));
    return <div ref={ref} data-observer={observer} />;
  }

  it('tracks scroll and resize with a ResizeObserver', () => {
    const observed: Array<() => void> = [];
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observed.push(cb); } observe() {} disconnect = disconnect; });
    const onWindow = vi.fn();
    const { container, unmount } = render(<List observer onWindow={onWindow} />);
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 100 });
    act(() => observed[0]());
    expect(onWindow).toHaveBeenLastCalledWith(0, 10);
    el.scrollTop = 500;
    act(() => { el.dispatchEvent(new Event('scroll')); });
    expect(onWindow).toHaveBeenLastCalledWith(50, 60);
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it('falls back to window resize events and tolerates an unattached ref', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const onWindow = vi.fn();
    const { container, unmount } = render(<List observer={false} onWindow={onWindow} />);
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 50 });
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(onWindow).toHaveBeenLastCalledWith(0, 5);
    unmount();
    const detached = renderHook(() => useVirtualWindow({ rowHeight: 10, rowCount: 3 }));
    expect(detached.result.current.window.startIndex).toBe(0);
  });
});

describe('usePrImports', () => {
  it('tracks jobs and delivers successful imports to the latest handler', async () => {
    const store = new PrImportStore(Date.now);
    const api = {
      createFeature: vi.fn(async () => ({ id: 'parent' })),
      createPrFeatureStreamed: vi.fn(async () => ({ feature: { id: 'pr-1' }, alreadyImported: false })),
    } as unknown as PrImportApi;
    const jobs = renderHook(() => usePrImports(store));
    expect(jobs.result.current).toEqual([]);
    const first = vi.fn();
    const second = vi.fn();
    const events = renderHook(({ handler }) => usePrImportEvents(handler, store), { initialProps: { handler: first } });
    events.rerender({ handler: second });
    await act(async () => {
      store.enqueue(api, { repo: { id: 'r', name: 'acme/app' }, pulls: [{ number: 1, title: 'One' }], batchName: 'Bulk' });
    });
    await waitFor(() => expect(second).toHaveBeenCalled());
    expect(first).not.toHaveBeenCalled();
    expect(jobs.result.current).toHaveLength(1);
    expect(renderHook(() => usePrImports()).result.current).toBeDefined();
  });
});
