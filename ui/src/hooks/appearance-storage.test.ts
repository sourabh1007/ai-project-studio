import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopBridge } from '../lib/desktop-bridge.js';

afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

it('restores desktop appearance after origin storage is cleared and migrates legacy values once', async () => {
  const values: Record<string, string> = {};
  let changed: ((key: string, value: string) => void) | undefined;
  const bridge: DesktopBridge = {
    getAppearance: () => ({ values, error: null }),
    saveAppearance: vi.fn((key, value) => {
      values[key] = value;
      return { saved: true, error: null };
    }),
    onAppearanceChanged: (callback) => { changed = callback; return () => {}; },
  };
  vi.stubGlobal('desktop', bridge);
  vi.resetModules();
  const first = await import('./appearance-storage.js');
  window.localStorage.setItem('cw-theme', 'dark');
  expect(first.readAppearance('cw-theme')).toBe('dark');
  expect(bridge.saveAppearance).toHaveBeenCalledOnce();
  const prefs = JSON.stringify({ accent: '#123456', terminalFont: 'consolas', textSize: 'large' });
  first.writeAppearance('cw-ui-prefs', prefs);
  window.localStorage.clear();
  vi.resetModules();
  const restarted = await import('./appearance-storage.js');
  expect(restarted.readAppearance('cw-ui-prefs')).toBe(prefs);
  expect(restarted.readAppearance('cw-theme')).toBe('dark');
  const update = vi.fn();
  const stop = restarted.subscribeAppearance(update);
  changed?.('cw-theme', 'light');
  expect(restarted.readAppearance('cw-theme')).toBe('light');
  expect(update).toHaveBeenCalledOnce();
  stop();
});

it('keeps immediate changes when durable saving fails and does not silently substitute port storage', async () => {
  vi.stubGlobal('desktop', {
    getAppearance: () => ({ values: {}, error: null }),
    saveAppearance: () => ({ saved: false, error: 'Disk full' }),
  });
  vi.resetModules();
  const storage = await import('./appearance-storage.js');
  const notify = vi.fn();
  const stop = storage.subscribeAppearance(notify);
  storage.writeAppearance('cw-theme', 'light');
  expect(storage.readAppearance('cw-theme')).toBe('light');
  expect(window.localStorage.getItem('cw-theme')).toBeNull();
  expect(notify).toHaveBeenCalled();
  stop();
});

it('persists browser settings and observes storage updates from another window', async () => {
  vi.stubGlobal('desktop', undefined);
  vi.resetModules();
  const storage = await import('./appearance-storage.js');
  storage.writeAppearance('cw-theme', 'dark');
  expect(window.localStorage.getItem('cw-theme')).toBe('dark');
  const stop = storage.subscribeAppearance(vi.fn());
  window.dispatchEvent(new StorageEvent('storage', { key: 'cw-theme', newValue: 'system' }));
  expect(storage.readAppearance('cw-theme')).toBe('system');
  stop();
});

it('applies desktop writes at once and reports only the newest asynchronous save result per key', async () => {
  const results: Array<(value: { saved: boolean; error: string | null }) => void> = [];
  const failures: Array<(cause: unknown) => void> = [];
  let mode: 'resolve' | 'reject' = 'resolve';
  vi.stubGlobal('desktop', {
    getAppearance: () => ({ values: {}, error: null }),
    saveAppearance: vi.fn(() => new Promise((resolve, reject) => {
      if (mode === 'resolve') results.push(resolve); else failures.push(reject);
    })),
  });
  vi.resetModules();
  const storage = await import('./appearance-storage.js');
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const errors: Array<string | null> = [];
  const stop = storage.subscribeAppearance(() => undefined);
  const { renderHook } = await import('@testing-library/react');
  const hook = renderHook(() => storage.useAppearanceSaveError());
  storage.writeAppearance('cw-theme', 'light');
  expect(storage.readAppearance('cw-theme')).toBe('light');
  storage.writeAppearance('cw-theme', 'dark');
  // The superseded write fails late but does not report an error.
  results[0]({ saved: false, error: 'stale failure' });
  await settle();
  errors.push(hook.result.current);
  results[1]({ saved: false, error: null });
  await settle();
  errors.push(hook.result.current);
  mode = 'reject';
  storage.writeAppearance('cw-ui-prefs', '{}');
  failures[0](new Error('IPC closed'));
  await settle();
  errors.push(hook.result.current);
  mode = 'resolve';
  storage.writeAppearance('cw-ui-prefs', '{"a":1}');
  results[2]({ saved: true, error: null });
  await settle();
  errors.push(hook.result.current);
  storage.writeAppearance('cw-ui-prefs', '{"a":2}');
  results[3]({ saved: true, error: null });
  await settle();
  errors.push(hook.result.current);
  expect(errors).toEqual([null, 'Appearance settings could not be saved.', 'IPC closed', null, null]);
  hook.unmount();
  stop();
});
