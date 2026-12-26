import { afterEach, expect, it, vi } from 'vitest';
import { focusViewHeading } from './view-focus.js';

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

function mountView(view: string, withHeading: boolean): HTMLElement {
  const main = document.createElement('main');
  main.id = 'main-content';
  main.tabIndex = -1;
  const container = document.createElement('div');
  container.dataset.view = view;
  if (withHeading) {
    const heading = document.createElement('h1');
    heading.textContent = 'Usage';
    container.append(heading);
  }
  main.append(container);
  document.body.append(main);
  return container;
}

it('focuses the new view heading programmatically without a visible ring class missing', () => {
  vi.useFakeTimers();
  mountView('usage', true);
  focusViewHeading('usage');
  vi.advanceTimersByTime(0);
  const heading = document.querySelector('h1')!;
  expect(document.activeElement).toBe(heading);
  expect(heading).toHaveAttribute('tabindex', '-1');
  expect(heading).toHaveClass('view-heading');
});

it('keeps an existing tabindex and waits for a lazily rendered heading', () => {
  vi.useFakeTimers();
  const container = mountView('skills', false);
  focusViewHeading('skills');
  vi.advanceTimersByTime(60);
  const heading = document.createElement('h1');
  heading.tabIndex = 0;
  container.append(heading);
  vi.advanceTimersByTime(60);
  expect(document.activeElement).toBe(heading);
  expect(heading.tabIndex).toBe(0);
});

it('falls back to the main landmark when the view never renders a heading', () => {
  vi.useFakeTimers();
  mountView('agents', false);
  focusViewHeading('agents');
  vi.advanceTimersByTime(2_000);
  expect(document.activeElement).toBe(document.getElementById('main-content'));
  // An unknown view (no container) and no landmark at all are both harmless.
  focusViewHeading('missing');
  vi.advanceTimersByTime(2_000);
  document.body.replaceChildren();
  focusViewHeading('missing');
  vi.advanceTimersByTime(2_000);
  expect(document.activeElement).toBe(document.body);
});

it('leaves focus alone when the view focused something itself, a dialog is open, or it was cancelled', () => {
  vi.useFakeTimers();
  const container = mountView('workspace', true);
  const terminal = document.createElement('textarea');
  container.append(terminal);
  terminal.focus();
  focusViewHeading('workspace');
  vi.advanceTimersByTime(0);
  expect(document.activeElement).toBe(terminal);

  terminal.blur();
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  document.body.append(dialog);
  focusViewHeading('workspace');
  vi.advanceTimersByTime(0);
  expect(document.activeElement).toBe(document.body);
  dialog.remove();

  const cancel = focusViewHeading('workspace');
  cancel();
  vi.advanceTimersByTime(100);
  expect(document.activeElement).toBe(document.body);
});
