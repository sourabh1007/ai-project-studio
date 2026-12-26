import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamReviewBoard, type NdjsonResponse } from './review-board-stream.js';

function response() {
  let onClose = (): void => undefined;
  const res = {
    writableFinished: false,
    lines: [] as unknown[],
    writeHead: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => { res.lines.push(JSON.parse(chunk)); }),
    end: vi.fn(),
    on: vi.fn((_event: 'close', listener: () => void) => { onClose = listener; }),
    close: () => onClose(),
  };
  return res satisfies NdjsonResponse & Record<string, unknown>;
}

const options = (onError = vi.fn()) => ({ heartbeatMs: 15_000, now: () => 'now', onError });

describe('streamReviewBoard', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('streams events with heartbeats while the run is quiet, then ends', async () => {
    vi.useFakeTimers();
    const res = response();
    let finish!: () => void;
    const done = streamReviewBoard(res, (sink) => {
      sink.emit({ type: 'phase', phase: 'reviewing' });
      return new Promise<void>((resolve) => { finish = resolve; });
    }, options());
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ 'Content-Type': 'application/x-ndjson' }));
    await vi.advanceTimersByTimeAsync(30_000);
    finish();
    await done;
    expect(res.lines).toEqual([{ type: 'phase', phase: 'reviewing' }, { type: 'heartbeat', at: 'now' }, { type: 'heartbeat', at: 'now' }]);
    expect(res.end).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(res.lines).toHaveLength(3);
  });

  it('detaches the observer on a client disconnect without writing to the closed socket', async () => {
    const res = response();
    let observed!: AbortSignal;
    let emit!: (event: { type: 'phase'; phase: 'reviewing' }) => void;
    const done = streamReviewBoard(res, (sink, signal) => {
      observed = signal;
      emit = (event) => sink.emit(event);
      return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    }, options());
    res.close();
    emit({ type: 'phase', phase: 'reviewing' });
    await done;
    expect(observed.aborted).toBe(true);
    expect(res.write).not.toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it('ignores the close that follows a finished response and reports failures as a stream event', async () => {
    const res = response();
    const onError = vi.fn();
    await streamReviewBoard(res, async () => {
      res.writableFinished = true;
      res.close();
      res.writableFinished = false;
      throw new Error('No review');
    }, options(onError));
    await streamReviewBoard(res, () => Promise.reject('plain'), options(onError));
    expect(onError).toHaveBeenCalledTimes(2);
    expect(res.lines).toEqual([
      { type: 'failed', perspectiveId: '', error: 'No review' },
      { type: 'failed', perspectiveId: '', error: 'plain' },
    ]);
  });
});
