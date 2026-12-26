import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyUiZoomCommand, useApplyUiPreferences, useUiPreferences } from './use-ui-preferences.js';

describe('UI zoom preference', () => {
  afterEach(() => {
    delete (globalThis as { desktop?: unknown }).desktop;
  });

  it('applies the persisted zoom as native page zoom and steps it from commands', () => {
    const setZoomFactor = vi.fn();
    (globalThis as { desktop?: unknown }).desktop = { setZoomFactor };
    const { result } = renderHook(() => {
      useApplyUiPreferences('light');
      return useUiPreferences();
    });
    expect(setZoomFactor).toHaveBeenLastCalledWith(1);
    act(() => applyUiZoomCommand('in'));
    expect(result.current.prefs.uiZoom).toBe(110);
    expect(setZoomFactor).toHaveBeenLastCalledWith(1.1);
    expect(JSON.parse(localStorage.getItem('cw-ui-prefs')!).uiZoom).toBe(110);
    act(() => result.current.setPrefs({ uiZoom: 150 }));
    act(() => applyUiZoomCommand('in'));
    expect(result.current.prefs.uiZoom).toBe(150);
    expect(setZoomFactor).toHaveBeenLastCalledWith(1.5);
    act(() => applyUiZoomCommand('reset'));
    expect(setZoomFactor).toHaveBeenLastCalledWith(1);
  });

  it('keeps zoom a no-op outside the desktop shell', () => {
    const { result } = renderHook(() => {
      useApplyUiPreferences('dark');
      return useUiPreferences();
    });
    act(() => applyUiZoomCommand('out'));
    expect(result.current.prefs.uiZoom).toBe(90);
  });
});
