import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RichSelect } from './rich-select.js';

afterEach(cleanup);

function renderSelect(value = 'b') {
  const onChange = vi.fn();
  render(<><button>Outside</button><RichSelect label="Font" value={value} onChange={onChange}
    groups={[{ label: 'Sans', options: ['a', 'b'] }, { options: ['c'] }]}
    optionLabel={(option) => `Font ${option.toUpperCase()}`}
    renderOption={(option) => <span>{`Sample ${option}`}</span>} /></>);
  return { onChange, trigger: screen.getByRole('button', { name: `Font: Font ${value.toUpperCase()}` }) };
}

it('shows samples in grouped options and selects with the mouse', () => {
  const { onChange, trigger } = renderSelect();
  expect(trigger).toHaveTextContent('Sample b');
  fireEvent.click(trigger);
  const list = screen.getByRole('listbox', { name: 'Font' });
  expect(list).toHaveFocus();
  expect(within(list).getByRole('group', { name: 'Sans' })).toBeInTheDocument();
  expect(within(list).getByRole('option', { name: 'Font B' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.pointerEnter(within(list).getByRole('option', { name: 'Font C' }));
  expect(list).toHaveAttribute('aria-activedescendant', within(list).getByRole('option', { name: 'Font C' }).id);
  fireEvent.click(within(list).getByRole('option', { name: 'Font C' }));
  expect(onChange).toHaveBeenCalledWith('c');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('supports keyboard navigation, Escape, Tab and outside clicks without changing the value', () => {
  const { onChange, trigger } = renderSelect('a');
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  let list = screen.getByRole('listbox');
  const activeName = () => document.getElementById(list.getAttribute('aria-activedescendant')!)!.getAttribute('aria-label');
  expect(activeName()).toBe('Font A');
  fireEvent.keyDown(list, { key: 'ArrowUp' });
  expect(activeName()).toBe('Font A');
  fireEvent.keyDown(list, { key: 'End' });
  fireEvent.keyDown(list, { key: 'ArrowDown' });
  expect(activeName()).toBe('Font C');
  fireEvent.keyDown(list, { key: 'Home' });
  fireEvent.keyDown(list, { key: 'ArrowDown' });
  fireEvent.keyDown(list, { key: 'Enter' });
  expect(onChange).toHaveBeenLastCalledWith('b');
  fireEvent.keyDown(trigger, { key: 'ArrowUp' });
  list = screen.getByRole('listbox');
  fireEvent.keyDown(list, { key: ' ' });
  expect(onChange).toHaveBeenLastCalledWith('a');
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'x' });
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Tab' });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(trigger);
  fireEvent.pointerDown(screen.getByRole('listbox'));
  expect(screen.getByRole('listbox')).toBeInTheDocument();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }));
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.keyDown(trigger, { key: 'a' });
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(onChange).toHaveBeenCalledTimes(2);
});

it('scrolls the active option into view where the browser supports it', () => {
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  try {
    const { trigger } = renderSelect('c');
    fireEvent.click(trigger);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});
