import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { playExitGhost, REDUCED_MOTION_MAX_MS, useAnimatedPresence, useMotion } from './use-motion.js';
import { Disclosure } from '../components/disclosure.js';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-motion');
  document.documentElement.style.removeProperty('--motion-panel-duration');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('follows live OS and app preferences, with Off taking precedence', async () => {
  let change = () => {};
  const media = { matches: false, addEventListener: vi.fn((_event: string, listener: () => void) => { change = listener; }), removeEventListener: vi.fn() };
  vi.stubGlobal('matchMedia', () => media);
  function Example() { return <div>{useMotion()}</div>; }
  const view = render(<Example />);
  expect(screen.getByText('full')).toBeInTheDocument();
  act(() => { media.matches = true; change(); });
  expect(screen.getByText('reduced')).toBeInTheDocument();
  await act(async () => document.documentElement.setAttribute('data-motion', 'off'));
  expect(screen.getByText('off')).toBeInTheDocument();
  await act(async () => {
    media.matches = false;
    document.documentElement.setAttribute('data-motion', 'reduced');
  });
  expect(screen.getByText('reduced')).toBeInTheDocument();
  view.unmount();
  expect(media.removeEventListener).toHaveBeenCalled();
});

it.each(['220ms', '.22s'])('retains closing panels for %s, cancels reversed exits and follows motion changes', async (duration) => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-panel-duration', duration);
  const exited = vi.fn();
  function Example({ open }: { open: boolean }) {
    const { present, exiting } = useAnimatedPresence(open, '--motion-panel-duration', exited);
    return present ? <div>{exiting ? 'Closing' : 'Open'}</div> : null;
  }
  const view = render(<Example open />);
  view.rerender(<Example open={false} />);
  expect(screen.getByText('Closing')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(100));
  view.rerender(<Example open />);
  act(() => vi.advanceTimersByTime(220));
  expect(screen.getByText('Open')).toBeInTheDocument();
  expect(exited).not.toHaveBeenCalled();
  view.rerender(<Example open={false} />);
  act(() => vi.advanceTimersByTime(220));
  expect(screen.queryByText('Closing')).not.toBeInTheDocument();
  expect(exited).toHaveBeenCalledTimes(1);
  view.rerender(<Example open />);
  view.rerender(<Example open={false} />);
  await act(async () => document.documentElement.setAttribute('data-motion', 'off'));
  expect(screen.queryByText('Closing')).not.toBeInTheDocument();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps disclosure children inert during exit and preserves their content across reversal', () => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-panel-duration', '220ms');
  render(<Disclosure summary="Details"><input aria-label="Detail value" /></Disclosure>);
  const summary = screen.getByText('Details');
  const details = summary.closest('details')!;
  expect(details).not.toHaveAttribute('open');
  fireEvent.click(summary);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Preserved' } });
  fireEvent.click(summary);
  expect(summary).toHaveAttribute('aria-expanded', 'false');
  expect(details).toHaveAttribute('open');
  expect(input.closest('.disclosure-grid')).toHaveAttribute('inert');
  fireEvent.click(summary);
  expect(input).toHaveValue('Preserved');
  expect(input.closest('.disclosure-grid')).not.toHaveAttribute('inert');
  fireEvent.click(summary);
  act(() => vi.advanceTimersByTime(220));
  expect(details).not.toHaveAttribute('open');
});

it('plays a non-interactive exit ghost only for connected, media-free surfaces unless motion is off', () => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-modal-exit', '0.2s');
  const host = document.createElement('div');
  document.body.append(host);
  const node = document.createElement('div');
  node.id = 'dialog';
  node.className = 'modal is-exiting';
  host.append(node);
  playExitGhost(null, '--motion-modal-exit', 'full');
  playExitGhost(document.createElement('div'), '--motion-modal-exit', 'full');
  playExitGhost(node, '--motion-modal-exit', 'off');
  expect(host.children).toHaveLength(1);
  // Reduced motion keeps a short fade capped at 120ms.
  playExitGhost(node, '--motion-modal-exit', 'reduced');
  expect(host.children).toHaveLength(2);
  vi.advanceTimersByTime(REDUCED_MOTION_MAX_MS + 50);
  expect(host.children).toHaveLength(1);
  playExitGhost(node, '--motion-modal-exit', 'full');
  const ghost = host.children[1] as HTMLElement;
  expect(ghost).toHaveAttribute('aria-hidden', 'true');
  expect(ghost.id).toBe('');
  expect(ghost.className).toBe('modal is-exiting');
  vi.advanceTimersByTime(250);
  expect(host.children).toHaveLength(1);
  node.append(document.createElement('iframe'));
  playExitGhost(node, '--motion-modal-exit', 'full');
  expect(host.children).toHaveLength(1);
  node.replaceChildren();
  document.documentElement.style.setProperty('--motion-modal-exit', '0ms');
  playExitGhost(node, '--motion-modal-exit', 'full');
  expect(host.children).toHaveLength(1);
  document.documentElement.style.removeProperty('--motion-modal-exit');
  host.remove();
  vi.useRealTimers();
});

it('shortens exits to a 120ms fade under reduced motion', () => {
  vi.useFakeTimers();
  document.documentElement.setAttribute('data-motion', 'reduced');
  document.documentElement.style.setProperty('--motion-panel-duration', '300ms');
  function Example({ open }: { open: boolean }) {
    const { present } = useAnimatedPresence(open, '--motion-panel-duration');
    return present ? <div>Panel</div> : null;
  }
  const view = render(<Example open />);
  view.rerender(<Example open={false} />);
  act(() => vi.advanceTimersByTime(REDUCED_MOTION_MAX_MS - 1));
  expect(screen.getByText('Panel')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByText('Panel')).not.toBeInTheDocument();
});

it('removes a closing surface immediately when motion is off', async () => {
  const { renderHook } = await import('@testing-library/react');
  document.documentElement.setAttribute('data-motion', 'off');
  document.documentElement.style.setProperty('--motion-panel-duration', '300ms');
  const exited = vi.fn();
  const { result, rerender } = renderHook(({ open }) => useAnimatedPresence(open, '--motion-panel-duration', exited), {
    initialProps: { open: true },
  });
  rerender({ open: false });
  expect(result.current.present).toBe(false);
  expect(exited).toHaveBeenCalledOnce();
});

it('removes a closing surface immediately when its duration token is missing', async () => {
  const { renderHook } = await import('@testing-library/react');
  const exited = vi.fn();
  const { result, rerender } = renderHook(({ open }) => useAnimatedPresence(open, '--motion-tooltip', exited), {
    initialProps: { open: true },
  });
  rerender({ open: false });
  expect(result.current.present).toBe(false);
  expect(exited).toHaveBeenCalledOnce();
});
