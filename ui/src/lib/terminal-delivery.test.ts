import { describe, it, expect, vi } from 'vitest';
import {
  createTerminalDelivery, chunkByUtf8Bytes, MAX_QUEUED_INPUT_BYTES, MAX_QUEUED_INPUT_FRAMES,
} from './terminal-delivery.js';
import type { ClientMessage, ServerMessage, TerminalState } from './terminal-protocol.js';

function fixture() {
  const sent: ClientMessage[] = [];
  const statuses: Array<{ state: TerminalState; notice: string }> = [];
  let throws = false;
  const delivery = createTerminalDelivery({
    send: (message) => { if (throws) throw new Error('send failed'); sent.push(message); },
    status: (state, notice) => statuses.push({ state, notice }),
  });
  const state = (state: TerminalState, generation = 1, inputLimit = 16) =>
    delivery.receive({ type: 'state', version: 2, state, generation, inputLimit });
  const ack = (seq: number, outcome: 'written' | 'rejected' | 'uncertain' = 'written', generation = 1) =>
    delivery.receive({ type: 'ack', seq, generation, outcome, reason: 'reason' });
  return { delivery, sent, statuses, state, ack, failSend: () => { throws = true; } };
}

describe('terminal input delivery', () => {
  it('drops pre-setup input and only delivers new explicit answers while the task stays queued on the server', () => {
    const f = fixture();
    f.state('bootstrapping');
    f.delivery.offer('stale task');
    f.state('awaiting-input');
    expect(f.sent).toEqual([]);
    expect(f.delivery.writable()).toBe(true);
    f.delivery.resize(80, 24);
    f.delivery.offer('n\r');
    expect(f.sent.at(-1)).toMatchObject({ type: 'input', data: 'n\r' });
    f.ack(1);
    f.state('bootstrapping');
    expect(f.delivery.writable()).toBe(false);
    f.state('ready');
    f.delivery.offer('new task');
    expect(f.sent.at(-1)).toMatchObject({ type: 'input', data: 'new task' });
  });
  it('encodes only bounded prefixes rather than repeatedly encoding the whole remaining payload', () => {
    const f = fixture();
    const text = 'x'.repeat(128 * 1024);
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      f.state('ready', 1, 16384);
      f.delivery.offer(text);
      for (let seq = 1; seq <= 8; seq++) f.ack(seq);
      expect(f.sent.filter((message) => message.type === 'input').map((message) => message.data).join('')).toBe(text);
      const work = encode.mock.calls.reduce((sum, [input]) => sum + (input?.length ?? 0), 0);
      expect(work).toBeLessThanOrEqual(text.length * 4);
      expect(encode.mock.calls.filter(([input]) => (input?.length ?? 0) > 16385)).toHaveLength(1);
    } finally {
      encode.mockRestore();
    }
  });

  it('bounds queued bytes including outstanding input, rejects whole offers and recovers after acknowledgements', () => {
    const f = fixture();
    expect(f.delivery.writable()).toBe(false);
    expect(f.delivery.offer('x'.repeat(MAX_QUEUED_INPUT_BYTES))).toBe(true);
    expect(f.delivery.offer('overflow')).toBe(false);
    expect(f.statuses.at(-1)?.notice).toContain('not queued');
    f.state('ready', 1, 16384);
    expect(f.delivery.writable()).toBe(true);
    expect(f.delivery.offer('still full')).toBe(false);
    f.ack(1);
    expect(f.delivery.offer('new')).toBe(true);
    expect(f.statuses.at(-1)?.notice).toBe('');
    expect(f.delivery.offer('x'.repeat(MAX_QUEUED_INPUT_BYTES + 1))).toBe(false);
    const unicode = fixture();
    expect(unicode.delivery.offer('\u{1f600}'.repeat(MAX_QUEUED_INPUT_BYTES / 4 + 1))).toBe(false);
    expect(unicode.sent).toEqual([]);
    const recovering = fixture();
    recovering.state('ready');
    recovering.delivery.receive({ type: 'checkout-recovery', requestId: 1, detail: 'Replace?' });
    expect(recovering.delivery.writable()).toBe(false);
  });

  it('bounds queued and in-flight frame counts even for tiny input and drains in order', () => {
    const f = fixture();
    for (let index = 0; index < MAX_QUEUED_INPUT_FRAMES; index++) expect(f.delivery.offer('x')).toBe(true);
    expect(f.delivery.offer('overflow')).toBe(false);
    f.state('ready', 1, MAX_QUEUED_INPUT_BYTES);
    expect(f.sent).toHaveLength(256);
    f.ack(1);
    expect(f.sent).toHaveLength(257);
    f.delivery.disconnect(true);
    f.state('connecting', 0);
    expect(f.delivery.offer('fresh')).toBe(true);
    f.state('ready', 2);
    expect(f.sent.at(-1)).toMatchObject({ data: 'fresh', generation: 2 });
  });

  it('discards queued input and dialog keystrokes during worktree selection', () => {
    const f = fixture();
    f.delivery.offer('before picker');
    f.delivery.receive({ type: 'worktree-selection', requestId: 1, choices: [{ id: 't1', checkoutPath: 'C:\\task1', ref: 'task1' }] });
    f.delivery.offer('typing in picker');
    f.state('ready');
    expect(f.sent).toEqual([]);
    f.delivery.offer('new intent');
    expect(f.sent).toEqual([{ type: 'input', data: 'new intent', generation: 1, seq: 1 }]);
  });
  it('discards pre-launch input on recovery consent and does not replay typing from the dialog', () => {
    const f = fixture();
    f.delivery.offer('old input');
    f.delivery.receive({ type: 'checkout-recovery', requestId: 1, detail: 'Replace?' });
    f.delivery.offer('dialog keystrokes');
    f.state('connecting', 0);
    f.state('ready');
    expect(f.sent).toEqual([]);
    f.delivery.offer('new input');
    expect(f.sent).toEqual([{ type: 'input', data: 'new input', generation: 1, seq: 1 }]);
    const empty = fixture();
    empty.delivery.receive({ type: 'checkout-recovery', requestId: 1, detail: 'Replace?' });
    empty.delivery.disconnect(true);
    empty.state('connecting', 0);
    empty.delivery.offer('after reconnect');
    empty.state('ready');
    expect(empty.sent).toEqual([{ type: 'input', data: 'after reconnect', generation: 1, seq: 1 }]);
  });
  it('buffers FIRST and SECOND once before ready, sends initial geometry and bounds outstanding bytes until ack', () => {
    const f = fixture();
    f.delivery.offer(''); f.delivery.offer('FIRST'); f.delivery.offer('SECOND');
    f.delivery.resize(80, 24); f.delivery.resize(100, 30);
    f.state('bootstrapping');
    expect(f.sent).toEqual([]);
    f.state('ready');
    expect(f.sent).toEqual([
      { type: 'resize', cols: 100, rows: 30, generation: 1 },
      { type: 'input', data: 'FIRST', generation: 1, seq: 1 },
      { type: 'input', data: 'SECOND', generation: 1, seq: 2 },
    ]);
    f.state('ready'); f.delivery.resize(100, 30);
    expect(f.sent).toHaveLength(3);
    f.ack(1); f.ack(2); f.ack(99);
    f.delivery.offer('another');
    expect(f.sent).toHaveLength(4);
  });
  it('re-sends an already-sent size on request so another console cannot leave the PTY at its width', () => {
    const f = fixture();
    f.delivery.reassertGeometry();
    f.state('ready');
    expect(f.sent).toEqual([]);
    f.delivery.resize(100, 30);
    f.delivery.resize(100, 30);
    f.delivery.reassertGeometry();
    expect(f.sent).toEqual([
      { type: 'resize', cols: 100, rows: 30, generation: 1 },
      { type: 'resize', cols: 100, rows: 30, generation: 1 },
    ]);
  });
  it('streams an oversized paste through the budget window in order instead of failing', () => {
    const f = fixture();
    f.state('ready', 1, 4); // 4-byte outstanding window
    f.delivery.offer('abcdefghij'); // 10 ASCII bytes — larger than the window
    // Only the first window-sized frame goes out; the rest wait for acks.
    expect(f.sent).toEqual([{ type: 'input', data: 'abcd', generation: 1, seq: 1 }]);
    f.ack(1);
    expect(f.sent.at(-1)).toEqual({ type: 'input', data: 'efgh', generation: 1, seq: 2 });
    f.ack(2);
    expect(f.sent.at(-1)).toEqual({ type: 'input', data: 'ij', generation: 1, seq: 3 });
    f.ack(3);
    // The whole paste was delivered in order and the connection never failed.
    expect(f.sent.map((m) => (m as Extract<ClientMessage, { type: 'input' }>).data).join('')).toBe(
      'abcdefghij',
    );
    expect(f.statuses.some((s) => s.state === 'failed')).toBe(false);
  });
  it('defers a multi-byte code point that cannot fit the remaining window until acks free space', () => {
    const f = fixture();
    f.state('ready', 1, 4);
    f.delivery.offer('a'); // 1 byte — sent, leaving 3 free in the window
    f.delivery.offer('😀'); // 4 bytes — cannot fit 3, must not be split, waits
    expect(f.sent).toEqual([{ type: 'input', data: 'a', generation: 1, seq: 1 }]);
    f.ack(1); // frees the window
    expect(f.sent.at(-1)).toEqual({ type: 'input', data: '😀', generation: 1, seq: 2 });
  });
  it('slices already-queued input to fit a smaller limit the server later advertises', () => {
    const f = fixture();
    f.delivery.offer('long text'); // buffered before the limit is known
    f.state('ready', 1, 2); // server advertises a 2-byte window
    expect(f.sent).toEqual([{ type: 'input', data: 'lo', generation: 1, seq: 1 }]);
    expect(f.statuses.some((s) => s.state === 'failed')).toBe(false);
  });
  it('still makes progress from an empty window when the server advertises a zero limit', () => {
    const f = fixture();
    f.state('ready', 1, 0);
    f.delivery.offer('X');
    expect(f.sent).toEqual([{ type: 'input', data: 'X', generation: 1, seq: 1 }]);
  });
  it('discards unsent/uncertain data on loss, and never retransmits into another epoch', () => {
    const f = fixture();
    f.state('ready'); f.delivery.offer('executed?');
    f.delivery.disconnect(true);
    expect(f.statuses.at(-1)?.notice).toContain('1 unacknowledged');
    f.delivery.offer('not writable');
    f.state('connecting', 0); f.delivery.offer('new');
    f.state('ready', 2);
    expect(f.sent).toEqual([
      { type: 'input', data: 'executed?', generation: 1, seq: 1 },
      { type: 'input', data: 'new', generation: 2, seq: 1 },
    ]);
    f.ack(1, 'written', 1); // Old-epoch ack cannot release new-epoch ownership.
    f.state('bootstrapping', 3);
    expect(f.statuses.at(-1)?.notice).toContain('generation changed');
    f.state('ready', 3);
    expect(f.sent).toHaveLength(2);
  });
  it('reports closed/failed/reconnecting states, including rejection when nothing was queued', () => {
    for (const state of ['closed', 'failed', 'reconnecting'] as const) {
      const f = fixture();
      f.state(state); f.delivery.offer('not sent');
      expect(f.sent).toEqual([]);
      expect(f.statuses.at(-1)?.notice).toContain('not writable');
    }
    const f = fixture(); f.delivery.disconnect(false);
    expect(f.statuses.at(-1)?.state).toBe('failed');
  });
  it('stops on rejected/uncertain acknowledgements or send exceptions, without retry', () => {
    for (const outcome of ['rejected', 'uncertain'] as const) {
      const f = fixture();
      f.state('ready'); f.delivery.offer('X'); f.ack(1, outcome);
      expect(f.statuses.at(-1)?.notice).toContain(outcome);
      f.delivery.offer('\r'); expect(f.sent).toHaveLength(1);
    }
    const f = fixture(); f.state('ready'); f.failSend(); f.delivery.offer('X');
    expect(f.statuses.at(-1)?.notice).toContain('1 unacknowledged');
    const resize = fixture(); resize.failSend(); resize.delivery.resize(80, 24); resize.state('ready');
    expect(resize.statuses.at(-1)?.notice).toContain('Connection write failed');
    f.delivery.receive({ type: 'output', data: '' } as ServerMessage);
  });
});

describe('chunkByUtf8Bytes', () => {
  it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])('rejects invalid chunk sizes without looping: %s', (size) => {
    expect(() => chunkByUtf8Bytes('input', size)).toThrow(RangeError);
  });
  it('returns an empty list for empty input', () => {
    expect(chunkByUtf8Bytes('', 4)).toEqual([]);
  });
  it('returns the whole string when it already fits', () => {
    expect(chunkByUtf8Bytes('abc', 8)).toEqual(['abc']);
  });
  it('splits ASCII on exact byte boundaries', () => {
    expect(chunkByUtf8Bytes('abcdef', 4)).toEqual(['abcd', 'ef']);
  });
  it('never splits a multi-byte code point across a boundary', () => {
    // 'a' (1 byte) + '😀' (4 bytes) + 'b' (1 byte); a 4-byte window must keep
    // the emoji intact rather than cutting it into replacement characters.
    const pieces = chunkByUtf8Bytes('a😀b', 4);
    expect(pieces).toEqual(['a', '😀', 'b']);
    for (const piece of pieces) expect(piece).not.toContain('\uFFFD');
  });
  it('emits a lone code point wider than the window whole rather than stalling', () => {
    expect(chunkByUtf8Bytes('😀', 2)).toEqual(['😀']);
  });
});
