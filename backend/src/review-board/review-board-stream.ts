import type { ReviewBoardPerspectiveEvent, ReviewBoardStreamSink } from './review-board-contract.js';

/** The slice of an HTTP response a review stream writes to. */
export interface NdjsonResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  flushHeaders(): void;
  write(chunk: string): unknown;
  end(): unknown;
  on(event: 'close', listener: () => void): unknown;
  readonly writableFinished: boolean;
}

/**
 * Serves a review run as newline-delimited JSON. `run` observes the run through
 * the sink; a client disconnect only aborts that observation (the run is owned
 * by the service). A heartbeat line is written every `heartbeatMs` so clients
 * can tell a quiet run from a dead socket. A failure is written as a
 * perspective-less `failed` event before the stream ends.
 */
export function streamReviewBoard(
  res: NdjsonResponse,
  run: (sink: ReviewBoardStreamSink, signal: AbortSignal) => Promise<unknown>,
  options: { heartbeatMs: number; now: () => string; onError: (error: unknown) => void },
): Promise<void> {
  const controller = new AbortController();
  let closed = false;
  // Listen on the response: the request's 'close' fires as soon as the body is read.
  res.on('close', () => {
    if (!res.writableFinished) {
      closed = true;
      controller.abort();
    }
  });
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const write = (event: ReviewBoardPerspectiveEvent): void => {
    if (!closed) res.write(`${JSON.stringify(event)}\n`);
  };
  const heartbeat = setInterval(() => write({ type: 'heartbeat', at: options.now() }), options.heartbeatMs);
  return run({ emit: write }, controller.signal)
    .then(() => undefined, (error: unknown) => {
      options.onError(error);
      write({ type: 'failed', perspectiveId: '', error: error instanceof Error ? error.message : String(error) });
    })
    .finally(() => {
      clearInterval(heartbeat);
      if (!closed) res.end();
    });
}
