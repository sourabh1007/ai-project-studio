import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useJustExpanded } from './use-just-expanded.js';

afterEach(() => vi.useRealTimers());

it('reveals only on a user expand, briefly, and never for content mounted expanded', () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(({ open }) => useJustExpanded(open), { initialProps: { open: true } });
  expect(result.current).toBe(false);
  rerender({ open: false });
  expect(result.current).toBe(false);
  rerender({ open: true });
  expect(result.current).toBe(true);
  act(() => vi.advanceTimersByTime(200));
  expect(result.current).toBe(false);
  // Collapsing mid-reveal cancels it.
  rerender({ open: false });
  rerender({ open: true });
  rerender({ open: false });
  expect(result.current).toBe(false);
});
