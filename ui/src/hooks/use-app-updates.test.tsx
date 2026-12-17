import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAppUpdates } from './use-app-updates.js';
import type { UpdateSnapshot } from '../lib/update-state.js';

afterEach(() => {
  cleanup();
  delete (window as unknown as { desktop?: unknown }).desktop;
});

it.each(['reject', 'empty', 'missing'] as const)('reports update-check failures (%s) and permits retry without exposing IPC details', async (failure) => {
  const check = vi.fn().mockImplementationOnce(() => failure === 'reject'
    ? Promise.reject(new Error('private IPC detail')) : failure === 'missing' ? undefined : Promise.resolve(null))
    .mockResolvedValue({ status: 'not-available', error: null });
  (window as unknown as { desktop: unknown }).desktop = { updates: {
    getState: async () => ({ status: 'idle' }), check,
  } };
  const { result } = renderHook(useAppUpdates);
  await act(async () => {});
  await act(async () => { result.current.check(); });
  expect(result.current.state.error).toContain('Could not check for updates');
  expect(result.current.state.error).not.toContain('private IPC detail');
  expect(result.current.ui.canCheck).toBe(true);
  await act(async () => { result.current.check(); });
  expect(result.current.state.status).toBe('not-available');
  expect(result.current.state.error).toBeNull();
});

it('shows checking immediately and coalesces repeated clicks until the desktop response arrives', async () => {
  let finish!: (snapshot: UpdateSnapshot) => void;
  const check = vi.fn(() => new Promise<UpdateSnapshot>((resolve) => { finish = resolve; }));
  (window as unknown as { desktop: unknown }).desktop = { updates: {
    getState: async () => ({ status: 'idle' }), check,
  } };
  const { result } = renderHook(useAppUpdates);
  await act(async () => {});
  act(() => { result.current.check(); result.current.check(); });
  expect(result.current.state.status).toBe('checking');
  expect(result.current.ui.canCheck).toBe(false);
  expect(check).toHaveBeenCalledOnce();
  await act(async () => finish({ status: 'not-available' }));
  expect(result.current.ui.canCheck).toBe(true);
});

it.each([false, 'reject'] as const)('surfaces install failure (%s), preserves the download and allows retry', async (failure) => {
  let onEvent!: (type: string, payload: UpdateSnapshot) => void;
  const install = vi.fn().mockImplementationOnce(() => failure === 'reject'
    ? Promise.reject(new Error('private IPC detail')) : Promise.resolve(false))
    .mockResolvedValueOnce(true);
  (window as unknown as { desktop: unknown }).desktop = { updates: {
    getState: async () => ({ status: 'downloaded', canAutoInstall: true, availableVersion: '1.0.0' }),
    install,
    onEvent: (callback: typeof onEvent) => { onEvent = callback; return () => {}; },
  } };
  const { result } = renderHook(useAppUpdates);
  await act(async () => {});
  await act(async () => { result.current.install(); });
  expect(result.current.state.error).toContain('Update not installed');
  expect(result.current.state.error).not.toContain('private IPC detail');
  expect(result.current.ui.canInstall).toBe(true);
  expect(result.current.ui.tone).toBe('danger');
  await act(async () => {
    result.current.install();
    onEvent('event', { status: 'downloaded', error: null });
  });
  expect(install).toHaveBeenCalledTimes(2);
  expect(result.current.state.error).toBeNull();
});

it('is inert in a browser and reports that no installer exists', async () => {
  const { result } = renderHook(useAppUpdates);
  expect(result.current.supported).toBe(false);
  act(() => { result.current.check(); result.current.download(); });
  expect(result.current.state.status).toBe('idle');
  act(() => { result.current.install(); });
  expect(result.current.state.error).toContain('Could not open the release page');
});

it('downloads, ignores non-update events and stale state after unmount, and reports a failed release-page install', async () => {
  let onEvent!: (type: string, payload?: UpdateSnapshot) => void;
  let seed!: (snapshot: UpdateSnapshot) => void;
  const download = vi.fn().mockResolvedValueOnce({ status: 'downloading', error: null })
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('x'));
  (window as unknown as { desktop: unknown }).desktop = { updates: {
    getState: () => new Promise<UpdateSnapshot>((resolve) => { seed = resolve; }),
    download,
    install: () => Promise.resolve(false),
    onEvent: (callback: typeof onEvent) => { onEvent = callback; return () => {}; },
  } };
  const { result, unmount } = renderHook(useAppUpdates);
  await act(async () => { result.current.download(); });
  expect(result.current.state.status).toBe('downloading');
  await act(async () => { result.current.download(); });
  await act(async () => { result.current.download(); });
  await act(async () => { onEvent('progress', { status: 'error', error: 'ignored' }); });
  expect(result.current.state.error).toBeNull();
  await act(async () => { result.current.install(); });
  expect(result.current.state.status).toBe('error');
  expect(result.current.state.error).toContain('Could not open the release page');
  unmount();
  await act(async () => { seed({ status: 'downloaded' }); });
  expect(result.current.state.status).toBe('error');
});

it('tolerates a shell without update state or events', async () => {
  (window as unknown as { desktop: unknown }).desktop = { updates: {
    getState: () => Promise.reject(new Error('no state')),
  } };
  const first = renderHook(useAppUpdates);
  await act(async () => {});
  expect(first.result.current.state.status).toBe('idle');
  first.unmount();
  (window as unknown as { desktop: unknown }).desktop = { updates: {} };
  const { result, unmount } = renderHook(useAppUpdates);
  expect(result.current.supported).toBe(true);
  unmount();
});
