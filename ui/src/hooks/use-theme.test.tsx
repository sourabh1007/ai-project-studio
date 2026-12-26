import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = () => void;
let prefersDark = false;
const mediaListeners = new Set<Listener>();

beforeEach(() => {
  prefersDark = false;
  mediaListeners.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() { return prefersDark; },
    addEventListener: (_: string, listener: Listener) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: Listener) => mediaListeners.delete(listener),
  }));
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-theme');
});

describe('useTheme', () => {
  it('follows the OS preference in system mode and flips the visible theme with one toggle', async () => {
    const setTheme = vi.fn();
    vi.stubGlobal('desktop', { setTheme });
    const { useTheme } = await import('./use-theme.js');
    const { result } = renderHook(() => useTheme());
    expect(result.current.mode).toBe('system');
    expect(result.current.theme).toBe('light');
    prefersDark = true;
    act(() => mediaListeners.forEach((listener) => listener()));
    expect(result.current.theme).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(setTheme).toHaveBeenLastCalledWith('dark');
    act(() => result.current.toggle());
    expect(result.current.mode).toBe('light');
    act(() => result.current.toggle());
    expect(result.current.mode).toBe('dark');
    act(() => result.current.cycle());
    expect(result.current.mode).not.toBe('dark');
    act(() => result.current.setMode('light'));
    expect(result.current.theme).toBe('light');
    expect(window.localStorage.getItem('cw-theme')).toBe('light');
  });

  it('works without a desktop bridge', async () => {
    vi.stubGlobal('desktop', undefined);
    window.localStorage.setItem('cw-theme', 'dark');
    const { useTheme } = await import('./use-theme.js');
    const { result, unmount } = renderHook(() => useTheme());
    expect(result.current.theme).toBe('dark');
    unmount();
    expect(mediaListeners.size).toBe(0);
  });
});

describe('useUiPreferences', () => {
  it('falls back to defaults for corrupt stored preferences and persists edits and resets', async () => {
    window.localStorage.setItem('cw-ui-prefs', '{not json');
    const { useUiPreferences, useApplyUiPreferences } = await import('./use-ui-preferences.js');
    const { DEFAULT_UI_PREFERENCES } = await import('../lib/ui-preferences.js');
    const { result } = renderHook(() => useUiPreferences());
    function Applier() { useApplyUiPreferences('dark'); return null; }
    render(<Applier />);
    expect(result.current.prefs).toEqual(DEFAULT_UI_PREFERENCES);
    expect(document.documentElement).toHaveAttribute('data-motion', DEFAULT_UI_PREFERENCES.motion);
    act(() => result.current.setPrefs({ motion: 'reduced' }));
    expect(result.current.prefs.motion).toBe('reduced');
    expect(document.documentElement).toHaveAttribute('data-motion', 'reduced');
    expect(JSON.parse(window.localStorage.getItem('cw-ui-prefs')!).motion).toBe('reduced');
    act(() => result.current.reset());
    expect(result.current.prefs).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it('adopts preferences changed in another window but ignores identical updates', async () => {
    const { useUiPreferences } = await import('./use-ui-preferences.js');
    const renders = vi.fn();
    const { result } = renderHook(() => { renders(); return useUiPreferences(); });
    const same = JSON.stringify(result.current.prefs);
    const count = renders.mock.calls.length;
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'cw-ui-prefs', newValue: same })); });
    expect(renders.mock.calls.length).toBe(count);
    const changed = JSON.stringify({ ...result.current.prefs, motion: 'off' });
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'cw-ui-prefs', newValue: changed })); });
    expect(result.current.prefs.motion).toBe('off');
  });
});

describe('appearance storage', () => {
  it('surfaces bridge read and save failures through the save-error hook', async () => {
    vi.stubGlobal('desktop', {
      getAppearance: () => ({ values: {}, error: 'Profile locked' }),
      saveAppearance: () => ({ saved: false }),
    });
    const storage = await import('./appearance-storage.js');
    const { result } = renderHook(() => ({ error: storage.useAppearanceSaveError(), revision: storage.useAppearanceRevision() }));
    act(() => { expect(storage.readAppearance('cw-theme')).toBeNull(); });
    expect(result.current.error).toBe('Profile locked');
    expect(storage.readAppearance('cw-theme')).toBeNull();
    const before = result.current.revision;
    act(() => storage.writeAppearance('cw-theme', 'dark'));
    await waitFor(() => expect(result.current.error).toBe('Appearance settings could not be saved.'));
    expect(result.current.revision).toBeGreaterThan(before);
  });

  it('reports non-Error failures and ignores unrelated storage keys', async () => {
    vi.stubGlobal('desktop', { saveAppearance: () => { throw 'quota'; } });
    const storage = await import('./appearance-storage.js');
    const listener = vi.fn();
    const stop = storage.subscribeAppearance(listener);
    storage.writeAppearance('cw-theme', 'dark');
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    window.dispatchEvent(new StorageEvent('storage', { key: 'other', newValue: 'x' }));
    expect(listener).not.toHaveBeenCalled();
    const { result } = renderHook(() => storage.useAppearanceSaveError());
    expect(result.current).toBe('quota');
    stop();
  });
});
