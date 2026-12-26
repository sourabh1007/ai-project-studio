import { useEffect, useSyncExternalStore } from 'react';
import type { ResolvedTheme } from '../lib/theme.js';
import { readAppearance, writeAppearance, subscribeAppearance } from './appearance-storage.js';
import {
  DEFAULT_UI_PREFERENCES,
  deriveCssVariables,
  normalizeUiPreferences,
  stepUiZoom,
  type UiPreferences,
  type UiZoomCommand,
} from '../lib/ui-preferences.js';
import { desktopBridge } from '../lib/desktop-bridge.js';

const STORAGE_KEY = 'cw-ui-prefs';

function load(): UiPreferences {
  const raw = readAppearance(STORAGE_KEY);
  try { return normalizeUiPreferences(raw === null ? null : JSON.parse(raw)); }
  catch { return { ...DEFAULT_UI_PREFERENCES }; }
}

// Module-level store so the applier (mounted once at the app root) and the
// Settings editor (lazy-loaded, deep in the tree) share one source of truth
// without threading a context through the code-split boundary.
let current: UiPreferences = load();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const unsubscribe = subscribeAppearance(() => {
    const next = load();
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      current = next;
      emit();
    }
  });
  return () => { listeners.delete(listener); unsubscribe(); };
}

function updateUiPreferences(next: Partial<UiPreferences>): void {
  current = normalizeUiPreferences({ ...current, ...next });
  writeAppearance(STORAGE_KEY, JSON.stringify(current));
  emit();
}

/** Steps the persisted app-wide UI zoom (keyboard shortcuts and the View menu). */
export function applyUiZoomCommand(command: UiZoomCommand): void {
  updateUiPreferences({ uiZoom: stepUiZoom(current.uiZoom, command) });
}

/** The current preferences plus a persisting setter and a reset. */
export function useUiPreferences(): {
  prefs: UiPreferences;
  setPrefs: (next: Partial<UiPreferences>) => void;
  reset: () => void;
} {
  const prefs = useSyncExternalStore(subscribe, () => current);
  const setPrefs = updateUiPreferences;
  const reset = (): void => {
    current = { ...DEFAULT_UI_PREFERENCES };
    writeAppearance(STORAGE_KEY, JSON.stringify(current));
    emit();
  };
  return { prefs, setPrefs, reset };
}

/**
 * Applies the user's appearance preferences as inline CSS custom properties on
 * `<html>`, re-deriving whenever the preferences or the resolved theme change.
 * Mounted once at the app root.
 */
export function useApplyUiPreferences(theme: ResolvedTheme): void {
  const prefs = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    const root = document.documentElement;
    const vars = deriveCssVariables(prefs, theme);
    for (const [name, value] of Object.entries(vars)) {
      root.style.setProperty(name, value);
    }
    root.setAttribute('data-motion', prefs.motion);
    root.setAttribute('data-density', prefs.density);
    root.setAttribute('data-toast-placement', prefs.toastPlacement);
    root.setAttribute('data-appearance', prefs.appearance);
    root.setAttribute('data-palette', prefs.palette);
  }, [prefs, theme]);
  // Native page zoom scales px-based CSS, charts and the terminal together.
  useEffect(() => {
    desktopBridge()?.setZoomFactor?.(prefs.uiZoom / 100);
  }, [prefs.uiZoom]);
}
