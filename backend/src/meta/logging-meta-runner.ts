import type { Logger } from '../kernel/logger.js';
import type { MetaRequest, MetaRunner, MetaRunResult } from './meta-runner.js';

export interface LoggingMetaRunnerDeps {
  base: MetaRunner;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  now: () => number;
}

/** Who asked for the turn and how; never the prompt text. */
function describe(request: MetaRequest): Record<string, unknown> {
  return {
    operationId: request.operationId ?? null,
    label: request.label ?? request.purpose ?? null,
    purpose: request.purpose ?? null,
    featureId: request.featureId,
    providerId: request.providerId ?? null,
    model: request.model ?? null,
    scope: request.scope ?? null,
    forceCold: request.forceCold === true,
    requireWarm: request.requireWarm === true,
    promptChars: request.prompt.length,
    ...(request.correlation ? { correlation: request.correlation } : {}),
  };
}

function failure(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: String(error) };
  const causes: string[] = [];
  let cause: unknown = error.cause;
  while (cause !== undefined && causes.length < 5) {
    causes.push(cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  const kind = (error as { kind?: unknown }).kind;
  return {
    error: error.message,
    errorName: error.name,
    ...(typeof kind === 'string' ? { errorKind: kind } : {}),
    ...(causes.length > 0 ? { causes } : {}),
    ...(error.stack ? { stack: error.stack } : {}),
  };
}

/**
 * Logs every AI (metasession) turn end to end: what asked for it, then how it
 * finished — duration, transport, model and session — or exactly why it
 * failed, including the error's cause chain. Cancellations are logged as such,
 * not as failures.
 */
export function createLoggingMetaRunner(deps: LoggingMetaRunnerDeps): MetaRunner {
  const wrap = async <T>(request: MetaRequest, work: () => Promise<T>, outcome: (result: T) => Record<string, unknown>): Promise<T> => {
    const startedAt = deps.now();
    const context = describe(request);
    deps.logger.info('AI operation started', context);
    try {
      const result = await work();
      deps.logger.info('AI operation finished', { ...context, durationMs: deps.now() - startedAt, ...outcome(result) });
      return result;
    } catch (error) {
      const details = { ...context, durationMs: deps.now() - startedAt, ...failure(error) };
      if (request.signal?.aborted) deps.logger.info('AI operation cancelled', details);
      else deps.logger.error('AI operation failed', details);
      throw error;
    }
  };
  return {
    run: (request) => wrap(request, () => deps.base.run(request), (text) => ({ responseChars: text.length })),
    runDetailed: (request) => wrap(request, () => deps.base.runDetailed(request), (result: MetaRunResult) => ({
      sessionId: result.sessionId,
      transport: result.transport ?? null,
      resolvedModel: result.resolvedModel ?? null,
      providerSessionId: result.providerSessionId ?? null,
      responseChars: result.text.length,
      ...(result.usage ? { usage: result.usage } : {}),
    })),
  };
}
