import type { Request, Response, Router } from 'express';
import type { Logger } from '../kernel/logger.js';
import type { HttpHandler, Route } from './http-contract.js';
import { causeChain, describeUnexpectedError, toErrorResult } from './http-error-mapper.js';

/** Reports faults the client is not told about, so a 500 is never silent. */
interface HttpFaultLogger {
  /** `warn`/`info`/`debug` enable request activity logging when present. */
  logger: Pick<Logger, 'error'> & Partial<Pick<Logger, 'warn' | 'info' | 'debug'>>;
  method: string;
  path: string;
  /** Records request starts and ends for the event-loop watchdog's activity trail. */
  trail?: (text: string) => void;
}

/** Requests slower than this are logged at info even when they are routine reads. */
export const SLOW_REQUEST_MS = 3_000;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let requestSequence = 0;

function logActivity(
  fault: HttpFaultLogger | undefined,
  req: Request,
  entry: { requestId: string; status: number | null; durationMs: number; error?: { kind: string; message: string; causes?: string[] } },
): void {
  if (!fault) return;
  const method = (req.method ?? fault.method).toUpperCase();
  fault.trail?.(`end ${entry.status ?? 'abandoned'} ${method} ${fault.path} ${entry.requestId} ${entry.durationMs}ms`);
  const data = { ...entry, method, route: fault.path, url: req.originalUrl ?? req.url };
  const { logger } = fault;
  if (entry.status === null) logger.info?.('Request abandoned by the caller', data);
  else if (entry.status >= 500) logger.error('Request failed', data);
  else if (entry.status >= 400) logger.warn?.('Request rejected', data);
  else if (MUTATING.has(method) || entry.durationMs >= SLOW_REQUEST_MS) logger.info?.('Request completed', data);
  else logger.debug?.('Request completed', data);
}

/**
 * Adapts a framework-agnostic {@link HttpHandler} to an Express handler,
 * translating thrown errors into HTTP responses via the error mapper.
 */
export function toExpressHandler(handler: HttpHandler, fault?: HttpFaultLogger) {
  return async (req: Request, res: Response): Promise<void> => {
    const startedAt = Date.now();
    const incoming = req.headers?.['x-request-id'];
    const requestId = typeof incoming === 'string' && incoming ? incoming.slice(0, 64) : `r${++requestSequence}`;
    res.setHeader?.('x-request-id', requestId);
    fault?.trail?.(`start ${(req.method ?? fault.method).toUpperCase()} ${fault.path} ${requestId}`);
    // Long AI routes must stop doing physical work when the caller goes away,
    // so the request lifecycle is published to handlers as an AbortSignal.
    // `close` fires for a normal end too, hence the writableEnded guard: only
    // a close *before* the reply was written means the client disconnected.
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    const abortIfUnfinished = (): void => {
      if (!res.writableEnded) abort();
    };
    req.once('aborted', abort);
    res.once('close', abortIfUnfinished);
    try {
      const result = await handler({
        params: req.params as unknown as Record<string, string>,
        query: req.query as unknown as Record<string, string | undefined>,
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
      });
      // Writing to a disconnected response throws ERR_STREAM_WRITE_AFTER_END
      // and would replace a real error with a misleading one.
      if (controller.signal.aborted) {
        logActivity(fault, req, { requestId, status: null, durationMs: Date.now() - startedAt });
        return;
      }
      res.status(result.status).json(result.body);
      logActivity(fault, req, { requestId, status: result.status, durationMs: Date.now() - startedAt });
    } catch (error) {
      // Logged even when the caller has gone: an abandoned request still ran
      // real work, and the fault that broke it is worth the same diagnosis.
      const unexpected = describeUnexpectedError(error);
      if (unexpected && fault) {
        fault.logger.error('Unhandled error while serving request', {
          requestId,
          method: fault.method,
          path: fault.path,
          url: req.originalUrl ?? req.url,
          ...unexpected,
        });
      }
      const result = toErrorResult(error);
      const detail = (result.body as { error: { kind: string; message: string } }).error;
      const causes = error instanceof Error ? causeChain(error) : [];
      logActivity(fault, req, {
        requestId,
        status: controller.signal.aborted ? null : result.status,
        durationMs: Date.now() - startedAt,
        error: { kind: detail.kind, message: unexpected?.message ?? detail.message, ...(causes.length > 0 ? { causes } : {}) },
      });
      if (controller.signal.aborted) return;
      res.status(result.status).json(result.body);
    } finally {
      req.removeListener('aborted', abort);
      res.removeListener('close', abortIfUnfinished);
    }
  };
}

/** Registers every route in the table onto an Express router. */
export function mountRoutes(
  router: Router,
  routes: Route[],
  logger?: HttpFaultLogger['logger'],
  trail?: HttpFaultLogger['trail'],
): void {
  for (const route of routes) {
    router[route.method](
      route.path,
      toExpressHandler(
        route.handler,
        logger && { logger, method: route.method, path: route.path, ...(trail ? { trail } : {}) },
      ),
    );
  }
}
