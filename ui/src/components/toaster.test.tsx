import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToasts, getToasts, notify } from '../lib/toasts.js';
import { clampToasterOffset, Toaster, TOASTER_COLLAPSED_KEY, TOASTER_OFFSET_KEY } from './toaster.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});

afterEach(() => {
  act(() => clearToasts());
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('Toaster', () => {
  it('shows a toast and removes it after its duration', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'success', toast: true, title: 'Saved', message: 'Settings updated' }); });
    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('Saved');
    expect(toast).toHaveTextContent('Settings updated');
    expect(toast.querySelector('.toast-progress')).toHaveStyle({ animationDuration: '3000ms' });
    advance(2999);
    expect(screen.queryByText('Saved')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(getToasts()).toEqual([]);
  });

  it('pauses while hovered and resumes with the remaining time', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'info', toast: true, title: 'Heads up' }); });
    advance(3000);
    const toast = screen.getByRole('status');
    fireEvent.mouseEnter(toast);
    expect(toast).toHaveClass('is-paused');
    advance(20_000);
    expect(screen.getByText('Heads up')).toBeInTheDocument();
    fireEvent.mouseLeave(toast);
    advance(999);
    expect(screen.getByText('Heads up')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Heads up')).not.toBeInTheDocument();
  });

  it('pauses while focused inside and while the window is hidden', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'warning', title: 'Low disk' }); });
    const close = screen.getByRole('button', { name: 'Dismiss notification' });
    fireEvent.focus(close);
    advance(10_000);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.blur(close, { relatedTarget: null });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    advance(10_000);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    hidden.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    advance(9999);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    hidden.mockRestore();
  });

  it('merges duplicates into a counted toast with a full new duration', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'error', title: 'Saving failed' }); });
    advance(5000);
    act(() => { notify({ kind: 'error', title: 'Saving failed' }); });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByLabelText('2 times')).toHaveTextContent('×2');
    advance(9999);
    expect(screen.getByText('Saving failed')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Saving failed')).not.toBeInTheDocument();
  });

  it('keeps critical errors until handled and runs actions once', () => {
    render(<Toaster />);
    const onSelect = vi.fn();
    act(() => {
      notify({ kind: 'error', title: 'Clone failed', critical: true });
      notify({ kind: 'info', toast: true, title: 'Update ready', action: { label: 'Restart', onSelect } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByText('Update ready')).not.toBeInTheDocument();
    advance(60_000);
    expect(screen.getByText('Clone failed').closest('.toast')?.querySelector('.toast-progress')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Clone failed')).not.toBeInTheDocument();
  });

  it('keeps an explicit progress toast until it is dismissed', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'info', toast: true, title: 'Cloning acme/app…', durationMs: null }); });
    expect(screen.getByText('Cloning acme/app…').closest('.toast')?.querySelector('.toast-progress')).toBeNull();
    advance(60_000);
    expect(screen.getByText('Cloning acme/app…')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('status'), { key: 'Escape' });
    expect(screen.queryByText('Cloning acme/app…')).not.toBeInTheDocument();
  });
});

describe('Toaster dismissal', () => {
  it('dismisses a toast with its close button', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'info', toast: true, title: 'Heads up' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    advance(1_000);
    expect(screen.queryByText('Heads up')).not.toBeInTheDocument();
  });
});

describe('Toaster positioning', () => {
  const region = () => document.querySelector('section.toaster') as HTMLElement;
  const placeAt = (left: number, top: number, width = 300, height = 100) => {
    vi.spyOn(region(), 'getBoundingClientRect').mockReturnValue(
      { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect);
  };

  it('keeps the region click-through and hides the bar without toasts', () => {
    render(<Toaster />);
    expect(screen.queryByRole('group', { name: 'Notification controls' })).not.toBeInTheDocument();
    act(() => { notify({ kind: 'info', toast: true, title: 'Heads up' }); });
    expect(screen.getByRole('group', { name: 'Notification controls' })).toHaveTextContent('1 notifications');
    expect(region().style.transform).toBe('');
  });

  it('drags the stack within the viewport and persists the position', () => {
    const { unmount } = render(<Toaster />);
    act(() => { notify({ kind: 'info', toast: true, title: 'Heads up' }); });
    placeAt(700, 600);
    const handle = screen.getByRole('button', { name: 'Move notifications' });
    fireEvent.pointerDown(handle, { button: 2, clientX: 750, clientY: 610 });
    fireEvent.pointerMove(window, { clientX: 700, clientY: 600 });
    expect(region().style.transform).toBe('');
    fireEvent.pointerDown(handle, { button: 0, clientX: 750, clientY: 610 });
    expect(region()).toHaveClass('is-dragging');
    fireEvent.pointerMove(window, { clientX: 650, clientY: 500 });
    expect(region().style.transform).toBe('translate(-100px, -110px)');
    placeAt(600, 490);
    fireEvent.pointerMove(window, { clientX: -5000, clientY: 9000 });
    // Clamped to the left edge and to the viewport bottom (768 - 100 - 600).
    expect(region().style.transform).toBe('translate(-700px, 68px)');
    fireEvent.pointerUp(window);
    expect(region()).not.toHaveClass('is-dragging');
    fireEvent.pointerMove(window, { clientX: 0, clientY: 0 });
    expect(region().style.transform).toBe('translate(-700px, 68px)');
    expect(JSON.parse(window.localStorage.getItem(TOASTER_OFFSET_KEY)!)).toEqual({ x: -700, y: 68 });
    unmount();
    render(<Toaster />);
    expect(region().style.transform).toBe('translate(-700px, 68px)');
  });

  it('stops an active drag when unmounted or cancelled', () => {
    const { unmount } = render(<Toaster />);
    act(() => { notify({ kind: 'info', toast: true, title: 'Heads up' }); });
    const handle = screen.getByRole('button', { name: 'Move notifications' });
    fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(window);
    expect(region()).not.toHaveClass('is-dragging');
    fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10 });
    unmount();
    expect(() => fireEvent.pointerMove(window, { clientX: 50, clientY: 50 })).not.toThrow();
  });

  it('moves with arrow keys and resets with Home or the reset button', () => {
    render(<Toaster />);
    act(() => { notify({ kind: 'info', toast: true, title: 'Heads up' }); });
    placeAt(500, 400);
    const handle = screen.getByRole('button', { name: 'Move notifications' });
    expect(screen.queryByRole('button', { name: 'Reset notification position' })).not.toBeInTheDocument();
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(region().style.transform).toBe('translate(-16px, 0px)');
    placeAt(484, 400);
    fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true });
    expect(region().style.transform).toBe('translate(-16px, -64px)');
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(region().style.transform).toBe('translate(-16px, -64px)');
    fireEvent.click(screen.getByRole('button', { name: 'Reset notification position' }));
    expect(region().style.transform).toBe('');
    placeAt(500, 400);
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(region().style.transform).toBe('translate(16px, 16px)');
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(region().style.transform).toBe('');
  });

  it('pulls a saved position that is now off-screen back into view on mount, resize and placement change', async () => {
    window.localStorage.setItem(TOASTER_OFFSET_KEY, JSON.stringify({ x: -2000, y: 0 }));
    const rect = (left: number) => ({ left, top: 600, right: left + 300, bottom: 700, width: 300, height: 100,
      x: left, y: 600, toJSON: () => ({}) }) as DOMRect;
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(-1500));
    try {
      render(<Toaster />);
      expect(region().style.transform).toBe('translate(-500px, 0px)');
      measure.mockReturnValue(rect(-200));
      act(() => { window.dispatchEvent(new Event('resize')); });
      expect(region().style.transform).toBe('translate(-300px, 0px)');
      measure.mockReturnValue(rect(-50));
      await act(async () => {
        document.documentElement.setAttribute('data-toast-placement', 'top-right');
        await Promise.resolve();
      });
      expect(region().style.transform).toBe('translate(-250px, 0px)');
      measure.mockReturnValue(rect(0));
      act(() => { window.dispatchEvent(new Event('resize')); });
      expect(region().style.transform).toBe('translate(-250px, 0px)');
    } finally {
      document.documentElement.removeAttribute('data-toast-placement');
      measure.mockRestore();
    }
  });

  it('ignores an invalid persisted position', () => {
    window.localStorage.setItem(TOASTER_OFFSET_KEY, JSON.stringify({ x: 'far', y: 3 }));
    window.localStorage.setItem(TOASTER_COLLAPSED_KEY, JSON.stringify('yes'));
    render(<Toaster />);
    expect(region().style.transform).toBe('');
    expect(region()).not.toHaveClass('is-collapsed');
  });

  it('collapses the stack, keeping timers and persisting the choice', () => {
    const { unmount } = render(<Toaster />);
    act(() => { notify({ kind: 'success', toast: true, title: 'Saved' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse notifications' }));
    expect(region()).toHaveClass('is-collapsed');
    expect(document.querySelector('.toaster-list')).toHaveAttribute('inert');
    const expand = screen.getByRole('button', { name: 'Expand notifications' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('group', { name: 'Notification controls' })).toHaveTextContent('1 hidden notifications');
    expect(window.localStorage.getItem(TOASTER_COLLAPSED_KEY)).toBe('true');
    unmount();
    render(<Toaster />);
    expect(region()).toHaveClass('is-collapsed');
    advance(3000);
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    act(() => { notify({ kind: 'info', toast: true, title: 'Again' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Expand notifications' }));
    expect(region()).not.toHaveClass('is-collapsed');
    expect(document.querySelector('.toaster-list')).not.toHaveAttribute('inert');
  });
});

describe('clampToasterOffset', () => {
  it('pins a stack larger than the viewport to its top-left edge', () => {
    const rect = { left: 10, top: 20, right: 2010, bottom: 2020 };
    expect(clampToasterOffset({ x: 50, y: 50 }, { x: 0, y: 0 }, rect, { width: 800, height: 600 })).toEqual({ x: -10, y: -20 });
  });
});