import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
vi.mock('./terminal-permissions.js', () => ({
  TerminalPermissions: (props: { onChanged(): void }) => { h.permissions = props; return null; },
  TERMINAL_PERMISSION_CHANGED: 'studio:terminal-permission-changed',
}));

// Shared holder captured across the hoisted vi.mock factory and the test body.
const h = vi.hoisted(() => ({
  // The most recently constructed mock Terminal instance.
  term: null as null | {
    rows: number;
    cols: number;
    options: Record<string, unknown>;
    modes: { bracketedPasteMode: boolean };
    refresh: ReturnType<typeof import('vitest').vi.fn>;
    reset: ReturnType<typeof import('vitest').vi.fn>;
    scrollHandlers: Array<() => void>;
    renderHandlers: Array<() => void>;
    lines: string[];
    selectionHandlers: Array<() => void>;
    dataHandlers: Array<(data: string) => void>;
    oscHandlers: Record<number, (data: string) => boolean>;
    csiHandlers: Record<string, (params: Array<number | number[]>) => boolean>;
    keyHandler: ((event: KeyboardEvent) => boolean) | null;
    getSelection: ReturnType<typeof import('vitest').vi.fn>;
    hasSelection: ReturnType<typeof import('vitest').vi.fn>;
    clearSelection: ReturnType<typeof import('vitest').vi.fn>;
    focus: ReturnType<typeof import('vitest').vi.fn>;
    paste: ReturnType<typeof import('vitest').vi.fn>;
    write: ReturnType<typeof import('vitest').vi.fn>;
    writeCallbacks: Array<() => void>;
    resize: ReturnType<typeof import('vitest').vi.fn>;
  },
  webgl: null as null | {
    clearTextureAtlas: ReturnType<typeof import('vitest').vi.fn>;
  },
  fit: null as null | { fit: ReturnType<typeof import('vitest').vi.fn> },
  ws: null as null | {
    readyState: number;
    send: ReturnType<typeof import('vitest').vi.fn>;
    onopen: (() => void) | null;
    onmessage: ((event: { data: string }) => void) | null;
    onclose: ((event: { code: number }) => void) | null;
    onerror: (() => void) | null;
  },
  resizeCallbacks: [] as Array<() => void>,
  permissions: null as null | { onChanged(): void },
  webLinks: null as null | ((event: unknown, uri: string) => void),
}));

vi.mock('@xterm/xterm', () => {
  const disposable = () => ({ dispose: () => {} });
  class MockTerminal {
    rows = 24;
    cols = 80;
    options: Record<string, unknown> = {};
    modes = { bracketedPasteMode: true };
    refresh = vi.fn();
    scrollHandlers: Array<() => void> = [];
    selectionHandlers: Array<() => void> = [];
    dataHandlers: Array<(data: string) => void> = [];
    oscHandlers: Record<number, (data: string) => boolean> = {};
    csiHandlers: Record<string, (params: Array<number | number[]>) => boolean> = {};
    parser = {
      registerOscHandler: vi.fn(
        (ident: number, cb: (data: string) => boolean) => {
          this.oscHandlers[ident] = cb;
          return disposable();
        },
      ),
      registerCsiHandler: vi.fn(
        (id: { prefix?: string; final: string }, cb: (params: Array<number | number[]>) => boolean) => {
          this.csiHandlers[`${id.prefix ?? ''}${id.final}`] = cb;
          return disposable();
        },
      ),
    };
    keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      h.term = this;
    }
    loadAddon = vi.fn();
    textarea: HTMLTextAreaElement | null = null;
    open = vi.fn((host: HTMLElement) => {
      this.textarea = document.createElement('textarea');
      this.textarea.className = 'xterm';
      host.appendChild(this.textarea);
    });
    onData = vi.fn((cb: (data: string) => void) => {
      this.dataHandlers.push(cb);
      return disposable();
    });
    onSelectionChange = vi.fn((cb: () => void) => {
      this.selectionHandlers.push(cb);
      return disposable();
    });
    onScroll = vi.fn((cb: () => void) => {
      this.scrollHandlers.push(cb);
      return disposable();
    });
    renderHandlers: Array<() => void> = [];
    onRender = vi.fn((cb: () => void) => {
      this.renderHandlers.push(cb);
      return disposable();
    });
    onResize = vi.fn(() => disposable());
    lines: string[] = [];
    buffer = { active: {
      viewportY: 0,
      getLine: (y: number) => (y < this.lines.length ? { translateToString: () => this.lines[y] } : undefined),
    } };
    getSelection = vi.fn(() => '');
    hasSelection = vi.fn(() => false);
    clearSelection = vi.fn();
    reset = vi.fn();
    paste = vi.fn();
    focus = vi.fn(() => this.textarea?.focus());
    writeCallbacks: Array<() => void> = [];
    write = vi.fn((_data: string, callback?: () => void) => {
      if (callback) {
        this.writeCallbacks.push(callback);
      }
    });
    resize = vi.fn((cols: number, rows: number) => { this.cols = cols; this.rows = rows; });
    attachCustomKeyEventHandler = vi.fn(
      (cb: (event: KeyboardEvent) => boolean) => {
        this.keyHandler = cb;
      },
    );
    dispose = vi.fn();
  }
  return { Terminal: MockTerminal };
});

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn();
    constructor() {
      h.fit = this;
    }
  },
}));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    dispose = vi.fn();
    constructor(handler: (event: unknown, uri: string) => void) {
      h.webLinks = handler;
    }
  },
}));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    clearTextureAtlas = vi.fn();
    onContextLoss = vi.fn();
    dispose = vi.fn();
    constructor() {
      h.webgl = this;
    }
  },
}));

class MockWebSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor() {
    h.ws = this;
  }
}

import { GEOMETRY_REASSERT_MS, TerminalView } from './terminal-view.js';
import { Modal } from './ui.js';
import { attachmentPasteText, type ClipboardAttachmentResult } from '../lib/clipboard.js';
import * as preferenceHooks from '../hooks/use-ui-preferences.js';
import { DEFAULT_UI_PREFERENCES } from '../lib/ui-preferences.js';
import { INLINE_PASTE_BYTES, MAX_TEXT_PASTE_BYTES, TEXT_PASTE_TIMEOUT_MS } from '../lib/terminal-paste.js';
import { attachmentFailureMessage } from '../lib/clipboard.js';
import { requestTerminalInsert } from '../lib/terminal-insert.js';
import { takeWorkspaceActions } from '../lib/ide-commands.js';
import * as activity from '../lib/activity.js';
import { getNotificationCenter } from '../lib/notification-center.js';

describe('TerminalView scrollback repaint', () => {
  beforeEach(() => {
    h.term = null;
    h.webgl = null;
    h.fit = null;
    h.ws = null;
    h.resizeCallbacks = [];
    // jsdom reports clientWidth/clientHeight as 0, which makes safeFit bail out
    // before ever calling fit(); give the host real layout dimensions so fit
    // behavior can be exercised.
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 800,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 600,
    });
    delete (window as unknown as { desktop?: unknown }).desktop;
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('navigator', { userAgent: 'Windows NT' });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          h.resizeCallbacks.push(cb);
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function textPasteFixture(fetchImpl: ReturnType<typeof vi.fn>) {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchImpl);
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    term.paste.mockImplementation((text: string) => term.dataHandlers[0](text));
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
      }) });
    });
    ws.send.mockClear();
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (event: ClipboardEvent) => void;
    const paste = (text: string) => {
      const event = {
        preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: true,
        clipboardData: { getData: () => text, files: [], items: [] },
      } as unknown as ClipboardEvent;
      act(() => { onPaste(event); onPaste(event); });
    };
    const input = () => ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'input');
    return { view, term, ws, paste, input, onPaste };
  }

  it('reconnects only its own terminal after a confirmed permission change from session actions', async () => {
    render(<TerminalView sessionId="s1" />);
    const original = h.ws! as MockWebSocket;
    act(() => window.dispatchEvent(new CustomEvent('studio:terminal-permission-changed', {
      detail: { sessionId: 'another-session' },
    })));
    expect(h.ws).toBe(original);
    act(() => window.dispatchEvent(new CustomEvent('studio:terminal-permission-changed', {
      detail: { sessionId: 's1' },
    })));
    await waitFor(() => expect(h.ws).not.toBe(original));
    expect(original.close).toHaveBeenCalledOnce();
  });

  it('uses one clear-input icon without a toolbar or connected-status row, sending no interrupt or submission', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    expect(view.getByRole('button', { name: 'Clear input line' })).toBeDisabled();
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
    });
    ws.send.mockClear();
    expect(view.queryByRole('status')).toBeNull();
    expect(view.queryByRole('button', { name: 'Recall prompt' })).toBeNull();
    expect(view.container.querySelector('.terminal-input-controls')).toBeNull();
    expect(view.container.querySelectorAll('textarea')).toHaveLength(1);
    fireEvent.click(view.getByRole('button', { name: 'Clear input line' }));
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'input')
      .map((frame) => ({ data: frame.data, generation: frame.generation })))
      .toEqual([{ data: '\x01\x0b', generation: 1 }]);
    expect(view.container.querySelector('.terminal-host textarea')).toHaveFocus();
    expect(term.options.altClickMovesCursor).toBe(false);
    act(() => ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'reconnecting', generation: 2 }) }));
    expect(view.getByRole('button', { name: 'Clear input line' })).toBeDisabled();
  });

  it('leaves native cursor positioning and visibility untouched across focus changes without an inactive caret', () => {
    const view = render(<><button>Outside terminal</button><TerminalView sessionId="s1" /></>);
    const term = h.term!;
    const ws = h.ws!;
    const frames = ['\x1b[?25l\x1b[4;1HWorking', '\x1b[8;3H\x1b[?25h'];
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
      }) });
      for (const data of frames) ws.onmessage?.({ data: JSON.stringify({ type: 'output', data }) });
    });
    view.getByRole('button', { name: 'Outside terminal' }).focus();
    expect(term.options.cursorInactiveStyle).toBe('none');
    expect(term.write.mock.calls.map(([data]) => data)).toEqual(frames);
    expect(term.reset).not.toHaveBeenCalled();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'input')).toEqual([]);
  });

  it('draws the caret only where repaints settle, never at intermediate spinner positions', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const show = term.csiHandlers['?h']!;
    const hide = term.csiHandlers['?l']!;
    term.write.mockClear();
    // Two ConPTY frames of one spinner update: parked on the spinner, then back.
    expect(hide([25])).toBe(false);
    expect(show([25])).toBe(true);
    act(() => { vi.advanceTimersByTime(20); });
    expect(hide([25])).toBe(false);
    expect(show([25])).toBe(true);
    act(() => { vi.advanceTimersByTime(59); });
    expect(term.write).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(term.write).toHaveBeenCalledWith('\x1b[?25;25h');
    expect(show([25, 25])).toBe(false);
    expect(show([1049])).toBe(false);
    show([25]);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens diagnostics only on demand and returns to a full-height console when closed', () => {
    const closed = vi.fn();
    const f = textPasteFixture(vi.fn());
    f.view.rerender(<TerminalView sessionId="s1" diagnosticsOpen onCloseDiagnostics={closed} />);
    expect(f.view.getByRole('region', { name: 'Session diagnostics' })).toBeInTheDocument();
    fireEvent.click(f.view.getByRole('button', { name: 'Session diagnostics' }));
    expect(closed).toHaveBeenCalledOnce();
    f.view.rerender(<TerminalView sessionId="s1" />);
    expect(f.view.queryByRole('status')).toBeNull();
    expect(f.view.queryByRole('region', { name: 'Session diagnostics' })).toBeNull();
    expect(f.input()).toEqual([]);
  });

  it.each([
    { agent: 'Windows NT', path: 'C:\\owned text\\paste.txt' },
    { agent: 'Macintosh; Intel Mac OS X', path: '/owned text/paste.txt' },
  ])('stores a large UTF-8 native paste and sends only a short reference without submitting on $agent', async ({ agent, path }) => {
    vi.stubGlobal('navigator', { userAgent: agent });
    const text = '\u{1f600}\u754ce\u0301\r\n'.repeat(12000);
    const fetchImpl = vi.fn(async () => ({
      ok: true, status: 201, json: async () => ({ sessionId: 's1', path, attachmentId: 'a1', bytes: new Blob([text]).size }),
    }));
    const f = textPasteFixture(fetchImpl);
    f.paste(text);
    expect(f.term.paste).not.toHaveBeenCalled();
    expect(f.term.options.disableStdin).not.toBe(true);
    expect(f.view.getByText(/Saving pasted text as a file/)).toBeTruthy();
    expect(f.view.getByRole('button', { name: 'Clear input line' })).toBeDisabled();
    act(() => {
      expect(f.term.keyHandler?.(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))).toBe(false);
      f.term.dataHandlers[0]('\r');
    });
    expect(f.input()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]).toMatchObject([
      '/api/sessions/s1/text-attachments', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' } },
    ]);
    const request = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((request[1].body as Blob).size).toBe(new Blob([text]).size);
    expect(f.term.paste).toHaveBeenCalledOnce();
    expect(f.term.paste.mock.calls[0][0]).toContain(path);
    expect(f.term.paste.mock.calls[0][0].length).toBeLessThan(INLINE_PASTE_BYTES);
    expect(JSON.stringify(f.ws.send.mock.calls)).not.toContain('\u{1f600}\u754c');
    expect(f.input().map((frame) => frame.data).join('')).toBe(f.term.paste.mock.calls[0][0]);
    expect(f.input().map((frame) => frame.data).join('')).not.toContain('\r');
    expect(f.term.options.disableStdin).not.toBe(true);
    act(() => f.term.dataHandlers[0]('\r'));
    expect(f.input().at(-1).data).toBe('\r');
  });

  it('uses the same file-backed route for right-click text paste', async () => {
    const text = 'p'.repeat(INLINE_PASTE_BYTES + 1);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ sessionId: 's1', path: 'C:\\owned\\paste.txt' }) }));
    const f = textPasteFixture(fetchImpl);
    Object.assign(window, { desktop: { readText: vi.fn(async () => text) } });
    await act(async () => {
      fireEvent.contextMenu(f.view.container.querySelector('textarea')!);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(f.term.paste).toHaveBeenCalledOnce();
    expect(f.term.paste.mock.calls[0][0]).toContain('C:\\owned\\paste.txt');
    expect(f.term.paste).not.toHaveBeenCalledWith(text);
  });

  it.each(['focus', 'blur', 'session', 'generation', 'disconnect', 'cancel', 'escape', 'timeout'] as const)(
    'cancels a pending large paste after %s and ignores its late success',
    async (change) => {
      let resolve!: (value: Response) => void;
      const fetchImpl = vi.fn(() => new Promise<Response>((done) => { resolve = done; }));
      const f = textPasteFixture(fetchImpl);
      f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      const signal = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].signal!;
      let other: HTMLInputElement | undefined;
      act(() => {
        if (change === 'focus') {
          other = document.createElement('input');
          document.body.appendChild(other);
          other.focus();
          f.view.container.querySelector('textarea')!.focus();
        } else if (change === 'blur') {
          window.dispatchEvent(new Event('blur'));
        } else if (change === 'session') {
          f.view.rerender(<TerminalView sessionId="s2" />);
        } else if (change === 'generation') {
          f.ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 2, inputLimit: 65536 }) });
        } else if (change === 'disconnect') {
          f.ws.onclose?.({ code: 1006 });
        } else if (change === 'cancel') {
          fireEvent.click(f.view.getByRole('button', { name: 'Cancel text paste' }));
        } else if (change === 'escape') {
          expect(f.term.keyHandler?.(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))).toBe(false);
        } else {
          vi.advanceTimersByTime(TEXT_PASTE_TIMEOUT_MS);
        }
      });
      expect(signal.aborted).toBe(true);
      await act(async () => { resolve({ ok: true, status: 201, json: async () => ({ sessionId: 's1', path: 'C:\\late.txt' }) } as Response); });
      expect(f.term.paste).not.toHaveBeenCalled();
      expect(h.term!.paste).not.toHaveBeenCalled();
      expect(f.input()).toEqual([]);
      expect(f.view.queryByText(/Saving pasted text as a file/)).toBeNull();
      other?.remove();
    },
  );

  it.each(['http', 'quota', 'network', 'wrong-session', 'bad-path', 'unicode-limit'] as const)(
    'reports %s failures without replaying raw text or exposing payloads',
    async (failure) => {
      const fetchImpl = vi.fn(async () => {
        if (failure === 'network') throw new Error('PRIVATE pasted contents');
        return {
          ok: failure !== 'http' && failure !== 'quota', status: failure === 'http' || failure === 'quota' ? 507 : 201,
          json: async () => failure === 'http' || failure === 'quota'
            ? { error: { message: 'PRIVATE pasted contents', ...(failure === 'quota' ? { code: 'quota' } : {}) } }
            : { sessionId: failure === 'wrong-session' ? 'other' : 's1', path: failure === 'bad-path' ? 'C:\\bad\npath' : 'C:\\owned.txt' },
        };
      });
      const f = textPasteFixture(fetchImpl);
      f.paste(failure === 'unicode-limit'
        ? '\u{1f600}'.repeat(MAX_TEXT_PASTE_BYTES / 4 + 1)
        : 'x'.repeat(INLINE_PASTE_BYTES + 1));
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect(f.view.getByRole('alert').textContent).not.toContain('PRIVATE');
      expect(f.term.paste).not.toHaveBeenCalled();
      expect(f.input()).toEqual([]);
      expect(f.term.options.disableStdin).not.toBe(true);
      if (failure === 'quota') expect(f.view.getByRole('alert').textContent).toContain('Settings > Diagnostics > Retained pasted text');
      if (failure === 'unicode-limit') expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('rejects extreme pastes before upload or full encoding and blocks unexpected bulk onData input', () => {
    const fetchImpl = vi.fn();
    const f = textPasteFixture(fetchImpl);
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    f.paste('x'.repeat(MAX_TEXT_PASTE_BYTES + 1));
    expect(encode).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(f.view.getByRole('alert').textContent).toContain('4 MiB');
    act(() => f.term.dataHandlers[0]('x'.repeat(INLINE_PASTE_BYTES + 13)));
    expect(f.input()).toEqual([]);
    expect(f.view.getByRole('alert').textContent).toContain('Large terminal input was blocked');
  });

  it('admits only one pending upload while keeping copy available and cancelling on Ctrl+C', async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
    const f = textPasteFixture(fetchImpl);
    f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    f.paste('other'.repeat(INLINE_PASTE_BYTES));
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(f.view.getByRole('alert').textContent).toContain('already being saved');
    act(() => {
      expect(f.term.keyHandler?.(new KeyboardEvent('keydown', { key: 'a', cancelable: true }))).toBe(false);
      expect(f.term.keyHandler?.(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true }))).toBe(false);
    });
    expect(f.term.options.disableStdin).not.toBe(true);
    expect(f.input()).toEqual([]);
    expect((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
  });

  it('continues device and cursor replies while file-backed paste pauses user input', async () => {
    const f = textPasteFixture(vi.fn(() => new Promise<Response>(() => {})));
    f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(f.term.options.disableStdin).not.toBe(true);
    act(() => {
      f.term.dataHandlers[0]('\x1b[?1;2c');
      f.term.dataHandlers[0]('\x1b[12;34R');
      f.term.dataHandlers[0]('typed while paused');
      f.term.dataHandlers[0]('\u65e5\u672c\u8a9e');
      expect(f.term.keyHandler?.(new KeyboardEvent('keydown', { key: 'Process', isComposing: true, cancelable: true }))).toBe(false);
      f.term.dataHandlers[0]('\r');
    });
    expect(f.input().map((frame) => frame.data)).toEqual(['\x1b[?1;2c', '\x1b[12;34R']);
  });

  it('surfaces inline native and right-click paste failures without uncaught errors or retry', async () => {
    const f = textPasteFixture(vi.fn());
    f.term.paste.mockImplementation(() => { throw new Error('PRIVATE delivery error'); });
    expect(() => f.paste('small')).not.toThrow();
    expect(f.view.getByRole('alert').textContent).toContain('delivery is unconfirmed');
    Object.assign(window, { desktop: { readText: async () => 'small right click' } });
    await act(async () => { fireEvent.contextMenu(f.view.container.querySelector('textarea')!); });
    expect(f.term.paste).toHaveBeenCalledTimes(2);
    expect(f.view.getByRole('alert').textContent).not.toContain('PRIVATE');
    expect(f.input()).toEqual([]);
  });

  it('re-arms display-scale monitoring and repaints at unchanged CSS dimensions without reconnecting', () => {
    vi.useFakeTimers();
    const listeners: Array<() => void> = [];
    const removers: Array<ReturnType<typeof vi.fn>> = [];
    const matchMedia = vi.fn((media: string) => {
      const removeEventListener = vi.fn();
      const resolution = media.startsWith('(resolution');
      if (resolution) removers.push(removeEventListener);
      return {
        media, matches: true, onchange: null,
        addEventListener: vi.fn((_type: string, callback: () => void) => { if (resolution) listeners.push(callback); }),
        removeEventListener, addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
      };
    });
    const lastResolutionQuery = () => matchMedia.mock.calls.map(([media]) => media)
      .filter((media) => media.startsWith('(resolution')).at(-1);
    vi.stubGlobal('matchMedia', matchMedia);
    vi.stubGlobal('devicePixelRatio', 1);
    const view = render(<TerminalView sessionId="s1" />);
    act(() => { vi.advanceTimersByTime(800); });
    const ws = h.ws;
    const font = h.term!.options.fontSize;
    h.fit!.fit.mockClear();
    h.webgl!.clearTextureAtlas.mockClear();
    h.term!.refresh.mockClear();
    expect(lastResolutionQuery()).toBe('(resolution: 1dppx)');
    vi.stubGlobal('devicePixelRatio', 1.5);
    act(() => { listeners[0](); vi.advanceTimersByTime(120); });
    expect(lastResolutionQuery()).toBe('(resolution: 1.5dppx)');
    expect(removers[0]).toHaveBeenCalledWith('change', listeners[0]);
    expect(h.fit!.fit).toHaveBeenCalledTimes(1);
    expect(h.webgl!.clearTextureAtlas).toHaveBeenCalled();
    expect(h.term!.refresh).toHaveBeenCalled();
    expect(h.ws).toBe(ws);
    expect(h.term!.options.fontSize).toBe(font);
    vi.stubGlobal('devicePixelRatio', 2);
    act(() => { listeners[1](); vi.advanceTimersByTime(120); });
    expect(lastResolutionQuery()).toBe('(resolution: 2dppx)');
    view.unmount();
    expect(removers[2]).toHaveBeenCalledWith('change', listeners[2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['choose', 'cancel', 'escape', 'closed-socket'] as const)('asks for a task checkout without a default and sends only the choice ID (%s)', (action) => {
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'worktree-selection', requestId: 5, choices: [
          { id: 't1', checkoutPath: 'C:\\task1', ref: 'task1' },
          { id: 't2', checkoutPath: 'C:\\task2', ref: 'task2' },
        ],
      }) });
    });
    expect(view.getByRole('dialog', { name: 'Choose a task worktree' })).toHaveTextContent('saved for future reconnects');
    expect(view.getByText('C:\\task2')).toBeInTheDocument();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'worktree-selection')).toEqual([]);
    if (action === 'closed-socket') ws.readyState = 3;
    if (action === 'escape') fireEvent.keyDown(view.getByRole('dialog'), { key: 'Escape' });
    else fireEvent.click(view.getByRole('button', { name: action === 'choose' ? 'task2' : 'Cancel launch' }));
    expect(view.queryByRole('dialog')).toBeNull();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'worktree-selection')).toEqual(
      action === 'closed-socket' ? [] : [{ type: 'worktree-selection', requestId: 5, generation: 0, choiceId: action === 'choose' ? 't2' : null }],
    );
  });
  it.each(['failed', 'closed', 'ready', 'disconnect'] as const)('dismisses the worktree picker on %s without choosing', (state) => {
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    act(() => ws.onmessage?.({ data: JSON.stringify({
      type: 'worktree-selection', requestId: 1, choices: [{ id: 't1', checkoutPath: 'C:\\task1', ref: 'task1' }],
    }) }));
    expect(view.getByRole('dialog')).toBeInTheDocument();
    act(() => {
      if (state === 'disconnect') ws.onclose?.({ code: 4408 });
      else ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, generation: 0, state, inputLimit: 65536 }) });
    });
    expect(view.queryByRole('dialog')).toBeNull();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'worktree-selection')).toEqual([]);
  });
  it.each([true, false])('defaults legacy recovery requests to keeping the checkout without a dialog (socket open=%s)', (open) => {
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    act(() => {
      ws.readyState = open ? MockWebSocket.OPEN : 3;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, generation: 0, state: 'connecting', inputLimit: 65536,
      }) });
      ws.onmessage?.({ data: JSON.stringify({
        type: 'checkout-recovery', requestId: 3, detail: 'Local files will be discarded. Replace checkout?',
      }) });
    });
    expect(view.queryByRole('dialog')).toBeNull();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'checkout-recovery')).toEqual(
      open ? [{ type: 'checkout-recovery', requestId: 3, generation: 0, approved: false }] : [],
    );
  });

  it('dismisses recovery on failure or disconnect without sending approval', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const request = () => ws.onmessage?.({ data: JSON.stringify({
      type: 'checkout-recovery', requestId: 1, detail: 'Replace?',
    }) });
    act(request);
    act(() => ws.onmessage?.({ data: JSON.stringify({
      type: 'state', version: 2, generation: 0, state: 'failed', inputLimit: 65536, detail: 'Recovery timed out',
    }) }));
    expect(view.queryByRole('dialog')).toBeNull();
    act(request);
    act(() => ws.onclose?.({ code: 4408 }));
    expect(view.queryByRole('dialog')).toBeNull();
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'checkout-recovery')).toEqual([]);
  });

  it('shows checkout progress and elapsed time until ready, then clears the spinner', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    act(() => {
      h.ws!.readyState = MockWebSocket.OPEN;
      h.ws!.onopen?.();
      h.ws!.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, generation: 0, state: 'connecting', inputLimit: 65536,
        detail: 'Updating files: 25%',
      }) });
      vi.advanceTimersByTime(31_000);
    });
    expect(view.getByRole('status').textContent).toContain('Updating files: 25%');
    expect(view.getByRole('status').textContent).toContain('31s');
    expect(view.container.querySelector('.spinner')).not.toBeNull();
    act(() => h.ws!.onmessage?.({ data: JSON.stringify({
      type: 'state', version: 2, generation: 1, state: 'ready', inputLimit: 65536,
    }) }));
    expect(view.queryByRole('status')).toBeNull();
    expect(view.container.querySelector('.spinner')).toBeNull();
  });

  it('separates a missing heartbeat from CLI silence and never replays input to recover', () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<TerminalView sessionId="s1" />);
    act(() => {
      h.ws!.readyState = MockWebSocket.OPEN;
      h.ws!.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, generation: 1, state: 'ready', inputLimit: 65536, heartbeat: true,
      }) });
      vi.advanceTimersByTime(1000);
    });
    const sent = () => h.ws!.send.mock.calls.map(([raw]) => JSON.parse(raw));
    expect(sent().filter((message) => message.type === 'ping')).toHaveLength(1);
    act(() => {
      h.ws!.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'Thinking...' }) });
      vi.advanceTimersByTime(20_000);
    });
    expect(view.getByRole('status').textContent).toContain('Backend heartbeat missing');
    expect(view.getByRole('region', { name: 'Session diagnostics' })).toHaveTextContent('do not prove model progress');
    expect(view.getByRole('button', { name: 'Send Esc to CLI' })).toBeDisabled();
    expect(sent().filter((message) => message.type === 'input')).toHaveLength(0);
    act(() => {
      h.ws!.onmessage?.({ data: JSON.stringify({ type: 'pong', generation: 1, seq: 1 }) });
      vi.advanceTimersByTime(1000);
    });
    view.rerender(<TerminalView sessionId="s1" diagnosticsOpen />);
    expect(view.getByRole('button', { name: 'Send Esc to CLI' })).toBeEnabled();
    fireEvent.click(view.getByRole('button', { name: 'Send Esc to CLI' }));
    expect(sent().filter((message) => message.type === 'input')).toEqual([
      { type: 'input', generation: 1, seq: 1, data: '\x1b' },
    ]);
    act(() => vi.advanceTimersByTime(10_000));
    expect(view.getByRole('status').textContent).toContain('Input delivery unconfirmed');
    expect(view.getByRole('region', { name: 'Session diagnostics' })).toHaveTextContent('Do not submit again');
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retries automatically with backoff after an unacknowledged connection and preserves backend failure details', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    act(() => vi.advanceTimersByTime(30_000));
    expect(view.getByRole('status').textContent).toContain('Retrying automatically');
    const first = h.ws;
    act(() => first!.onclose?.({ code: 4408 }));
    act(() => vi.advanceTimersByTime(999));
    expect(h.ws).toBe(first);
    act(() => vi.advanceTimersByTime(1));
    const second = h.ws;
    expect(second).not.toBe(first);
    // A transport drop waits twice as long before the next attempt.
    act(() => second!.onclose?.({ code: 1006 }));
    act(() => vi.advanceTimersByTime(1999));
    expect(h.ws).toBe(second);
    act(() => vi.advanceTimersByTime(1));
    expect(h.ws).not.toBe(second);
    act(() => h.ws!.onmessage?.({ data: JSON.stringify({
      type: 'state', version: 2, generation: 0, state: 'failed', inputLimit: 65536,
      detail: 'Git checkout exceeded 600s',
    }) }));
    expect(view.getByRole('status').textContent).toContain('Git checkout exceeded 600s');
    expect(view.container.querySelector('.spinner')).toBeNull();
  });

  it('never retries server rejections or a CLI that exited, and reconnects at once when visible again', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);
    const rejected = h.ws;
    act(() => rejected!.onclose?.({ code: 4404 }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(h.ws).toBe(rejected);
    act(() => window.dispatchEvent(new Event('online')));
    expect(h.ws).toBe(rejected);
  });

  it('reattaches immediately when the network returns instead of waiting out the backoff', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);
    const dropped = h.ws;
    act(() => dropped!.onclose?.({ code: 1006 }));
    act(() => window.dispatchEvent(new Event('online')));
    expect(h.ws).not.toBe(dropped);
  });

  it('stops reconnecting once the CLI has exited', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    act(() => ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, generation: 1, state: 'closed', inputLimit: 65536 }) }));
    act(() => ws.onclose?.({ code: 1000 }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(h.ws).toBe(ws);
  });

  it('repaints the visible rows on scroll without clearing the glyph atlas so streaming never flickers', () => {
    // Run the coalesced rAF repaint synchronously for a deterministic assertion.
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    render(<TerminalView sessionId="s1" />);

    expect(h.term).not.toBeNull();
    const term = h.term!;
    // A scroll handler must be registered.
    expect(term.scrollHandlers.length).toBeGreaterThan(0);

    term.refresh.mockClear();
    (
      h.webgl?.clearTextureAtlas as unknown as { mockClear?: () => void }
    )?.mockClear?.();
    // Simulate the user scrolling up/down through scrollback.
    for (const handler of term.scrollHandlers) {
      handler();
    }

    // The visible rows (0..rows-1) must be force-repainted so the renderer can't
    // leave stale, shifted rows behind.
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
    // But the WebGL glyph atlas must NOT be discarded on scroll: re-rasterizing
    // every glyph on each scroll flickers the whole viewport, and streaming
    // output scrolls on every line, so it would flicker continuously.
    expect(h.webgl?.clearTextureAtlas).not.toHaveBeenCalled();
  });

  it('does not steal focus back from an open modal when the window refocuses', () => {
    const view = render(
      <div>
        <TerminalView sessionId="s1" />
        <div role="dialog" aria-modal="true">
          <button type="button">Modal action</button>
        </div>
      </div>,
    );

    h.term!.focus.mockClear();
    const modalAction = view.getByRole('button', { name: 'Modal action' });
    modalAction.focus();
    window.dispatchEvent(new Event('focus'));

    expect(h.term!.focus).not.toHaveBeenCalled();
    expect(modalAction).toHaveFocus();
  });

  it('does not auto-focus when the terminal mounts beneath an already-open modal', () => {
    const view = render(
      <div>
        <div role="dialog" aria-modal="true">
          <input aria-label="Modal field" autoFocus />
        </div>
        <TerminalView sessionId="s1" />
      </div>,
    );

    expect(view.getByRole('textbox', { name: 'Modal field' })).toHaveFocus();
    expect(h.term!.focus).not.toHaveBeenCalled();
  });

  it('respects an intentional user focus target outside the terminal on window focus', () => {
    render(<TerminalView sessionId="s1" />);

    h.term!.focus.mockClear();
    const other = document.createElement('input');
    document.body.append(other);
    other.focus();
    window.dispatchEvent(new Event('focus'));

    expect(h.term!.focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it('disables xterm reflow for Windows ConPTY scrollback', () => {
    render(<TerminalView sessionId="s1" />);

    expect(h.term?.options.windowsPty).toEqual({ backend: 'conpty' });
  });

  it('clears and repaints after width reflow so stale separator cells cannot remain', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    term.refresh.mockClear();
    h.webgl?.clearTextureAtlas.mockClear();
    act(() => {
      for (const cb of h.resizeCallbacks) {
        cb();
      }
      vi.advanceTimersByTime(120);
    });

    expect(h.webgl?.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
  });

  it('rebuilds the WebGL atlas and repaints the shell when the app theme toggles', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    expect((term.options.theme as { background: string }).background).toBe(
      '#0a0f1e',
    );

    term.refresh.mockClear();
    h.webgl?.clearTextureAtlas.mockClear();
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'light');
      await Promise.resolve();
    });
    expect((term.options.theme as { background: string }).background).toBe(
      '#ffffff',
    );

    h.webgl?.clearTextureAtlas.mockClear();
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      await Promise.resolve();
    });
    // Back to dark: the palette must return to the deep-navy shell AND the
    // WebGL texture atlas must be cleared so no white background lingers.
    expect((term.options.theme as { background: string }).background).toBe(
      '#0a0f1e',
    );
    expect(h.webgl?.clearTextureAtlas).toHaveBeenCalled();
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
    document.documentElement.setAttribute('data-theme', 'dark');
  });

  it('copies cleaned terminal selections without frame pipes', () => {
    const copyText = vi.fn(async () => ({ ok: true }));
    (window as unknown as { desktop: { copyText: typeof copyText } }).desktop = {
      copyText,
    };
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue(
      '   at Service.OpenAsync(IStatelessServicePartition   |  partition, CancellationToken cancellationToken)   |',
    );

    expect(
      term.keyHandler?.(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }),
      ),
    ).toBe(false);
    expect(copyText).toHaveBeenCalledWith(
      '   at Service.OpenAsync(IStatelessServicePartition partition, CancellationToken cancellationToken)',
    );
  });

  it.each([
    { userAgent: 'Macintosh; Intel Mac OS X', modifier: 'metaKey', newline: '\n' },
    { userAgent: 'Windows NT', modifier: 'ctrlKey', newline: '\r\n' },
    { userAgent: 'X11; Linux x86_64', modifier: 'ctrlKey', newline: '\n' },
  ])('leaves $modifier paste to one native event owner on $userAgent', ({ userAgent, modifier, newline }) => {
    vi.stubGlobal('navigator', { userAgent });
    const copyText = vi.fn(async () => ({ ok: true }));
    const readText = vi.fn(async () => 'must-not-read');
    (window as unknown as { desktop: unknown }).desktop = { copyText, readText };
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const chord = (key: string, shiftKey = false) => new KeyboardEvent('keydown', {
      key, [modifier]: true, shiftKey, cancelable: true,
    });
    for (const shiftKey of [false, true]) {
      const key = chord('v', shiftKey);
      expect(term.keyHandler?.(key)).toBe(false);
      expect(key.defaultPrevented).toBe(false);
    }
    expect(term.paste).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();

    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (event: ClipboardEvent) => void;
    const nativeEvent = {
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: true,
      timeStamp: 1000, clipboardData: { getData: () => 'synthetic\n😀', files: [], items: [] },
    } as unknown as ClipboardEvent;
    onPaste(nativeEvent);
    onPaste(nativeEvent);
    expect(term.paste.mock.calls).toEqual([['synthetic\n😀']]);
    expect(nativeEvent.preventDefault).toHaveBeenCalledTimes(2);
    expect(nativeEvent.stopImmediatePropagation).toHaveBeenCalledTimes(2);
    expect(readText).not.toHaveBeenCalled();

    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('synthetic\nselection');
    const copy = chord('c');
    expect(term.keyHandler?.(copy)).toBe(false);
    expect(copy.defaultPrevented).toBe(true);
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenCalledWith(`synthetic${newline}selection`);
    term.hasSelection.mockReturnValue(false);
    expect(term.keyHandler?.(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }))).toBe(true);
    expect(term.keyHandler?.(chord('c', true))).toBe(false);
    expect(term.keyHandler?.(new KeyboardEvent('keydown', { key: 'Process', isComposing: true }))).toBe(true);

    const external = document.createElement('input');
    view.container.appendChild(external);
    external.focus();
    onPaste({ ...nativeEvent, timeStamp: 2000 } as ClipboardEvent);
    expect(term.paste).toHaveBeenCalledTimes(1);
  });

  it.each([
    { userAgent: 'Macintosh; Intel Mac OS X', newline: '\n' },
    { userAgent: 'Windows NT', newline: '\r\n' },
    { userAgent: 'X11; Linux x86_64', newline: '\n' },
  ])('writes a native copy event synchronously exactly once on $userAgent', ({ userAgent, newline }) => {
    vi.stubGlobal('navigator', { userAgent });
    const copyText = vi.fn(async () => ({ ok: true }));
    (window as unknown as { desktop: unknown }).desktop = { copyText };
    const { container } = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('first\nsecond');
    const setData = vi.fn();
    const event = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { setData } });
    container.querySelector('textarea')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(setData.mock.calls).toEqual([['text/plain', `first${newline}second`]]);
    expect(copyText).not.toHaveBeenCalled();
  });

  it('falls back to the async writer when the copy event cannot carry data', async () => {
    const copyText = vi.fn(async () => ({ ok: true }));
    (window as unknown as { desktop: unknown }).desktop = { copyText };
    const { container } = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('selected');
    const throwing = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(throwing, 'clipboardData', {
      value: { setData: () => { throw new Error('blocked'); } },
    });
    await act(async () => { container.querySelector('textarea')!.dispatchEvent(throwing); });
    const absent = new Event('copy', { bubbles: true, cancelable: true });
    await act(async () => { container.querySelector('textarea')!.dispatchEvent(absent); });
    expect(copyText).toHaveBeenCalledTimes(2);
    // No selection: the browser's default copy must be left alone.
    term.hasSelection.mockReturnValue(false);
    const untouched = new Event('copy', { bubbles: true, cancelable: true });
    container.querySelector('textarea')!.dispatchEvent(untouched);
    expect(untouched.defaultPrevented).toBe(false);
  });

  it.each(['keyboard', 'copy-on-select', 'copy-event'] as const)(
    'reports a failed %s copy instead of staying silent, and clears it on success', async (path) => {
      let result: unknown = { ok: false, error: 'native-write-failed', writeState: 'unknown' };
      const copyText = vi.fn(async () => result);
      (window as unknown as { desktop: unknown }).desktop = { copyText };
      const { container, queryByRole } = render(<TerminalView sessionId="s1" />);
      const term = h.term!;
      const trigger = async () => {
        if (path === 'keyboard') {
          term.hasSelection.mockReturnValue(true);
          term.getSelection.mockReturnValue('selected');
          await act(async () => { term.keyHandler?.(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })); });
        } else if (path === 'copy-on-select') {
          term.getSelection.mockReturnValue('selected');
          await act(async () => {
            container.querySelector('.terminal-host')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            term.selectionHandlers.forEach((handler) => handler());
            window.dispatchEvent(new MouseEvent('mouseup'));
          });
        } else {
          term.hasSelection.mockReturnValue(true);
          term.getSelection.mockReturnValue('selected');
          await act(async () => {
            container.querySelector('textarea')!.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }));
          });
        }
      };
      await trigger();
      expect(queryByRole('alert')?.textContent).toMatch(/copy.*unconfirmed|not.*copied/i);
      result = { ok: true };
      await trigger();
      expect(queryByRole('alert')).toBeNull();
    });

  it.each([
    ['unavailable', /unconfirmed/i],
    ['target-changed', /not copied/i],
    ['verification-failed', /unconfirmed/i],
    ['write-unacknowledged', /unconfirmed/i],
  ])('maps %s copy failure to explicit guidance', async (error, expected) => {
    const writeState = error === 'verification-failed' ? 'written' : error === 'write-unacknowledged' ? 'unknown' : 'not-written';
    (window as unknown as { desktop: unknown }).desktop = {
      copyText: async () => ({ ok: false, error, writeState }),
    };
    const { queryByRole } = render(<TerminalView sessionId="s1" />);
    h.term!.hasSelection.mockReturnValue(true);
    h.term!.getSelection.mockReturnValue('selected');
    await act(async () => { h.term!.keyHandler?.(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true })); });
    expect(queryByRole('alert')?.textContent).toMatch(expected);
  });

  it('repaints the viewport when the window becomes visible or refocused', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);
    act(() => { vi.advanceTimersByTime(800); });
    const term = h.term!;
    term.refresh.mockClear();
    h.webgl!.clearTextureAtlas.mockClear();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(term.refresh).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(h.webgl!.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
    term.refresh.mockClear();
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
  });

  it('applies mid-replay size boundaries in stream order and leaves literal bytes untouched', () => {
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    const send = (message: unknown) => act(() => { ws.onmessage?.({ data: JSON.stringify(message) }); });
    send({ type: 'resize', cols: 120, rows: 30, phase: 'attach' });
    send({ type: 'output', data: 'A | \x1b[1;' });
    send({ type: 'resize', cols: 80, rows: 24, phase: 'boundary' });
    send({ type: 'output', data: '50H|B' });
    send({ type: 'resize', cols: 60, rows: 20, phase: 'boundary' });
    expect(term.write.mock.calls.map(([data]) => data)).toEqual(['A | \x1b[1;', '', '50H|B', '']);
    // Only the attach size is applied eagerly; boundaries wait for parsing of
    // everything queued before them.
    expect(term.resize.mock.calls).toEqual([[120, 30]]);
    expect(term.reset).not.toHaveBeenCalled();
    act(() => { term.writeCallbacks.shift()?.(); });
    expect(term.resize.mock.calls).toEqual([[120, 30]]);
    act(() => { term.writeCallbacks.shift()?.(); });
    expect(term.resize.mock.calls).toEqual([[120, 30], [80, 24]]);
    act(() => { term.writeCallbacks.shift()?.(); term.writeCallbacks.shift()?.(); });
    expect(term.resize.mock.calls).toEqual([[120, 30], [80, 24], [60, 20]]);
    expect(term.reset).not.toHaveBeenCalled();
  });

  it('ignores invalid boundary sizes and a throwing resize without losing later output', () => {
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    const send = (message: unknown) => act(() => { ws.onmessage?.({ data: JSON.stringify(message) }); });
    send({ type: 'resize', cols: 100, rows: 30, phase: 'attach' });
    send({ type: 'resize', cols: 0, rows: 0, phase: 'boundary' });
    term.resize.mockImplementationOnce(() => { throw new Error('layout'); });
    send({ type: 'resize', cols: 90, rows: 20, phase: 'boundary' });
    send({ type: 'output', data: 'after' });
    act(() => { while (term.writeCallbacks.length) term.writeCallbacks.shift()?.(); });
    expect(term.resize.mock.calls).toEqual([[100, 30], [90, 20]]);
    expect(term.write).toHaveBeenLastCalledWith('after', expect.any(Function));
  });

  it('does not apply a pending boundary after unmount', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    act(() => { h.ws!.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 80, rows: 24, phase: 'boundary' }) }); });
    view.unmount();
    term.resize.mockClear();
    term.writeCallbacks.shift()?.();
    expect(term.resize).not.toHaveBeenCalled();
  });

  it('starts a reconnect replay from a clean terminal and writes replay bytes verbatim', () => {
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    const send = (message: unknown) => act(() => { ws.onmessage?.({ data: JSON.stringify(message) }); });
    // Fresh attach: nothing rendered yet, so there is nothing to discard.
    send({ type: 'resize', cols: 120, rows: 40 });
    send({ type: 'output', data: 'a | b ┃ █ \x1b[5;80H11:' });
    expect(term.reset).not.toHaveBeenCalled();
    // Live resize-free output never resets.
    send({ type: 'output', data: 'live' });
    expect(term.reset).not.toHaveBeenCalled();
    // A later attach replays the retained stream over the old screen: reset first.
    const order: string[] = [];
    term.reset.mockImplementation(() => order.push('reset'));
    term.write.mockImplementation((data: string) => order.push(`write:${data}`));
    send({ type: 'resize', cols: 100, rows: 30 });
    send({ type: 'output', data: 'a | b ┃ █' });
    expect(order).toEqual(['reset', 'write:a | b ┃ █']);
    expect(term.reset).toHaveBeenCalledTimes(1);
    // Each later attach discards the screen it is about to replace.
    send({ type: 'resize', cols: 100, rows: 30 });
    expect(term.reset).toHaveBeenCalledTimes(2);
  });

  it('focuses the terminal on open so copy shortcuts work before the socket connects', () => {
    render(<TerminalView sessionId="s1" />);

    // focus() must be called during mount (synchronously after term.open),
    // before the WebSocket ever fires onopen.
    expect(h.term!.focus).toHaveBeenCalled();
    expect(h.ws!.onopen).not.toBeNull();
  });

  it('restores terminal focus after closing a modal when the terminal generation is unchanged', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const terminalInput = view.container.querySelector('textarea')!;
    expect(terminalInput).toHaveFocus();

    view.rerender(
      <>
        <TerminalView sessionId="s1" />
        <Modal title="Pause terminal" onClose={() => {}}>
          <input aria-label="Pause reason" autoFocus />
        </Modal>
      </>,
    );
    expect(view.getByRole('textbox', { name: 'Pause reason' })).toHaveFocus();

    view.rerender(<TerminalView sessionId="s1" />);
    expect(terminalInput).toHaveFocus();
  });

  it('does not restore focus to the same DOM terminal target after a generation replacement', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const terminalInput = view.container.querySelector('textarea')!;
    act(() => {
      h.ws!.readyState = MockWebSocket.OPEN;
      h.ws!.onmessage?.({
        data: JSON.stringify({
          type: 'state',
          version: 2,
          state: 'ready',
          generation: 1,
          inputLimit: 65536,
        }),
      });
    });
    expect(terminalInput).toHaveFocus();

    view.rerender(
      <>
        <TerminalView sessionId="s1" />
        <Modal title="Pause terminal" onClose={() => {}}>
          <input aria-label="Pause reason" autoFocus />
        </Modal>
      </>,
    );
    expect(view.getByRole('textbox', { name: 'Pause reason' })).toHaveFocus();

    act(() => {
      h.ws!.onmessage?.({
        data: JSON.stringify({
          type: 'state',
          version: 2,
          state: 'reconnecting',
          generation: 1,
          inputLimit: 65536,
        }),
      });
      h.ws!.onmessage?.({
        data: JSON.stringify({
          type: 'state',
          version: 2,
          state: 'ready',
          generation: 2,
          inputLimit: 65536,
        }),
      });
    });
    expect(terminalInput.isConnected).toBe(true);

    view.rerender(<TerminalView sessionId="s1" />);
    expect(terminalInput).not.toHaveFocus();
  });

  it('owns trusted-handler fixture text once per event but accepts immediate identical actions', () => {
    // Direct handler fixtures test ownership logic, NOT native/trusted OS input.
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const { container } = render(<TerminalView sessionId="s1" />);
    const entry = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')!;
    const onPaste = entry[1] as (event: ClipboardEvent) => void;
    const event = () => ({
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: true,
      timeStamp: 1000,
      clipboardData: { getData: () => '😀\r\nsame' },
    }) as unknown as ClipboardEvent;
    const first = event();
    onPaste(first);
    onPaste(first);
    onPaste(event());
    expect(h.term!.paste).toHaveBeenCalledTimes(2);
    expect(h.term!.paste).toHaveBeenNthCalledWith(1, '😀\r\nsame');
    expect(first.preventDefault).toHaveBeenCalled();
    expect(first.stopImmediatePropagation).toHaveBeenCalled();
    container.querySelector('textarea')!.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    expect(h.term!.paste).toHaveBeenCalledTimes(2);
    registrations.mockRestore();
  });

  it.each([
    { userAgent: 'Macintosh; Intel Mac OS X', modifier: 'metaKey' },
    { userAgent: 'Windows NT', modifier: 'ctrlKey' },
  ])('delivers $modifier+V into the ready CLI terminal once despite repeated paste-event handling on $userAgent', ({ userAgent, modifier }) => {
    vi.stubGlobal('navigator', { userAgent });
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    term.paste.mockImplementation((text: string) => {
      for (const handler of term.dataHandlers) handler(text);
    });
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
      }) });
    });
    ws.send.mockClear();
    const shortcut = new KeyboardEvent('keydown', {
      key: 'v', [modifier]: true, cancelable: true,
    });
    expect(term.keyHandler?.(shortcut)).toBe(false);
    expect(shortcut.defaultPrevented).toBe(false);
    expect(term.paste).not.toHaveBeenCalled();
    expect(ws.send).not.toHaveBeenCalled();
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (event: ClipboardEvent) => void;
    const event = (timeStamp: number) => ({
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      isTrusted: true,
      timeStamp,
      clipboardData: { getData: () => 'paste-once', files: [], items: [] },
    }) as unknown as ClipboardEvent;

    // One native event visiting a handler twice is a duplicate. Two separate
    // trusted events, even 10ms apart, do not prove a duplicate user action.
    const nativePaste = event(1000);
    onPaste(nativePaste);
    onPaste(nativePaste);

    expect(term.paste).toHaveBeenCalledTimes(1);
    expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw as string))
      .filter((message) => message.type === 'input')).toEqual([
        { type: 'input', data: 'paste-once', generation: 1, seq: 1 },
      ]);
    registrations.mockRestore();
  });

  it.each([
    'ascii', 'multiline-utf8', 'ime',
  ] as const)('preserves one handler-fixture paste payload and a separate Enter (%s)', (kind) => {
    const text = kind === 'ascii' ? 'one payload'
      : '日本語😀e\u0301\r\nsecond line\nlast line';
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    // Model xterm's onData boundary, not native keyboard or paste encoding.
    term.paste.mockImplementation((value: string) => term.dataHandlers.forEach((handler) => handler(value)));
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
      }) });
    });
    ws.send.mockClear();
    const target = view.container.querySelector('textarea')!;
    if (kind === 'ime') {
      fireEvent.compositionStart(target, { data: 'private composition' });
      expect(term.keyHandler?.(new KeyboardEvent('keydown', { key: 'Process', isComposing: true }))).toBe(true);
      fireEvent.compositionEnd(target, { data: 'private composition' });
    }
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (event: ClipboardEvent) => void;
    const event = {
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: true, timeStamp: 1000,
      clipboardData: { getData: () => text, files: [], items: [] },
    } as unknown as ClipboardEvent;
    act(() => { onPaste(event); onPaste(event); });
    const inputs = () => ws.send.mock.calls.map(([raw]) => JSON.parse(raw))
      .filter((frame) => frame.type === 'input') as Array<{ data: string; seq: number }>;
    let acknowledged = 0;
    // Release the real delivery window until the complete large UTF-8 payload
    // is sent. There must be neither truncation nor an automatic submit.
    act(() => {
      while (acknowledged < inputs().length) {
        const frame = inputs()[acknowledged++];
        ws.onmessage?.({ data: JSON.stringify({
          type: 'ack', generation: 1, seq: frame.seq, outcome: 'written', reason: '',
        }) });
      }
    });
    expect(term.paste.mock.calls).toEqual([[text]]);
    expect(inputs().map((frame) => frame.data).join('')).toBe(text);
    expect(term.keyHandler?.(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(true);
    act(() => { term.dataHandlers.forEach((handler) => handler('\r')); });
    expect(inputs().at(-1)?.data).toBe('\r');
    expect(inputs().map((frame) => frame.data).join('')).toBe(`${text}\r`);
  });

  it('cancels default insertion and blocks descendant and bubbling paste handlers', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const target = view.container.querySelector('textarea')!;
    const descendant = vi.fn();
    const bubbling = vi.fn();
    const duplicateOwner = vi.fn();
    target.addEventListener('paste', descendant);
    view.container.addEventListener('paste', bubbling);
    view.container.querySelector('.terminal-host')!.addEventListener('paste', duplicateOwner, { capture: true });
    const event = new Event('paste', { bubbles: true, cancelable: true });
    expect(target.dispatchEvent(event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(descendant).not.toHaveBeenCalled();
    expect(bubbling).not.toHaveBeenCalled();
    expect(duplicateOwner).not.toHaveBeenCalled();
    expect(h.term!.paste).not.toHaveBeenCalled();
  });

  it('records bounded opt-in metadata distinguishing duplicate handlers from separate events without content', () => {
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    term.paste.mockImplementation((value: string) => term.dataHandlers[0](value));
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({
        type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
      }) });
    });
    expect(view.queryByLabelText('Terminal input metadata')).toBeNull();
    view.rerender(<TerminalView sessionId="s1" diagnosticsOpen />);
    fireEvent.click(view.getByRole('checkbox', { name: /Record terminal input metadata/ }));
    const target = view.container.querySelector('textarea')!;
    target.focus();
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (event: ClipboardEvent) => void;
    const event = {
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: true, timeStamp: 1000,
      clipboardData: { getData: () => 'PRIVATE😀', files: [], items: [] },
    } as unknown as ClipboardEvent;
    act(() => {
      onPaste(event);
      onPaste(event);
      onPaste({ ...event, timeStamp: 1010 } as ClipboardEvent);
      fireEvent.input(target, { inputType: 'insertFromPaste', data: 'PRIVATE😀', isComposing: false });
      fireEvent.compositionStart(target, { data: 'PRIVATE' });
      fireEvent.compositionEnd(target, { data: 'PRIVATE' });
    });
    const metadata = () => JSON.parse(view.getByLabelText('Terminal input metadata').textContent!);
    const records = metadata() as Array<{ source: string; operation: number; bytes: number; trusted: boolean; outcome: string }>;
    const pastes = records.filter((record) => record.source === 'paste-event');
    expect(pastes).toEqual([
      expect.objectContaining({ trusted: true, outcome: 'accepted', bytes: 11 }),
      expect.objectContaining({ trusted: true, outcome: 'duplicate-event', bytes: 11 }),
      expect.objectContaining({ trusted: true, outcome: 'accepted', bytes: 11 }),
    ]);
    expect(pastes[0].operation).toBe(pastes[1].operation);
    expect(pastes[2].operation).not.toBe(pastes[0].operation);
    expect(records.filter((record) => record.source === 'transport-input')).toHaveLength(2);
    expect(JSON.stringify(records)).not.toContain('PRIVATE');
    expect(JSON.stringify(records)).not.toContain('😀');
    act(() => {
      for (let i = 0; i < 140; i++) fireEvent.input(target);
    });
    expect(metadata()).toHaveLength(128);
    fireEvent.click(view.getByRole('checkbox', { name: /Record terminal input metadata/ }));
    expect(view.queryByLabelText('Terminal input metadata')).toBeNull();
    fireEvent.input(target);
    fireEvent.click(view.getByRole('checkbox', { name: /Record terminal input metadata/ }));
    expect(metadata()).toEqual([]);
  });

  it.each(['focus', 'blur', 'unmount', 'session', 'modal'] as const)(
    'cancels delayed right-click paste after %s, even when focus returns', async (change) => {
      let resolve!: (text: string) => void;
      const readText = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
      (window as unknown as { desktop: unknown }).desktop = { readText };
      const view = render(<TerminalView sessionId="s1" />);
      const old = h.term!;
      view.container.querySelector('textarea')!.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expect(readText).toHaveBeenCalledTimes(1);
      if (change === 'unmount') view.unmount();
      else if (change === 'session') view.rerender(<TerminalView sessionId="s2" />);
      else if (change === 'blur') window.dispatchEvent(new Event('blur'));
      else if (change === 'modal') view.rerender(<>
        <TerminalView sessionId="s1" />
        <Modal title="Pause paste" onClose={() => {}}><input autoFocus /></Modal>
      </>);
      else {
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();
        old.focus();
        input.remove();
      }
      await act(async () => { resolve('stale'); });
      expect(old.paste).not.toHaveBeenCalled();
      expect(h.term!.paste).not.toHaveBeenCalled();
    },
  );

  it('accepts two independent right-click pastes, even with identical text', async () => {
    (window as unknown as { desktop: unknown }).desktop = { readText: async () => 'same' };
    const { container } = render(<TerminalView sessionId="s1" />);
    await act(async () => {
      for (let i = 0; i < 2; i++) {
        container.querySelector('textarea')!.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      }
    });
    expect(h.term!.paste.mock.calls).toEqual([['same'], ['same']]);
  });

  it.each(
    (['text', 'image'] as const).flatMap((kind) =>
      (['replacement', 'generation', 'closed', 'failed', 'loss', 'error', 'exit', 'invalid', 'initial'] as const)
        .map((transition) => ({ kind, transition }))),
  )('scopes pending $kind clipboard reads to terminal ownership across $transition', async ({ kind, transition }) => {
    vi.useFakeTimers();
    let resolve!: (value: string | ClipboardAttachmentResult) => void;
    const read = vi.fn(() => new Promise<string | ClipboardAttachmentResult>((done) => { resolve = done; }));
    (window as unknown as { desktop: unknown }).desktop = { readText: read, readImage: read };
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    term.paste.mockImplementation((text: string) => term.dataHandlers[0](text));
    const state = (state: string, generation: number) => h.ws!.onmessage?.({
      data: JSON.stringify({ type: 'state', version: 2, state, generation, inputLimit: 65536 }),
    });
    if (transition !== 'initial') {
      act(() => { h.ws!.readyState = MockWebSocket.OPEN; state('ready', 1); });
    }
    const target = view.container.querySelector('textarea')!;
    if (kind === 'text') {
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    } else {
      const onPaste = registrations.mock.calls.find(([name], index) =>
        name === 'paste' && (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host',
      )![1] as (event: ClipboardEvent) => void;
      act(() => onPaste({
        preventDefault() {}, stopImmediatePropagation() {}, isTrusted: true,
        clipboardData: { getData: () => '', files: [{}] },
      } as unknown as ClipboardEvent));
    }
    expect(read).toHaveBeenCalledOnce();
    act(() => {
      if (transition === 'replacement') state('reconnecting', 1);
      if (transition === 'closed' || transition === 'failed') state(transition, 1);
      if (transition === 'loss') {
        h.ws!.onclose?.({ code: 1006 });
        vi.advanceTimersByTime(1000);
      }
      if (transition === 'error') h.ws!.onerror?.();
      if (transition === 'exit') h.ws!.onmessage?.({ data: JSON.stringify({ type: 'exit', code: 0 }) });
      if (transition === 'invalid') h.ws!.onmessage?.({ data: 'invalid protocol' });
      h.ws!.readyState = MockWebSocket.OPEN;
      h.ws!.onopen?.();
      if (transition === 'initial') state('connecting', 0);
      // Keep the same generation for error/exit to prove those events themselves
      // invalidate reads, rather than relying on the later generation check.
      const generation = ['initial', 'error', 'exit', 'invalid'].includes(transition) ? 1 : 2;
      state('bootstrapping', generation);
      state('ready', generation);
    });
    expect(document.activeElement).toBe(target);
    const expectedInput = kind === 'image' ? "'C:\\old-image.png'" : 'old-command';
    await act(async () => { resolve(kind === 'image' ? {
      status: 'ready', source: 'clipboard-files', paths: ['C:\\old-image.png'],
    } : 'old-command'); });
    const inputs = h.ws!.send.mock.calls
      .map(([raw]) => JSON.parse(raw as string)).filter((message) => message.type === 'input');
    if (transition === 'initial') {
      expect(term.paste).toHaveBeenCalledOnce();
      expect(term.paste).toHaveBeenCalledWith(expectedInput);
      expect(inputs).toEqual([{ type: 'input', data: expectedInput, generation: 1, seq: 1 }]);
    } else {
      expect(term.paste).not.toHaveBeenCalled();
      expect(inputs).toEqual([]);
    }
    registrations.mockRestore();
  });

  it('clears a right-click selection after real legacy fallback, so the next right-click pastes', async () => {
    let clipboard = '';
    (window as unknown as { desktop: unknown }).desktop = {
      readText: async () => clipboard,
    };
    const { container } = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('selected text');
    term.clearSelection.mockImplementation(() => {
      term.hasSelection.mockReturnValue(false);
      term.getSelection.mockReturnValue('');
    });
    // Use the real DOM fallback and its synchronous focusout, not a mocked
    // copy result. Only the OS-facing execCommand is faked in this JSDOM test.
    const exec = vi.fn(() => {
      const area = document.activeElement as HTMLTextAreaElement;
      expect(area.dataset.clipboardFallback).toBe('true');
      clipboard = area.value;
      return true;
    });
    const previousExec = document.execCommand;
    document.execCommand = exec;
    try {
      const input = container.querySelector('textarea')!;
      await act(async () => {
        input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      expect(exec).toHaveBeenCalledTimes(1);
      expect(term.clearSelection).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(input);
      await act(async () => {
        input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      expect(exec).toHaveBeenCalledTimes(1);
      expect(term.paste.mock.calls).toEqual([['selected text']]);
    } finally {
      document.execCommand = previousExec;
    }
  });

  it.each(['focus', 'blur', 'unmount'] as const)(
    'does not clear selection after legacy fallback followed by genuine %s', async (change) => {
      const view = render(<TerminalView sessionId="s1" />);
      const term = h.term!;
      term.hasSelection.mockReturnValue(true);
      term.getSelection.mockReturnValue('selected text');
      const previousExec = document.execCommand;
      document.execCommand = vi.fn(() => {
        if (change === 'blur') window.dispatchEvent(new Event('blur'));
        if (change === 'unmount') view.unmount();
        return true;
      });
      const other = document.createElement('input');
      document.body.appendChild(other);
      try {
        await act(async () => {
          view.container.querySelector('textarea')!.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
          if (change === 'focus') {
            other.focus();
            term.focus();
          }
        });
        expect(document.execCommand).toHaveBeenCalledTimes(1);
        expect(term.clearSelection).not.toHaveBeenCalled();
      } finally {
        document.execCommand = previousExec;
        other.remove();
      }
    },
  );

  it('cancels delayed image handler fixture reads on focus transfer and unmount', async () => {
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    let resolve!: (value: ClipboardAttachmentResult) => void;
    const readImage = vi.fn(() => new Promise<ClipboardAttachmentResult>((done) => { resolve = done; }));
    (window as unknown as { desktop: unknown }).desktop = { readImage };
    const view = render(<TerminalView sessionId="s1" />);
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (e: ClipboardEvent) => void;
    const old = h.term!;
    act(() => onPaste({
      preventDefault() {}, stopImmediatePropagation() {}, isTrusted: true,
      clipboardData: { getData: () => '', files: [{}] },
    } as unknown as ClipboardEvent));
    expect(readImage).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => { resolve({ status: 'ready', source: 'clipboard-files', paths: ['C:\\stale.png'] }); });
    expect(old.paste).not.toHaveBeenCalled();
    registrations.mockRestore();
  });

  it('pastes structured attachment paths once and passes the actual terminal session to the bridge', async () => {
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const result: ClipboardAttachmentResult = {
      status: 'ready', source: 'clipboard-image', paths: ["C:\\owned images\\it's.png"],
      attachmentId: 'lease-id', sessionId: 's1',
    };
    const readImage = vi.fn().mockResolvedValue(result);
    (window as unknown as { desktop: unknown }).desktop = { readImage };
    render(<TerminalView sessionId="s1" />);
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (e: ClipboardEvent) => void;
    const event = {
      preventDefault() {}, stopImmediatePropagation() {}, isTrusted: true,
      clipboardData: { getData: () => '', files: [{}] },
    } as unknown as ClipboardEvent;
    await act(async () => { onPaste(event); onPaste(event); });
    expect(readImage).toHaveBeenCalledTimes(1);
    expect(readImage).toHaveBeenCalledWith({ sessionId: 's1' });
    expect(h.term!.paste).toHaveBeenCalledTimes(1);
    expect(h.term!.paste).toHaveBeenCalledWith("'C:\\owned images\\it''s.png'");
    expect(attachmentPasteText({
      status: 'ready', source: 'clipboard-files', paths: ["/source/a'b.png", '/source/space file.png'],
    }, false)).toBe("'/source/a'\"'\"'b.png' '/source/space file.png'");
    registrations.mockRestore();
  });

  it.each(['quota', 'image-too-large', 'reject', 'wrong-session', 'invalid-response'] as const)(
    'reports attachment %s without text fallback, terminal input, or automatic replay',
    async (failure) => {
      const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
      const readText = vi.fn().mockResolvedValue('must not fall back');
      const readImage = failure === 'reject'
        ? vi.fn().mockRejectedValue(new Error('private attachment path'))
        : vi.fn().mockResolvedValue(failure === 'wrong-session' ? {
          status: 'ready', source: 'clipboard-image', paths: ['C:\\owned.png'],
          attachmentId: 'lease', sessionId: 'other',
        } : failure === 'invalid-response' ? 'legacy-string'
          : { status: 'error', error: failure });
      (window as unknown as { desktop: unknown }).desktop = { readImage, readText };
      const view = render(<TerminalView sessionId="s1" />);
      const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
        (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (e: ClipboardEvent) => void;
      await act(async () => { onPaste({
        preventDefault() {}, stopImmediatePropagation() {}, isTrusted: true,
        clipboardData: { getData: () => '', files: [{}] },
      } as unknown as ClipboardEvent); });
      expect(view.getByRole('alert').textContent).toMatch(/attachment|image/i);
      expect(view.queryByText('private attachment path')).toBeNull();
      expect(h.term!.paste).not.toHaveBeenCalled();
      expect(readText).not.toHaveBeenCalled();
      expect(readImage).toHaveBeenCalledTimes(1);
      registrations.mockRestore();
    },
  );

  it('does not retry ambiguous attachment terminal delivery or claim that nothing reached the terminal', async () => {
    const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const readImage = vi.fn().mockResolvedValue({
      status: 'ready', source: 'clipboard-files', paths: ['C:\\source.png'],
    });
    (window as unknown as { desktop: unknown }).desktop = { readImage };
    const view = render(<TerminalView sessionId="s1" />);
    h.term!.paste.mockImplementationOnce(() => { throw new Error('private delivery detail'); });
    const onPaste = registrations.mock.calls.find(([name], index) => name === 'paste' &&
      (registrations.mock.contexts[index] as HTMLElement).className === 'terminal-host')![1] as (e: ClipboardEvent) => void;
    await act(async () => { onPaste({
      preventDefault() {}, stopImmediatePropagation() {}, isTrusted: true,
      clipboardData: { getData: () => '', files: [{}] },
    } as unknown as ClipboardEvent); });
    expect(view.getByRole('alert')).toHaveTextContent('Attachment delivery is unconfirmed');
    expect(h.term!.paste).toHaveBeenCalledTimes(1);
    expect(readImage).toHaveBeenCalledTimes(1);
    registrations.mockRestore();
  });

  it('does not refit while a selection is active and flushes the pending fit when selection clears', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    const fit = h.fit!;
    // Simulate the user holding a selection during the initial fit-retry burst.
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('selected');
    fit.fit.mockClear();
    act(() => {
      vi.advanceTimersByTime(600);
    });

    expect(fit.fit).not.toHaveBeenCalled();
    term.hasSelection.mockReturnValue(false);
    term.getSelection.mockReturnValue('');
    act(() => {
      for (const handler of term.selectionHandlers) handler();
    });
    expect(fit.fit).toHaveBeenCalled();
  });

  it('shows a decorative console loader until the CLI writes output, never over a question', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    const overlay = () => view.container.querySelector('.terminal-startup-overlay');
    expect(overlay()).toHaveAttribute('aria-hidden', 'true');
    expect(overlay()).toHaveTextContent('Opening console');
    const state = (value: string, generation = 1) => act(() => h.ws!.onmessage?.({ data: JSON.stringify({
      type: 'state', version: 2, generation, state: value, inputLimit: 65536,
    }) }));
    act(() => { h.ws!.readyState = MockWebSocket.OPEN; h.ws!.onopen?.(); });
    state('bootstrapping');
    expect(overlay()).toHaveTextContent('Launching CLI');
    expect(view.getAllByRole('status')).toHaveLength(1);
    state('awaiting-input');
    expect(overlay()).toBeNull();
    state('bootstrapping');
    act(() => h.ws!.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'Trust this folder? (y/n)' }) }));
    expect(overlay()).toBeNull();
    state('ready');
    expect(overlay()).toBeNull();
  });

  it('notifies when a console starts waiting for input while the user is not looking at it', () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    Object.defineProperty(HTMLElement.prototype, 'checkVisibility', { configurable: true, value: () => true });
    render(<TerminalView sessionId="s1" />);
    const state = (value: string, detail?: string) => act(() => h.ws!.onmessage?.({ data: JSON.stringify({
      type: 'state', version: 2, generation: 1, state: value, inputLimit: 65536, detail,
    }) }));
    act(() => { h.ws!.readyState = MockWebSocket.OPEN; h.ws!.onopen?.(); });
    state('awaiting-input');
    expect(getNotificationCenter().entries).toEqual([]);
    state('ready');
    focus.mockReturnValue(false);
    state('awaiting-input', 'Trust this folder?');
    expect(getNotificationCenter().entries[0]).toMatchObject({
      title: 'A console needs your input', message: 'Trust this folder?', target: { kind: 'session', sessionId: 's1' },
    });
    delete (HTMLElement.prototype as { checkVisibility?: unknown }).checkVisibility;
    focus.mockRestore();
  });

  it('applies the console scheme, line spacing and matching viewport background live', () => {
    const preferences = { prefs: { ...DEFAULT_UI_PREFERENCES }, setPrefs: vi.fn(), reset: vi.fn() };
    vi.spyOn(preferenceHooks, 'useUiPreferences').mockImplementation(() => preferences);
    document.documentElement.setAttribute('data-theme', 'dark');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    expect((term.options.theme as { background: string }).background).toBe('#0a0f1e');
    expect(term.options.lineHeight).toBe(1.2);
    preferences.prefs = { ...preferences.prefs, terminalScheme: 'dracula', terminalLineHeight: 'relaxed', terminalTextColor: '#ff8800' };
    view.rerender(<TerminalView sessionId="s1" />);
    expect(term.options.theme).toMatchObject({ background: '#282a36', foreground: '#ff8800', red: '#ff5555' });
    expect(term.options.lineHeight).toBe(1.4);
    expect(view.container.querySelector('.terminal-viewport')).toHaveStyle({ background: '#282a36' });
    preferences.prefs = { ...preferences.prefs, terminalScheme: 'auto', palette: 'gruvbox', terminalTextColor: 'theme' };
    view.rerender(<TerminalView sessionId="s1" />);
    expect(term.options.theme).toMatchObject({ background: '#282828', foreground: '#ebdbb2' });
  });

  it.each(['none', 'selection', 'drag', 'replay'] as const)(
      'synchronizes font geometry through the guarded fit path (%s)', (guard) => {
        vi.useFakeTimers();
        const preferences = { prefs: { ...DEFAULT_UI_PREFERENCES }, setPrefs: vi.fn(), reset: vi.fn() };
        vi.spyOn(preferenceHooks, 'useUiPreferences').mockImplementation(() => preferences);
        const view = render(<TerminalView sessionId="s1" />);
        const term = h.term!;
        const ws = h.ws!;
        act(() => {
          ws.readyState = MockWebSocket.OPEN;
          ws.onmessage?.({ data: JSON.stringify({
            type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
          }) });
          vi.advanceTimersByTime(800);
        });
        h.fit!.fit.mockImplementation(() => { term.cols = 64; term.rows = 18; });
        h.fit!.fit.mockClear();
        ws.send.mockClear();
        if (guard === 'selection') term.hasSelection.mockReturnValue(true);
        if (guard === 'drag') fireEvent.mouseDown(view.container.querySelector('.terminal-host')!);
        if (guard === 'replay') act(() => {
          ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 120, rows: 40 }) });
          ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'retained' }) });
        });
        preferences.prefs = { ...preferences.prefs, terminalTextSize: 'large', terminalFont: 'cascadia' };
        view.rerender(<TerminalView sessionId="s1" />);
        if (guard !== 'none') {
          act(() => { vi.advanceTimersByTime(800); });
          expect(h.fit!.fit).not.toHaveBeenCalled();
          expect(ws.send.mock.calls.filter(([raw]) => JSON.parse(raw).type === 'resize' && JSON.parse(raw).cols === 64)).toEqual([]);
          act(() => {
            term.hasSelection.mockReturnValue(false);
            term.selectionHandlers.forEach((handler) => handler());
            window.dispatchEvent(new MouseEvent('mouseup'));
            if (guard === 'replay') {
              ws.onmessage?.({ data: JSON.stringify({
                type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
              }) });
              term.writeCallbacks.shift()?.();
            }
          });
        }
        expect(h.fit!.fit).toHaveBeenCalled();
        expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'resize' && frame.cols === 64))
          .toEqual([{ type: 'resize', cols: 64, rows: 18, generation: 1 }]);
      },
    );
  it('places the clear-input control on the CLI input line, or the bottom row without one', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    term.rows = 10;
    const host = view.container.querySelector<HTMLElement>('.terminal-host')!;
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    Object.defineProperty(screen, 'clientHeight', { value: 200 });
    host.appendChild(screen);
    const button = view.container.querySelector<HTMLElement>('.terminal-clear-input')!;
    term.lines = ['output', ' ❯ earlier prompt', '', '', '', '─────', '❯ draft', '─────', ' footer', ''];
    act(() => term.renderHandlers.forEach((handler) => handler()));
    expect(button.style.top).toBe('130px');
    term.lines = ['output only'];
    act(() => term.renderHandlers.forEach((handler) => handler()));
    expect(button.style.top).toBe('190px');
    view.unmount();
    raf.mockRestore();
  });
  it('re-sends its size on interaction, throttled, so another console cannot leave the CLI wider', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      vi.advanceTimersByTime(800);
    });
    const resizes = () => ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'resize');
    const before = resizes().length;
    const host = view.container.querySelector('.terminal-host')!;
    act(() => {
      vi.advanceTimersByTime(GEOMETRY_REASSERT_MS);
      fireEvent.wheel(host, { deltaY: -120 });
      fireEvent.wheel(host, { deltaY: -120 });
      fireEvent.keyDown(host, { key: 'ArrowUp' });
    });
    expect(resizes()).toHaveLength(before + 1);
    expect(resizes().at(-1)).toEqual(resizes()[before - 1]);
    act(() => {
      vi.advanceTimersByTime(GEOMETRY_REASSERT_MS);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(GEOMETRY_REASSERT_MS);
      window.dispatchEvent(new Event('focus'));
    });
    expect(resizes()).toHaveLength(before + 3);
    view.unmount();
    vi.useRealTimers();
  });
  it.each(['ready', 'loadingdone', 'disposed-ready'] as const)(
    'fits delayed fonts through guarded geometry synchronization (%s)', async (source) => {
      vi.useFakeTimers();
      let ready!: () => void;
      const fonts = Object.assign(new EventTarget(), { ready: new Promise<void>((resolve) => { ready = resolve; }) });
      const original = Object.getOwnPropertyDescriptor(document, 'fonts');
      Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
      try {
        const view = render(<TerminalView sessionId="s1" />);
        const term = h.term!;
        const ws = h.ws!;
        act(() => {
          ws.readyState = MockWebSocket.OPEN;
          ws.onmessage?.({ data: JSON.stringify({
            type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536,
          }) });
          vi.advanceTimersByTime(800);
        });
        h.fit!.fit.mockClear();
        h.fit!.fit.mockImplementation(() => { term.cols = 70; term.rows = 20; });
        ws.send.mockClear();
        term.hasSelection.mockReturnValue(true);
        if (source === 'disposed-ready') view.unmount();
        await act(async () => {
          if (source === 'loadingdone') fonts.dispatchEvent(new Event('loadingdone'));
          else ready();
        });
        expect(h.fit!.fit).not.toHaveBeenCalled();
        act(() => {
          term.hasSelection.mockReturnValue(false);
          term.selectionHandlers.forEach((handler) => handler());
        });
        if (source === 'disposed-ready') {
          expect(h.fit!.fit).not.toHaveBeenCalled();
        } else {
          expect(h.fit!.fit).toHaveBeenCalledOnce();
          expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === 'resize'))
            .toEqual([{ type: 'resize', cols: 70, rows: 20, generation: 1 }]);
        }
        view.unmount();
      } finally {
        if (original) Object.defineProperty(document, 'fonts', original);
        else Reflect.deleteProperty(document, 'fonts');
      }
    },
  );

  it('forces a refit on a container resize even while a stale selection lingers', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    const fit = h.fit!;
    // Settle the fresh-session fit burst, then pretend the terminal grew (a
    // sidebar collapse widens the pane) while the user still has text selected
    // — e.g. they selected output, then clicked the collapse button elsewhere,
    // so xterm never cleared the selection.
    act(() => {
      vi.advanceTimersByTime(600);
    });
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('selected');
    fit.fit.mockClear();

    act(() => {
      for (const cb of h.resizeCallbacks) {
        cb();
      }
      vi.advanceTimersByTime(120);
    });

    // The resize must refit despite the lingering selection, instead of leaving
    // the terminal stranded at the old column count until an app restart.
    expect(fit.fit).toHaveBeenCalled();
  });

  it('defers a pending fit until the host has valid geometry', () => {
    vi.useFakeTimers();
    let width = 0;
    let height = 0;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => width,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => height,
    });

    render(<TerminalView sessionId="s1" />);
    const fit = h.fit!;
    fit.fit.mockClear();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(fit.fit).not.toHaveBeenCalled();

    width = 800;
    height = 600;
    act(() => {
      for (const cb of h.resizeCallbacks) {
        cb();
      }
      vi.advanceTimersByTime(120);
    });
    expect(fit.fit).toHaveBeenCalledTimes(1);
  });

  it('sends at most one resize per real size change during the fresh-session fit burst', () => {
    vi.useFakeTimers();
    render(<TerminalView sessionId="s1" />);

    const ws = h.ws!;
    ws.readyState = MockWebSocket.OPEN;
    ws.send.mockClear();
    act(() => {
      ws.onopen?.();
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      // Drive the full fit-retry burst; dimensions stay constant (80x24).
      vi.advanceTimersByTime(600);
    });

    const resizeSends = ws.send.mock.calls.filter((call) =>
      String(call[0]).includes('resize'),
    );
    expect(resizeSends).toHaveLength(1);
  });

  it('blocks every deferred fit and repaint until replay writes finish, then applies the latest fit once', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const term = h.term!;
    const fit = h.fit!;
    const host = view.container.querySelector('.terminal-host')!;
    ws.readyState = MockWebSocket.OPEN;
    ws.send.mockClear();
    fit.fit.mockClear();
    h.webgl?.clearTextureAtlas.mockClear();
    term.hasSelection.mockReturnValue(true);
    term.getSelection.mockReturnValue('selected');

    act(() => {
      host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 120, rows: 40 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'REPLAY-1' }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'REPLAY-2' }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      for (const cb of h.resizeCallbacks) {
        cb();
      }
      for (const cb of term.scrollHandlers) {
        cb();
      }
      vi.advanceTimersByTime(720);
    });

    expect(term.write).toHaveBeenCalledWith('REPLAY-1', expect.any(Function));
    expect(term.write).toHaveBeenCalledWith('REPLAY-2', expect.any(Function));
    expect(fit.fit).not.toHaveBeenCalled();
    expect(term.writeCallbacks).toHaveLength(2);
    expect(h.webgl?.clearTextureAtlas).not.toHaveBeenCalled();

    term.hasSelection.mockReturnValue(false);
    term.getSelection.mockReturnValue('');
    act(() => {
      for (const handler of term.selectionHandlers) {
        handler();
      }
      window.dispatchEvent(new MouseEvent('mouseup'));
      vi.advanceTimersByTime(120);
    });
    expect(fit.fit).not.toHaveBeenCalled();
    expect(h.webgl?.clearTextureAtlas).not.toHaveBeenCalled();

    act(() => {
      term.writeCallbacks.shift()?.();
    });
    expect(fit.fit).not.toHaveBeenCalled();
    act(() => {
      term.writeCallbacks.shift()?.();
    });

    expect(fit.fit).toHaveBeenCalledTimes(1);
    expect(h.webgl?.clearTextureAtlas).toHaveBeenCalledTimes(1);
    expect(view.queryByRole('status')).toBeNull();
  });

  it.each(['ready', 'awaiting-input'])('restores pane geometry for a zero-output replay once %s arrives', (state) => {
    render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    ws.readyState = MockWebSocket.OPEN;
    h.fit!.fit.mockClear();

    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 120, rows: 40 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state, generation: 1, inputLimit: 65536 }) });
    });

    expect(h.fit!.fit).toHaveBeenCalledTimes(1);
  });

  it('shows setup guidance and accepts answers without replaying preloaded browser input', () => {
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const term = h.term!;
    act(() => term.dataHandlers[0]('stale task'));
    act(() => {
      ws.readyState = MockWebSocket.OPEN;
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'awaiting-input', generation: 1,
        inputLimit: 65536, detail: 'Answer the CLI setup question. Your task is queued.' }) });
    });
    expect(view.getByRole('status')).toHaveTextContent('Answer the CLI setup question');
    act(() => term.dataHandlers[0]('n\r'));
    const inputs = ws.send.mock.calls.map(([raw]) => JSON.parse(raw as string)).filter((frame) => frame.type === 'input');
    expect(inputs.map((frame) => frame.data)).toEqual(['n\r']);
  });
  it('ignores stale replay write callbacks after a generation replacement', () => {
    render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const term = h.term!;
    const fit = h.fit!;
    ws.readyState = MockWebSocket.OPEN;
    fit.fit.mockClear();

    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 120, rows: 40 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'REPLAY-1' }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'reconnecting', generation: 1, inputLimit: 65536 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'bootstrapping', generation: 2, inputLimit: 65536 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 2, inputLimit: 65536 }) });
    });
    expect(term.writeCallbacks).toHaveLength(1);

    act(() => {
      term.writeCallbacks.shift()?.();
    });

    expect(fit.fit).toHaveBeenCalledTimes(1);
  });

  it('waits for replay and footer writes before restoring pane geometry on exit snapshots that later report closed', () => {
    render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const term = h.term!;
    const fit = h.fit!;
    ws.readyState = MockWebSocket.OPEN;
    fit.fit.mockClear();

    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'bootstrapping', generation: 1, inputLimit: 65536 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 120, rows: 40 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'REPLAY-EXIT' }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'exit', code: 0 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'closed', generation: 1, inputLimit: 65536 }) });
    });

    expect(fit.fit).not.toHaveBeenCalled();
    expect(term.writeCallbacks).toHaveLength(2);
    act(() => {
      term.writeCallbacks.shift()?.();
    });
    expect(fit.fit).not.toHaveBeenCalled();
    act(() => {
      term.writeCallbacks.shift()?.();
    });
    expect(fit.fit).toHaveBeenCalledTimes(1);
  });

  it('uses a footer render fence on ordinary live exit after the closed state', () => {
    render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const term = h.term!;
    ws.readyState = MockWebSocket.OPEN;
    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
    });
    term.write.mockClear();
    h.fit!.fit.mockClear();
    ws.send.mockClear();

    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'closed', generation: 1, inputLimit: 65536 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'exit', code: 0 }) });
    });

    expect(term.write).toHaveBeenCalledWith(
      '\r\n\x1b[90m[session ended · exit 0]\x1b[0m\r\n',
      expect.any(Function),
    );
    expect(h.fit!.fit).not.toHaveBeenCalled();
    act(() => term.writeCallbacks.shift()?.());
    expect(h.fit!.fit).toHaveBeenCalledTimes(1);
    expect(ws.send).not.toHaveBeenCalled();
  });

  it('keeps the footer fence when ready already sealed a still-rendering replay', () => {
    render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const term = h.term!;
    ws.readyState = MockWebSocket.OPEN;
    h.fit!.fit.mockClear();
    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 120, rows: 40 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'REPLAY' }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'exit', code: 0 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'closed', generation: 1, inputLimit: 65536 }) });
    });
    expect(term.writeCallbacks).toHaveLength(2);
    act(() => term.writeCallbacks.shift()?.());
    expect(h.fit!.fit).not.toHaveBeenCalled();
    act(() => term.writeCallbacks.shift()?.());
    expect(h.fit!.fit).toHaveBeenCalledTimes(1);
  });

  it('releases a lost drag on window blur so a pending fit resumes on focus', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    act(() => vi.advanceTimersByTime(600));
    h.fit!.fit.mockClear();
    const host = view.container.querySelector('.terminal-host')!;
    act(() => {
      host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      for (const callback of h.resizeCallbacks) callback();
      vi.advanceTimersByTime(120);
    });
    expect(h.fit!.fit).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(h.fit!.fit).toHaveBeenCalledTimes(1);
  });

  it('coalesces repeated resize and pointer timers into a single live fit/focus pass', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    act(() => {
      vi.advanceTimersByTime(600);
    });

    h.fit!.fit.mockClear();
    h.term!.focus.mockClear();
    const host = view.container.querySelector('.terminal-host')!;
    act(() => {
      for (let i = 0; i < 6; i += 1) {
        host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        for (const cb of h.resizeCallbacks) {
          cb();
        }
      }
      window.dispatchEvent(new MouseEvent('mouseup'));
      vi.advanceTimersByTime(0);
      vi.advanceTimersByTime(120);
    });

    expect(h.term!.focus).toHaveBeenCalledTimes(1);
    expect(h.fit!.fit).toHaveBeenCalledTimes(1);
  });

    it('keeps first input until authoritative ready, then follows replacement without remount or focus theft', () => {
      const view = render(<TerminalView sessionId="s1" />);
      const term = h.term!;
      const ws = h.ws!;
      const state = (state: string, generation = 1) => ws.onmessage?.({
        data: JSON.stringify({ type: 'state', version: 2, state, generation, inputLimit: 65536 }),
      });
      act(() => { term.dataHandlers[0]('FIRST'); term.dataHandlers[0]('SECOND'); });
      expect(ws.send).not.toHaveBeenCalled();
      const other = document.createElement('input');
      document.body.append(other); other.focus();
      act(() => {
        ws.readyState = MockWebSocket.OPEN; ws.onopen?.(); state('bootstrapping');
      });
      expect(document.activeElement).toBe(other);
      expect(ws.send).not.toHaveBeenCalled();
      act(() => state('ready'));
      const inputFrames = () => ws.send.mock.calls.map(([raw]) => JSON.parse(raw as string)).filter((m) => m.type === 'input');
      expect(inputFrames().map((m) => m.data)).toEqual(['FIRST', 'SECOND']);
      act(() => {
        state('reconnecting');
        state('bootstrapping', 2);
        ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'REPLACEMENT' }) });
        state('ready', 2);
        term.dataHandlers[0]('CURRENT');
      });
      expect(h.term).toBe(term);
      expect(term.write).toHaveBeenCalledWith('REPLACEMENT');
      expect(inputFrames().map((m) => [m.data, m.generation])).toEqual([['FIRST', 1], ['SECOND', 1], ['CURRENT', 2]]);
      expect(view.getByRole('status').textContent).toContain('Terminal connected');
      other.remove();
    });

    it('surfaces failed/closed states, reconnects transport loss without replay and cancels reconnect on disposal', () => {
      vi.useFakeTimers();
      const view = render(<TerminalView sessionId="s1" />);
      const first = h.ws!;
      act(() => {
        first.readyState = MockWebSocket.OPEN;
        first.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
        h.term!.dataHandlers[0]('UNCERTAIN');
        first.onclose?.({ code: 1006 });
      });
      expect(view.getByRole('status').textContent).toContain('may have executed');
      act(() => vi.advanceTimersByTime(1000));
      const next = h.ws!;
      expect(next).not.toBe(first);
      act(() => {
        next.readyState = MockWebSocket.OPEN;
        next.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      });
      expect(next.send.mock.calls.some(([raw]) => String(raw).includes('UNCERTAIN'))).toBe(false);
      act(() => next.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'closed', generation: 1, inputLimit: 65536 }) }));
      expect(view.getByRole('status').textContent).toContain('closed');
      act(() => next.onclose?.({ code: 1006 }));
      view.unmount();
      act(() => vi.advanceTimersByTime(1000));
      expect(h.ws).toBe(next);
    });

    it('blocks oversized raw terminal input instead of streaming it into the CLI', () => {
      const view = render(<TerminalView sessionId="s1" />);
      const ws = h.ws!;
      act(() => {
        h.term!.dataHandlers[0]('prefix');
        h.term!.dataHandlers[0]('x'.repeat(65537));
        h.term!.dataHandlers[0]('\r');
        ws.readyState = MockWebSocket.OPEN;
        ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      });
      const inputs = ws.send.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('"input"'));
      expect(inputs).toHaveLength(2);
      expect(inputs[0]).toContain('"data":"prefix"');
      expect(inputs[1]).toContain('"data":"\\r"');
      expect(view.getByRole('alert').textContent).toContain('Use Paste');
    });

  it('strips OSC color-query replies from terminal input before sending to the PTY', () => {
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    const ws = h.ws!;
    ws.readyState = MockWebSocket.OPEN;
    ws.send.mockClear();
    act(() => ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) }));
    expect(term.dataHandlers.length).toBeGreaterThan(0);

    // A palette report followed by a real keystroke: only the keystroke is sent.
    term.dataHandlers[0]('\x1b]4;0;rgb:2e2e/3434/3636\x07w');
    // A pure report produces no send at all.
    term.dataHandlers[0]('\x1b]11;rgb:0000/0000/0000\x07');

    const inputs = ws.send.mock.calls
      .map((call) => String(call[0]))
      .filter((msg) => msg.includes('input'));
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toContain('"data":"w"');
    expect(inputs[0]).not.toContain('rgb');
  });

  it('suppresses OSC fg/bg/cursor sets and queries but allows palette sets', () => {
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    // A handler is registered for each color-query OSC ident.
    for (const ident of [4, 10, 11, 12]) {
      expect(typeof term.oscHandlers[ident]).toBe('function');
    }
    // Queries (contain '?') are handled (return true) → xterm's reply is suppressed.
    expect(term.oscHandlers[4]('0;?')).toBe(true);
    expect(term.oscHandlers[11]('?')).toBe(true);
    // Indexed-palette (OSC 4) sets fall through (false) so the CLI can recolor.
    expect(term.oscHandlers[4]('0;rgb:2e2e/3434/3636')).toBe(false);
    // But fg/bg/cursor sets are suppressed (true) so the app theme stays put and
    // the CLI can't repaint the shell white on ready.
    expect(term.oscHandlers[10]('rgb:ffff/ffff/ffff')).toBe(true);
    expect(term.oscHandlers[11]('rgb:ffff/ffff/ffff')).toBe(true);
    expect(term.oscHandlers[12]('rgb:ffff/ffff/ffff')).toBe(true);
  });

  it('regression: suppresses every palette+fg/bg/cursor color query so none can reply', () => {
    render(<TerminalView sessionId="s1" />);

    const term = h.term!;
    // The CLI queries all 16 ANSI palette indices: each must be suppressed.
    for (let index = 0; index < 16; index += 1) {
      expect(term.oscHandlers[4](`${index};?`)).toBe(true);
    }
    // ...plus foreground (10), background (11) and cursor (12) color queries.
    expect(term.oscHandlers[10]('?')).toBe(true);
    expect(term.oscHandlers[11]('?')).toBe(true);
    expect(term.oscHandlers[12]('?')).toBe(true);
  });

  const readyState = (ws = h.ws!, extra: Record<string, unknown> = {}) => act(() => {
    ws.readyState = MockWebSocket.OPEN;
    ws.onmessage?.({ data: JSON.stringify({
      type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536, ...extra,
    }) });
  });
  const sentFrames = (ws = h.ws!) => ws.send.mock.calls.map(([raw]) => JSON.parse(raw));
  const sentInput = (ws = h.ws!) => sentFrames(ws).filter((frame) => frame.type === 'input').map((frame) => frame.data);
  type BufferLine = { isWrapped?: boolean; translateToString(trim?: boolean): string };
  const setLines = (lines: Array<{ text: string; wrapped?: boolean }>) => {
    (h.term as unknown as { buffer: { active: { getLine(y: number): BufferLine | undefined } } }).buffer.active.getLine =
      (y) => lines[y] && { isWrapped: lines[y].wrapped ?? false, translateToString: () => lines[y].text };
  };

  it('opens only web and mail links, through the desktop bridge when present', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<TerminalView sessionId="s1" />);
    const activate = (h.term!.options.linkHandler as { activate(event: unknown, uri: string): void }).activate;
    activate(null, 'javascript:alert(1)');
    activate(null, 'not a url');
    expect(open).not.toHaveBeenCalled();
    h.webLinks!(null, 'https://example.com');
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
    const openExternal = vi.fn();
    Object.assign(window, { desktop: { openExternal } });
    activate(null, 'mailto:dev@example.com');
    expect(openExternal).toHaveBeenCalledWith('mailto:dev@example.com');
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens a Ctrl+clicked wrapped URL or printed file path and ignores other clicks', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const failed = vi.spyOn(activity, 'failActivity').mockImplementation(() => undefined);
    const session = { id: 's1', title: 'Session' };
    const fetchImpl = vi.fn(async (url: string) => ({
      ok: true, status: 200, json: async () => (url.includes('/content') ? { path: 'src/app.ts', content: 'x' } : session),
    }));
    vi.stubGlobal('fetch', fetchImpl);
    const view = render(<TerminalView sessionId="s1" />);
    const host = view.container.querySelector<HTMLElement>('.terminal-host')!;
    const click = (col: number, row: number, init: MouseEventInit = { ctrlKey: true }) =>
      fireEvent.mouseDown(host, { button: 0, clientX: col * 10 + 5, clientY: row * 10 + 5, ...init });
    setLines([
      { text: `${'x'.repeat(69)} https://ex` },
      { text: 'ample.com/a done', wrapped: true },
      { text: 'see src/app.ts:3 now' },
    ]);
    click(72, 0);
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 240 }) as DOMRect;
    host.appendChild(screen);
    click(72, 0, {});
    click(72, 0, { ctrlKey: true, button: 2 });
    click(5, 30);
    click(0, 2);
    click(5, 10);
    expect(open).not.toHaveBeenCalled();
    expect(click(2, 1, { metaKey: true })).toBe(false);
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer');

    click(6, 2);
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(takeWorkspaceActions()).toEqual([{ type: 'open-file', session, path: 'src/app.ts' }]);

    // A popped-out console has no workspace, so the file opens in a window of its own.
    const popOut = vi.fn(async () => undefined);
    Object.assign(window, { desktop: { windows: { popOut } } });
    window.history.replaceState(null, '', '?popout=tab');
    try {
      click(6, 2);
      await waitFor(() => expect(popOut).toHaveBeenCalledOnce());
      expect(popOut.mock.calls[0]).toMatchObject([{ label: 'app.ts', tab: { kind: 'file', path: 'src/app.ts', session } }]);
      expect(takeWorkspaceActions()).toEqual([]);
    } finally {
      window.history.replaceState(null, '', '/');
    }

    fetchImpl.mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('offline');
    click(6, 2);
    await waitFor(() => expect(failed).toHaveBeenCalledWith('Could not open src/app.ts: Forbidden'));
    fetchImpl.mockRejectedValueOnce('offline').mockRejectedValueOnce('offline');
    click(6, 2);
    await waitFor(() => expect(failed).toHaveBeenCalledWith('Could not open src/app.ts: offline'));
  });

  it('recreates a lost WebGL renderer a bounded number of times, then keeps the DOM renderer', () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    type Addon = { onContextLoss: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>; clearTextureAtlas: ReturnType<typeof vi.fn> };
    const addon = () => h.webgl as unknown as Addon;
    const lose = (target = addon()) => act(() => target.onContextLoss.mock.calls[0][0]());
    for (let recovery = 1; recovery <= 3; recovery += 1) {
      const lost = addon();
      lose(lost);
      expect(lost.dispose).toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(500); });
      expect(addon()).not.toBe(lost);
      expect(addon().clearTextureAtlas).toHaveBeenCalled();
    }
    const last = addon();
    lose(last);
    last.clearTextureAtlas.mockClear();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(addon()).toBe(last);
    term.refresh.mockClear();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
    expect(last.clearTextureAtlas).not.toHaveBeenCalled();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back to the DOM renderer when a replacement WebGL addon cannot load, and ignores loss after unmount', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const first = h.webgl as unknown as { onContextLoss: ReturnType<typeof vi.fn> };
    act(() => first.onContextLoss.mock.calls[0][0]());
    (term as unknown as { loadAddon: ReturnType<typeof vi.fn> }).loadAddon.mockImplementation(() => {
      throw new Error('WebGL2 unavailable');
    });
    act(() => { vi.advanceTimersByTime(500); });
    const failed = h.webgl as unknown as { clearTextureAtlas: ReturnType<typeof vi.fn> };
    expect(failed).not.toBe(first);
    expect(term.refresh).toHaveBeenCalled();
    expect(failed.clearTextureAtlas).not.toHaveBeenCalled();
    const second = render(<TerminalView sessionId="s2" />);
    const live = h.webgl as unknown as { onContextLoss: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
    const loss = live.onContextLoss.mock.calls[0][0] as () => void;
    second.unmount();
    view.unmount();
    loss();
    expect(live.dispose).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('defers a repaint during replay and applies it once replay writes settle, surviving a rejected replay size', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    readyState(ws);
    term.resize.mockImplementation(() => { throw new Error('not measured'); });
    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'resize', cols: 100, rows: 30 }) });
      ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: 'retained' }) });
    });
    expect(term.write).toHaveBeenCalledWith('retained', expect.any(Function));
    h.webgl!.clearTextureAtlas.mockClear();
    term.refresh.mockClear();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(h.webgl!.clearTextureAtlas).not.toHaveBeenCalled();
    expect(term.refresh).not.toHaveBeenCalled();
    act(() => {
      ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'ready', generation: 1, inputLimit: 65536 }) });
      term.writeCallbacks.shift()!();
    });
    expect(h.webgl!.clearTextureAtlas).toHaveBeenCalled();
    expect(term.refresh).toHaveBeenCalledWith(0, term.rows - 1);
  });

  it('writes a plain exit footer for an unknown exit code and reports it to the owner', () => {
    const onExit = vi.fn();
    render(<TerminalView sessionId="s1" onExit={onExit} />);
    act(() => h.ws!.onmessage?.({ data: JSON.stringify({ type: 'exit', code: null }) }));
    expect(h.term!.write).toHaveBeenCalledWith('\r\n\x1b[90m[session ended]\x1b[0m\r\n', expect.any(Function));
    expect(onExit).toHaveBeenCalledWith(null);
  });

  it('ignores a socket close that arrives after unmount', () => {
    vi.useFakeTimers();
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws!;
    const onclose = ws.onclose!;
    view.unmount();
    onclose({ code: 1006 });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(h.ws).toBe(ws);
  });

  it('retries a fit that xterm rejects before layout and fits on window resize without ResizeObserver', () => {
    vi.useFakeTimers();
    vi.stubGlobal('ResizeObserver', undefined);
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    readyState(ws);
    act(() => { vi.advanceTimersByTime(800); });
    ws.send.mockClear();
    h.fit!.fit.mockImplementation(() => { throw new Error('not measured'); });
    act(() => {
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(120);
    });
    expect(h.fit!.fit).toHaveBeenCalled();
    expect(sentFrames(ws).filter((frame) => frame.type === 'resize')).toEqual([]);
    h.fit!.fit.mockImplementation(() => { term.cols = 90; });
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(sentFrames(ws).filter((frame) => frame.type === 'resize')).toContainEqual(
      { type: 'resize', cols: 90, rows: 24, generation: 1 },
    );
    view.unmount();
  });

  it('refits once the console font loads, even if loading fails, but not after unmount', async () => {
    let resolveReady!: () => void;
    const load = vi.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue([]);
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        load, ready: new Promise<void>((resolve) => { resolveReady = resolve; }),
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
      },
    });
    try {
      const preferences = { prefs: { ...DEFAULT_UI_PREFERENCES }, setPrefs: vi.fn(), reset: vi.fn() };
      vi.spyOn(preferenceHooks, 'useUiPreferences').mockImplementation(() => preferences);
      const view = render(<TerminalView sessionId="s1" />);
      const term = h.term!;
      expect(load).toHaveBeenCalledWith(expect.stringMatching(/px "/));
      term.refresh.mockClear();
      await act(async () => {});
      expect(term.refresh).toHaveBeenCalled();
      preferences.prefs = { ...preferences.prefs, terminalTextSize: 'large' };
      view.rerender(<TerminalView sessionId="s1" />);
      expect(load).toHaveBeenCalledTimes(2);
      term.refresh.mockClear();
      await act(async () => {});
      expect(term.refresh).toHaveBeenCalled();
      view.unmount();
      term.refresh.mockClear();
      await act(async () => { resolveReady(); });
      expect(term.refresh).not.toHaveBeenCalled();
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts;
    }
  });

  it('coalesces scroll repaints and clear-input placement per frame, hiding controls when no row is free', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const runFrames = () => act(() => { for (const cb of frames.splice(0)) cb(0); });
    runFrames();
    term.refresh.mockClear();
    term.scrollHandlers[0]();
    term.scrollHandlers[0]();
    expect(frames).toHaveLength(1);
    runFrames();
    expect(term.refresh).toHaveBeenCalledTimes(1);

    const button = view.container.querySelector<HTMLElement>('.terminal-clear-input')!;
    const improve = view.container.querySelector<HTMLElement>('.terminal-improve-input')!;
    term.renderHandlers[0]();
    term.renderHandlers[0]();
    expect(frames).toHaveLength(1);
    runFrames();
    expect(button.style.top).toBe('');

    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    screen.getBoundingClientRect = () => ({ top: 0, right: 800 }) as DOMRect;
    improve.getBoundingClientRect = () => ({ left: 760 }) as DOMRect;
    view.container.querySelector('.terminal-host')!.appendChild(screen);
    term.lines = Array.from({ length: 24 }, () => 'x'.repeat(80));
    term.renderHandlers[0]();
    runFrames();
    expect(button.style.visibility).toBe('hidden');
    expect(improve.style.visibility).toBe('hidden');
    term.lines = ['❯ ok'];
    term.renderHandlers[0]();
    runFrames();
    expect(button.style.visibility).toBe('');
    expect(improve.style.top).toBe(button.style.top);
  });

  it('reports a clear-input or console insert that cannot take focus, without sending input', () => {
    const view = render(<><button>Elsewhere</button><TerminalView sessionId="s1" /></>);
    const term = h.term!;
    const ws = h.ws!;
    expect(requestTerminalInsert('s1', 'early')).toBe(false);
    readyState(ws);
    ws.send.mockClear();
    view.getByRole('button', { name: 'Elsewhere' }).focus();
    term.focus.mockImplementation(() => { throw new Error('disposed'); });
    fireEvent.click(view.getByRole('button', { name: 'Clear input line' }));
    expect(view.getByRole('alert')).toHaveTextContent('Clear input was not sent');
    expect(requestTerminalInsert('s1', 'later')).toBe(false);
    expect(sentInput(ws)).toEqual([]);
  });

  it('replaces only its own session input line with inserted text, never submitting', () => {
    render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    term.paste.mockImplementation((text: string) => term.dataHandlers[0](text));
    readyState(ws);
    ws.send.mockClear();
    expect(requestTerminalInsert('other', 'nope')).toBe(false);
    expect(requestTerminalInsert('s1', 'add tests')).toBe(true);
    expect(requestTerminalInsert('s1', '')).toBe(true);
    term.paste.mockImplementation(() => { throw new Error('gone'); });
    expect(requestTerminalInsert('s1', 'lost')).toBe(false);
    expect(sentInput(ws)).toEqual(['\x01\x0b', 'add tests', '\x01\x0b', '\x01\x0b']);
  });

  it('improves the typed draft and inserts it only when the console is ready', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ prompt: 'Fix the login bug' }) }));
    vi.stubGlobal('fetch', fetchImpl);
    const view = render(<TerminalView sessionId="s1" />);
    const term = h.term!;
    const ws = h.ws!;
    term.paste.mockImplementation((text: string) => term.dataHandlers[0](text));
    term.lines = ['❯ fix the bug'];
    readyState(ws);
    ws.send.mockClear();
    const draft = () => view.getByPlaceholderText('Type or paste the prompt you want to send');
    const improveAndInsert = async () => {
      await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Improve' })); });
      fireEvent.click(await view.findByRole('button', { name: 'Insert into console' }));
    };

    fireEvent.click(view.getByRole('button', { name: 'Improve prompt' }));
    expect(draft()).toHaveValue('fix the bug');
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(view.queryByRole('dialog')).toBeNull();
    expect(sentInput(ws)).toEqual([]);

    fireEvent.click(view.getByRole('button', { name: 'Improve prompt' }));
    await improveAndInsert();
    expect(view.queryByRole('dialog')).toBeNull();
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toContain('/prompts/improve');
    expect(sentInput(ws)).toEqual(['\x01\x0b', 'Fix the login bug']);

    fireEvent.click(view.getByRole('button', { name: 'Improve prompt' }));
    act(() => ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'reconnecting', generation: 1, inputLimit: 65536 }) }));
    await improveAndInsert();
    expect(view.getByRole('alert')).toHaveTextContent('The improved prompt was not inserted');
    expect(sentInput(ws)).toEqual(['\x01\x0b', 'Fix the login bug']);
  });

  it('reports quiet output, unsupported heartbeats and untouched input, and reconnects on request', () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<TerminalView sessionId="s1" diagnosticsOpen />);
    const ws = h.ws!;
    readyState(ws);
    const region = () => view.getByRole('region', { name: 'Session diagnostics' });
    expect(region()).toHaveTextContent('Heartbeat unavailable on this backend');
    expect(region()).toHaveTextContent('No input sent from this view.');
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(view.getByRole('status')).toHaveTextContent(/No terminal output for 3\ds/);
    fireEvent.click(view.getByRole('button', { name: 'Reconnect terminal' }));
    expect(h.ws).not.toBe(ws);
    h.permissions!.onChanged();
    const replacement = h.ws!;
    act(() => replacement.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'failed', generation: 1, inputLimit: 65536 }) }));
    fireEvent.click(view.getByRole('button', { name: 'Reconnect (input is not replayed)' }));
    expect(h.ws).not.toBe(replacement);
  });

  it('shows a pending heartbeat check and the age of acknowledged input in diagnostics', () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<TerminalView sessionId="s1" diagnosticsOpen />);
    const term = h.term!;
    const ws = h.ws!;
    readyState(ws, { heartbeat: true });
    const region = () => view.getByRole('region', { name: 'Session diagnostics' });
    expect(region()).toHaveTextContent('Checking connection...');
    act(() => {
      term.dataHandlers[0]('a');
      ws.onmessage?.({ data: JSON.stringify({ type: 'ack', generation: 1, seq: 1, outcome: 'written', reason: '' }) });
      vi.advanceTimersByTime(3000);
    });
    expect(region()).toHaveTextContent(/Last input sent 3s ago; terminal write acknowledged/);
  });

  it('notes an unsendable health probe and pauses heartbeat checks while hidden', () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(<TerminalView sessionId="s1" />);
    const ws = h.ws! as unknown as MockWebSocket;
    ws.send.mockImplementation((raw: string) => {
      if (JSON.parse(raw).type === 'ping') throw new Error('closing');
    });
    readyState(h.ws!, { heartbeat: true });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(view.getByRole('status')).toHaveTextContent('Connection health check could not be sent');
    ws.send.mockReset();
    visibility.mockReturnValue('hidden');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(sentFrames(h.ws!).filter((frame) => frame.type === 'ping')).toEqual([]);
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('copies text the CLI sends via OSC 52 and ignores clipboard read queries', async () => {
    const copyText = vi.fn(async () => ({ ok: true }));
    Object.assign(window, { desktop: { copyText } });
    render(<TerminalView sessionId="s1" />);
    expect(h.term!.oscHandlers[52]('c;?')).toBe(true);
    await act(async () => { expect(h.term!.oscHandlers[52](`c;${btoa('hello')}`)).toBe(true); });
    expect(copyText).toHaveBeenCalledOnce();
    expect(copyText).toHaveBeenCalledWith('hello');
  });

  it('passes key releases and unrelated shortcuts to xterm, and keeps copy usable during a pending paste', async () => {
    const copyText = vi.fn(async () => ({ ok: true }));
    Object.assign(window, { desktop: { copyText } });
    const f = textPasteFixture(vi.fn(() => new Promise<Response>(() => {})));
    const key = (init: KeyboardEventInit, type = 'keydown') => f.term.keyHandler!(new KeyboardEvent(type, { cancelable: true, ...init }));
    expect(key({ key: 'v', ctrlKey: true }, 'keyup')).toBe(true);
    expect(key({ key: 'a', ctrlKey: true })).toBe(true);
    f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(key({ key: 'a', ctrlKey: true })).toBe(false);
    f.term.hasSelection.mockReturnValue(true);
    f.term.getSelection.mockReturnValue('selected');
    await act(async () => { expect(key({ key: 'c', ctrlKey: true })).toBe(false); });
    expect(copyText).toHaveBeenCalledWith('selected');
    expect(f.view.getByText(/Saving pasted text as a file/)).toBeTruthy();
  });

  it('refuses pastes while the console is reconnecting instead of queueing them', () => {
    const fetchImpl = vi.fn();
    const f = textPasteFixture(fetchImpl);
    act(() => f.ws.onmessage?.({ data: JSON.stringify({ type: 'state', version: 2, state: 'reconnecting', generation: 1, inputLimit: 65536 }) }));
    f.paste('small');
    expect(f.view.getByRole('alert')).toHaveTextContent('Paste delivery is unconfirmed');
    f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    expect(f.view.getByRole('alert')).toHaveTextContent('The terminal is not ready');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(f.input()).toEqual([]);
  });

  it('ignores untrusted paste events of any size without pasting', () => {
    const f = textPasteFixture(vi.fn());
    for (const text of ['small', 'x'.repeat(INLINE_PASTE_BYTES + 1)]) {
      act(() => f.onPaste({
        preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: false,
        clipboardData: { getData: () => text, files: [], items: [] },
      } as unknown as ClipboardEvent));
    }
    expect(f.term.paste).not.toHaveBeenCalled();
    expect(f.input()).toEqual([]);
  });

  it('keeps a saved paste reference out of the console when a dialog owns input or delivery fails', async () => {
    let resolve!: (response: unknown) => void;
    const saved = { ok: true, status: 201, json: async () => ({ sessionId: 's1', path: 'C:\\saved.txt' }) };
    const f = textPasteFixture(vi.fn(() => new Promise((done) => { resolve = done; })));
    f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    await act(async () => { resolve(saved); });
    dialog.remove();
    expect(f.view.getByRole('alert')).toHaveTextContent('The terminal target changed');
    expect(f.term.paste).not.toHaveBeenCalled();

    f.term.paste.mockImplementation(() => { throw new Error('gone'); });
    f.paste('y'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { resolve(saved); });
    expect(f.view.getByRole('alert')).toHaveTextContent('reference delivery is unconfirmed');
  });

  it('explains an oversized upload and keeps the cancel message when the aborted upload rejects', async () => {
    const tooLarge = textPasteFixture(vi.fn(async () => ({
      ok: false, status: 413, json: async () => ({ error: { message: 'too large' } }),
    })));
    tooLarge.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(tooLarge.view.getByRole('alert')).toHaveTextContent('exceeds the attachment size limit');
    cleanup();

    const f = textPasteFixture(vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })));
    f.paste('x'.repeat(INLINE_PASTE_BYTES + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { fireEvent.click(f.view.getByRole('button', { name: 'Cancel text paste' })); });
    expect(f.view.getByRole('alert')).toHaveTextContent('Text paste cancelled');
  });

  it('reports clipboard attachments the desktop bridge cannot provide', async () => {
    const f = textPasteFixture(vi.fn());
    const pasteFile = () => act(async () => f.onPaste({
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), isTrusted: true,
      clipboardData: { getData: () => '', files: [new File(['x'], 'shot.png')], items: [] },
    } as unknown as ClipboardEvent));
    await pasteFile();
    expect(f.view.getByRole('alert')).toHaveTextContent(attachmentFailureMessage('attachment-unavailable'));
    Object.assign(window, { desktop: { readImage: vi.fn(async () => ({ status: 'none' })) } });
    await pasteFile();
    expect(f.view.getByRole('alert')).toHaveTextContent(attachmentFailureMessage('attachment-unavailable'));
    expect(f.term.paste).not.toHaveBeenCalled();
  });

  it('reads right-click paste text from the desktop bridge or browser clipboard, ignoring unreadable ones', async () => {
    const f = textPasteFixture(vi.fn());
    const textarea = f.view.container.querySelector('textarea')!;
    const rightClick = () => act(async () => {
      fireEvent.contextMenu(textarea);
      await vi.advanceTimersByTimeAsync(0);
    });
    Object.assign(window, { desktop: { readText: vi.fn(async () => { throw new Error('denied'); }) } });
    await rightClick();
    delete (window as unknown as { desktop?: unknown }).desktop;
    vi.stubGlobal('navigator', { userAgent: 'Windows NT', clipboard: { readText: vi.fn(async () => 'from browser') } });
    await rightClick();
    vi.stubGlobal('navigator', { userAgent: 'Windows NT', clipboard: { readText: vi.fn(async () => { throw new Error('denied'); }) } });
    await rightClick();
    vi.stubGlobal('navigator', { userAgent: 'Windows NT' });
    await rightClick();
    expect(f.term.paste.mock.calls).toEqual([['from browser']]);

    const readText = vi.fn(async () => 'not owned');
    vi.stubGlobal('navigator', { userAgent: 'Windows NT', clipboard: { readText } });
    const other = document.createElement('input');
    document.body.append(other);
    other.focus();
    await rightClick();
    expect(readText).not.toHaveBeenCalled();
    other.remove();
  });

  it('records input and composition events without content in opt-in diagnostics', () => {
    const view = render(<TerminalView sessionId="s1" diagnosticsOpen />);
    readyState();
    fireEvent.click(view.getByRole('checkbox', { name: /Record terminal input metadata/ }));
    const textarea = view.container.querySelector('.terminal-host textarea')!;
    act(() => {
      textarea.dispatchEvent(new InputEvent('beforeinput', { bubbles: true }));
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '\u65e5\u672c' }));
    });
    const records = JSON.parse(view.getByLabelText('Terminal input metadata').textContent!) as Array<{ source: string; bytes: number }>;
    expect(records.map(({ source, bytes }) => ({ source, bytes }))).toEqual([
      { source: 'beforeinput', bytes: 0 },
      { source: 'input', bytes: 0 },
      { source: 'compositionend', bytes: 6 },
    ]);
  });
});
