import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToasts, getToasts, notify } from '../lib/toasts.js';
import { Toaster } from './toaster.js';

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
    act(() => { notify({ kind: 'success', title: 'Saved', message: 'Settings updated' }); });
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
    act(() => { notify({ kind: 'info', title: 'Heads up' }); });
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
    advance(5000);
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
    advance(5999);
    expect(screen.getByText('Saving failed')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Saving failed')).not.toBeInTheDocument();
  });

  it('keeps critical errors until dismissed and runs actions once', () => {
    render(<Toaster />);
    const onSelect = vi.fn();
    act(() => {
      notify({ kind: 'error', title: 'Clone failed', critical: true });
      notify({ kind: 'info', title: 'Update ready', action: { label: 'Restart', onSelect } });
    });
    expect(screen.getByText('Clone failed').closest('.toast')?.querySelector('.toast-progress')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByText('Update ready')).not.toBeInTheDocument();
    advance(60_000);
    expect(screen.getByText('Clone failed')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('alert'), { key: 'Escape' });
    expect(screen.queryByText('Clone failed')).not.toBeInTheDocument();
  });
});
