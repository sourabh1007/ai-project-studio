import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommandPalette } from './command-palette.js';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  document.documentElement.style.removeProperty('--motion-overlay-duration');
  vi.useRealTimers();
});

it('links combobox selection to options, supports keyboard navigation and reports an empty result', () => {
  const run = vi.fn();
  const close = vi.fn();
  const commands = [
    { id: 'one', title: 'First command', run },
    { id: 'two', title: 'Second command', run },
  ];
  render(<CommandPalette open commands={commands} onClose={close} />);
  const search = screen.getByRole('combobox');
  expect(search).toHaveFocus();
  expect(search).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
  expect(search).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[0].id);
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(search).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[1].id);
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(run).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  fireEvent.change(search, { target: { value: 'unmatched' } });
  expect(screen.getByRole('status')).toHaveTextContent('No matching commands');
  expect(search).not.toHaveAttribute('aria-activedescendant');
  expect(search).toHaveAttribute('aria-expanded', 'false');
});

it('supports pointer activation and retains focus ownership through a reversible close transition', () => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty('--motion-overlay-duration', '200ms');
  const run = vi.fn();
  const close = vi.fn();
  const commands = [{ id: 'one', title: 'First command', run }];
  const view = render(<><button>Launcher</button><CommandPalette open={false} commands={commands} onClose={close} /></>);
  const launcher = screen.getByRole('button', { name: 'Launcher' });
  launcher.focus();
  view.rerender(<><button>Launcher</button><CommandPalette open commands={commands} onClose={close} /></>);
  fireEvent.click(screen.getByRole('option'));
  expect(run).toHaveBeenCalledOnce();
  view.rerender(<><button>Launcher</button><CommandPalette open={false} commands={commands} onClose={close} /></>);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(100));
  view.rerender(<><button>Launcher</button><CommandPalette open commands={commands} onClose={close} /></>);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByRole('combobox')).toHaveFocus();
  view.rerender(<><button>Launcher</button><CommandPalette open={false} commands={commands} onClose={close} /></>);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(launcher).toHaveFocus();
});

it('wraps arrow navigation, shows sections and shortcuts, and closes on Escape or an outside press', () => {
  const run = vi.fn();
  const close = vi.fn();
  const commands = [
    { id: 'one', title: 'First command', section: 'Go to', shortcut: 'Ctrl+1', run },
    { id: 'two', title: 'Second command', run },
  ];
  render(<CommandPalette open commands={commands} onClose={close} />);
  const search = screen.getByRole('combobox');
  const options = () => screen.getAllByRole('option');
  expect(screen.getByText('Go to')).toBeInTheDocument();
  expect(screen.getByText('Ctrl+1')).toBeInTheDocument();
  fireEvent.keyDown(search, { key: 'ArrowUp' });
  expect(search).toHaveAttribute('aria-activedescendant', options()[1].id);
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(search).toHaveAttribute('aria-activedescendant', options()[0].id);
  fireEvent.mouseEnter(options()[1]);
  expect(search).toHaveAttribute('aria-activedescendant', options()[1].id);
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  options()[1].dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  fireEvent.keyDown(search, { key: 'Tab' });
  fireEvent.mouseDown(screen.getByRole('dialog'));
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(search, { key: 'Escape' });
  fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
  expect(close).toHaveBeenCalledTimes(2);
  fireEvent.change(search, { target: { value: 'zzz' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'ArrowUp' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(run).not.toHaveBeenCalled();
});

it('groups results under section headers with icons, and walks groups in display order', () => {
  const run = vi.fn();
  const commands = [
    { id: 'a', title: 'Open Usage', section: 'Navigation', run },
    { id: 'b', title: 'Toggle Theme', section: 'Appearance', run },
    { id: 'c', title: 'Open Skills', section: 'Navigation', icon: <span data-testid="custom-icon" />, run },
    { id: 'd', title: 'Mystery', section: 'Other', run },
    { id: 'e', title: 'Loose', run },
  ];
  render(<CommandPalette open commands={commands} onClose={vi.fn()} />);
  const groups = screen.getAllByRole('group');
  expect(groups.map((group) => group.getAttribute('aria-labelledby') && document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent))
    .toEqual(['Navigation', 'Appearance', 'Other', 'Commands']);
  // Same-section commands sit together; the flattened order drives keyboard nav.
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(
    ['Open Usage', 'Open Skills', 'Toggle Theme', 'Mystery', 'Loose']);
  expect(screen.getByTestId('custom-icon')).toBeInTheDocument();
  expect(document.querySelectorAll('.cmdk-item-icon svg').length).toBe(4);
  const search = screen.getByRole('combobox');
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(run).toHaveBeenCalledOnce();
});
