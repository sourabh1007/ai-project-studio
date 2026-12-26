import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Tooltip } from './tooltip.js';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('describes keyboard-focused controls, dismisses on Escape without dismissing the parent, and restores descriptions', () => {
  const parentKey = vi.fn();
  render(<div onKeyDown={parentKey}>
    <Tooltip label="Open side by side"><button aria-label="Split" aria-describedby="existing">Icon</button></Tooltip>
  </div>);
  const button = screen.getByRole('button');
  act(() => button.focus());
  const tooltip = screen.getByRole('tooltip');
  expect(button).toHaveAttribute('aria-describedby', `existing ${tooltip.id}`);
  fireEvent.keyDown(button, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  expect(button).toHaveAttribute('aria-describedby', 'existing');
  expect(parentKey).not.toHaveBeenCalled();
});

it('delays pointer tooltips, lets the pointer reach the bubble, and dismisses on scroll or blur', () => {
  vi.useFakeTimers();
  render(<Tooltip label="Details"><button>Info</button></Tooltip>);
  const button = screen.getByRole('button');
  fireEvent.mouseEnter(button);
  act(() => vi.advanceTimersByTime(299));
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1));
  const bubble = screen.getByRole('tooltip');
  fireEvent.mouseLeave(button);
  fireEvent.mouseEnter(bubble);
  act(() => vi.advanceTimersByTime(200));
  expect(bubble).toBeInTheDocument();
  fireEvent.scroll(window);
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  act(() => button.focus());
  expect(screen.getByRole('tooltip')).toBeInTheDocument();
  act(() => button.blur());
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
});

it('keeps tooltips inside the active fullscreen element', () => {
  const { container } = render(<Tooltip label="Exit fullscreen"><button>Exit</button></Tooltip>);
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: container });
  try {
    act(() => screen.getByRole('button').focus());
    expect(container.contains(screen.getByRole('tooltip'))).toBe(true);
  } finally {
    Reflect.deleteProperty(document, 'fullscreenElement');
  }
});

it('places the bubble above a trigger with room and re-shows it when re-entered while fading out', () => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-tooltip', '200ms');
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 100, right: 140, width: 40, height, x: 100, y: top, toJSON: () => ({}) });
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.getAttribute('role') === 'tooltip' ? rect(0, 20) as DOMRect : rect(300, 24) as DOMRect;
  };
  try {
    render(<Tooltip label="Above"><button>Target</button></Tooltip>);
    act(() => screen.getByRole('button').focus());
    const bubble = screen.getByRole('tooltip');
    expect(bubble).toHaveAttribute('data-side', 'top');
    act(() => screen.getByRole('button').blur());
    expect(bubble).toHaveClass('is-exiting');
    fireEvent.mouseEnter(bubble);
    expect(screen.getByRole('tooltip')).not.toHaveClass('is-exiting');
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
    document.documentElement.style.removeProperty('--motion-tooltip');
  }
});

it('places rail tooltips to the right of the trigger and falls back when there is no room', () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  const original = HTMLElement.prototype.getBoundingClientRect;
  let triggerLeft = 4;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.getAttribute('role') === 'tooltip' ? rect(0, 0, 80, 20) : rect(triggerLeft, 300, 40, 40);
  };
  try {
    render(<Tooltip placement="right" label="Usage"><button>U</button></Tooltip>);
    act(() => screen.getByRole('button').focus());
    const bubble = screen.getByRole('tooltip');
    expect(bubble).toHaveAttribute('data-side', 'right');
    expect(bubble.style.left).toBe('52px');
    expect(bubble.style.top).toBe('310px');
    act(() => screen.getByRole('button').blur());
    triggerLeft = window.innerWidth - 50;
    act(() => screen.getByRole('button').focus());
    expect(screen.getByRole('tooltip')).toHaveAttribute('data-side', 'top');
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
  }
});
