import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useAsync } from './use-async.js';
import { PageVisibility } from '../app/page-cache.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('useAsync', () => {
  it('keeps an item mutation when an older list request resolves afterwards', async () => {
    const old = deferred<string[]>();
    const loader = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(['New item', 'Current item']);
    const { result } = renderHook(() => useAsync(loader, []));
    act(() => result.current.updateData(['New item']));
    await act(async () => old.resolve(['Deleted item']));
    expect(result.current.data).toEqual(['New item']);
    expect(result.current.loading).toBe(false);
    act(() => result.current.reload());
    await act(async () => {});
    expect(result.current.data).toEqual(['New item', 'Current item']);
  });

  it('coalesces repeated reloads while one request is active into one trailing refresh', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const loader = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { result } = renderHook(() => useAsync(loader, []));
    expect(loader).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.reload();
      result.current.reload();
      result.current.reload();
    });
    expect(loader).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve('old'));
    expect(loader).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(true);

    await act(async () => second.resolve('fresh'));
    expect(result.current.data).toBe('fresh');
    expect(result.current.loading).toBe(false);
  });

  it('reports a loader that throws synchronously instead of staying loading', async () => {
    const loader = vi.fn(() => {
      throw new Error('bridge unavailable');
    });
    const { result } = renderHook(() => useAsync(loader, []));
    await act(async () => {});
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe('bridge unavailable');
  });

  it('waits while its page is hidden and reuses fresh data when the page is shown again', async () => {
    const loader = vi.fn().mockResolvedValue('data');
    const wrapper = ({ children, visible }: { children: ReactNode; visible: boolean }) =>
      <PageVisibility.Provider value={visible}>{children}</PageVisibility.Provider>;
    let visible = false;
    const { result, rerender } = renderHook(({ dep }) => useAsync(loader, [dep]), {
      initialProps: { dep: 1 },
      wrapper: ({ children }) => wrapper({ children, visible }),
    });
    expect(loader).not.toHaveBeenCalled();
    visible = true;
    rerender({ dep: 1 });
    await act(async () => {});
    expect(result.current.data).toBe('data');
    visible = false;
    rerender({ dep: 1 });
    visible = true;
    rerender({ dep: 1 });
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(1);
    rerender({ dep: 2 });
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('reports non-Error rejections and ignores results after unmount', async () => {
    const loader = vi.fn().mockRejectedValueOnce('opaque');
    const { result } = renderHook(() => useAsync(loader, []));
    await act(async () => {});
    expect(result.current.error).toBe('opaque');
    const late = deferred<string>();
    const view = renderHook(() => useAsync(() => late.promise, []));
    view.unmount();
    await act(async () => late.resolve('late'));
    expect(view.result.current.data).toBeNull();
  });
});
