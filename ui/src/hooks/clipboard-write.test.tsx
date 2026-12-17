import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { copyText, CLIPBOARD_RESULT_EVENT } from './clipboard-write.js';
import { useGlobalClipboard } from './use-global-clipboard.js';
import type { ClipboardResult } from '../lib/clipboard.js';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  delete (window as unknown as { desktop?: unknown }).desktop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function bridge(native: unknown) {
  (window as unknown as { desktop: unknown }).desktop = { copyText: native };
}
function Input() {
  const error = useGlobalClipboard();
  return <><input defaultValue="hello" /><span role="alert">{error}</span></>;
}

describe('clipboard DOM adapters', () => {
  it('reports only final native outcomes, without contents or an early success', async () => {
    let resolve!: (result: ClipboardResult) => void;
    bridge(() => new Promise<ClipboardResult>((done) => { resolve = done; }));
    const listener = vi.fn();
    window.addEventListener(CLIPBOARD_RESULT_EVENT, listener);
    const promise = copyText('private');
    expect(listener).not.toHaveBeenCalled();
    resolve({ ok: false, error: 'too-large', writeState: 'not-written' });
    await promise;
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(listener.mock.calls[0][0].detail)).not.toContain('private');
    window.removeEventListener(CLIPBOARD_RESULT_EVENT, listener);
  });
  it('owns first shortcut and menu copy; cut remains an atomic browser action', async () => {
    const native = vi.fn(async () => ({ ok: true }));
    bridge(native);
    const { container } = render(<Input />);
    const field = container.querySelector('input')!;
    field.focus();
    field.setSelectionRange(0, 5);
    const key = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { field.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    expect(native.mock.calls).toEqual([['hello']]);
    const menu = new Event('copy', { bubbles: true, cancelable: true });
    await act(async () => { field.dispatchEvent(menu); });
    expect(menu.defaultPrevented).toBe(true);
    expect(native).toHaveBeenCalledTimes(2);
    const cut = new KeyboardEvent('keydown', { key: 'x', ctrlKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(cut);
    expect(cut.defaultPrevented).toBe(false);
    expect(native).toHaveBeenCalledTimes(2);
  });
  it('shows native failure and never tries a second writer after rejected IPC', async () => {
    bridge(async () => { throw new Error('IPC lost'); });
    const browser = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText: browser } });
    const { container, getByRole } = render(<Input />);
    const field = container.querySelector('input')!;
    field.focus();
    field.setSelectionRange(0, 5);
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(getByRole('alert').textContent).toContain('write-unacknowledged');
    expect(browser).not.toHaveBeenCalled();
  });
  it.each(['focus', 'unmount', 'blur'] as const)('does not run deferred legacy fallback after %s', async (change) => {
    let reject!: (error: unknown) => void;
    vi.stubGlobal('navigator', { clipboard: { writeText: () => new Promise<void>((_, fail) => { reject = fail; }) } });
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const promise = copyText('x');
    if (change === 'unmount') field.remove();
    else if (change === 'blur') window.dispatchEvent(new Event('blur'));
    else {
      const other = document.createElement('input');
      document.body.appendChild(other);
      other.focus();
      field.focus();
    }
    reject(new DOMException('denied', 'NotAllowedError'));
    expect(await promise).toMatchObject({ ok: false, error: 'target-changed' });
    expect(exec).not.toHaveBeenCalled();
  });
  it('uses safe permission fallback once and restores the focused input', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new DOMException('', 'NotAllowedError'); } } });
    const { container } = render(<Input />);
    const field = container.querySelector('input')!;
    field.focus();
    field.setSelectionRange(1, 4);
    const exec = vi.fn(() => {
      document.activeElement!.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }));
      return true;
    });
    document.execCommand = exec;
    await act(async () => { expect(await copyText('x')).toEqual({ ok: true }); });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(1);
    expect(document.querySelector('textarea')).toBeNull();
  });
  it('reports browser ambiguity and legacy false/throw without false success', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('unknown'); } } });
    expect(await copyText('x')).toMatchObject({ ok: false, writeState: 'unknown' });
    vi.stubGlobal('navigator', {});
    document.execCommand = vi.fn(() => false);
    expect(await copyText('x')).toMatchObject({ ok: false, error: 'unavailable' });
    document.execCommand = vi.fn(() => { throw new Error('failed'); });
    expect(await copyText('x')).toMatchObject({ ok: false, error: 'legacy-write-failed' });
    expect(document.querySelector('textarea')).toBeNull();
  });
  it('leaves terminal, already-handled and empty copies alone and copies document selections', async () => {
    const native = vi.fn(async () => ({ ok: true }));
    bridge(native);
    const { container } = render(<><Input /><div className="xterm"><span>term</span></div><p>page text</p><textarea defaultValue="notes" /></>);
    const fire = (target: Element, init: EventInit = {}) => {
      const event = new Event('copy', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      return event;
    };
    await act(async () => { fire(container.querySelector('.xterm span')!); });
    const handled = new Event('copy', { bubbles: true, cancelable: true });
    handled.preventDefault();
    await act(async () => { container.querySelector('p')!.dispatchEvent(handled); });
    (document.activeElement as HTMLElement | null)?.blur();
    vi.spyOn(window, 'getSelection').mockReturnValueOnce(null);
    expect(fire(container.querySelector('p')!).defaultPrevented).toBe(false);
    expect(native).not.toHaveBeenCalled();
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'page text' } as Selection);
    await act(async () => { fire(container.querySelector('p')!); });
    expect(native).toHaveBeenLastCalledWith('page text');
    const area = container.querySelector('textarea')!;
    area.focus();
    area.setSelectionRange(0, 5);
    await act(async () => { fire(area); });
    expect(native).toHaveBeenLastCalledWith('notes');
  });
  it('marks only the synchronous transfer to the fallback textarea as internal', async () => {
    const { isInternalClipboardFocusTransfer } = await import('./clipboard-write.js');
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new DOMException('', 'NotSupportedError'); } } });
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const internal: boolean[] = [];
    field.addEventListener('focusout', (event) => internal.push(isInternalClipboardFocusTransfer(event)));
    document.execCommand = vi.fn(() => true);
    expect(await copyText('x')).toEqual({ ok: true });
    expect(internal).toEqual([true]);
    field.blur();
    expect(internal).toEqual([true, false]);
  });
  it('copies without a document selection and when the focused element disappears', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new DOMException('', 'SecurityError'); } } });
    expect(await copyText('x')).toMatchObject({ ok: false, error: 'browser-write-failed' });
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => undefined } });
    expect(await copyText('x')).toEqual({ ok: true });
    vi.stubGlobal('navigator', {});
    vi.spyOn(window, 'getSelection').mockReturnValue(null);
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    document.execCommand = vi.fn(() => { field.remove(); return true; });
    expect(await copyText('x')).toEqual({ ok: true });
    expect(document.querySelector('textarea')).toBeNull();
  });
});
