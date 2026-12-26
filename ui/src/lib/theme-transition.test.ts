import { afterEach, expect, it, vi } from 'vitest';
import { applyThemeWithTransition, THEME_SWITCH_CLASS } from './theme-transition.js';

const root = document.documentElement;

afterEach(() => {
  root.removeAttribute('data-theme');
  root.removeAttribute('data-motion');
  root.classList.remove(THEME_SWITCH_CLASS);
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('applies the first theme and unchanged themes instantly', () => {
  applyThemeWithTransition(root, 'dark');
  expect(root).toHaveAttribute('data-theme', 'dark');
  applyThemeWithTransition(root, 'dark');
  expect(root).not.toHaveClass(THEME_SWITCH_CLASS);
});

it('cross-fades with the View Transitions API under full motion', () => {
  root.setAttribute('data-theme', 'light');
  const start = vi.fn((update: () => void) => update());
  (document as { startViewTransition?: unknown }).startViewTransition = start;
  applyThemeWithTransition(root, 'dark');
  expect(start).toHaveBeenCalledOnce();
  expect(root).toHaveAttribute('data-theme', 'dark');
  expect(root).not.toHaveClass(THEME_SWITCH_CLASS);
});

it('falls back to a short class-based colour fade, shorter under reduced motion', () => {
  vi.useFakeTimers();
  root.setAttribute('data-theme', 'light');
  applyThemeWithTransition(root, 'dark');
  expect(root).toHaveClass(THEME_SWITCH_CLASS);
  vi.advanceTimersByTime(250);
  expect(root).not.toHaveClass(THEME_SWITCH_CLASS);

  // Reduced motion (app setting) ignores View Transitions and caps the fade.
  (document as { startViewTransition?: unknown }).startViewTransition = vi.fn();
  root.setAttribute('data-motion', 'reduced');
  applyThemeWithTransition(root, 'light');
  expect(root).toHaveClass(THEME_SWITCH_CLASS);
  vi.advanceTimersByTime(170);
  expect(root).not.toHaveClass(THEME_SWITCH_CLASS);

  // The OS preference counts as reduced motion too.
  root.removeAttribute('data-motion');
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  applyThemeWithTransition(root, 'dark');
  expect(root).toHaveClass(THEME_SWITCH_CLASS);
});

it('switches instantly when motion is off', () => {
  root.setAttribute('data-theme', 'light');
  root.setAttribute('data-motion', 'off');
  applyThemeWithTransition(root, 'dark');
  expect(root).toHaveAttribute('data-theme', 'dark');
  expect(root).not.toHaveClass(THEME_SWITCH_CLASS);
});

it('treats a missing matchMedia as full motion', () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', undefined);
  root.setAttribute('data-theme', 'light');
  applyThemeWithTransition(root, 'dark');
  expect(root).toHaveClass(THEME_SWITCH_CLASS);
});
