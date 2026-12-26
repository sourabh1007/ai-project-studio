import { AppError } from '../kernel/error-types.js';
import { ProcessAdmissionError } from '../kernel/process-admission.js';
import { MetaSessionsUnavailableError } from '../meta/meta-recovery.js';
import { MetaAbortError } from '../meta/meta-runner.js';
import type { ReviewFailureClass } from './review-board-contract.js';

/** A classified perspective failure; `transient` failures are retried automatically. */
export interface ReviewFailure {
  failureClass: Exclude<ReviewFailureClass, 'connection'>;
  transient: boolean;
}

/** Warm capacity was missing before anything was dispatched. */
const CAPACITY = /warm pool is unavailable|warm pool cannot honor|warm worker mcp policy changed|no free (warm )?session|wait queue is full|process slot|not enough free memory/i;
/** A dispatched turn lost its worker or hit an upstream outage; retrying is safe. */
const TRANSIENT_AFTER_DISPATCH = /session (exited|closed|ended)|process exited|econnreset|socket hang up|\b50[0234]\b|bad gateway|service unavailable|gateway timeout|upstream/i;
const AI_OUTPUT = /invalid|json|rejected|unusable|missing (a )?(title|detail|evidence|summary)|retry this perspective|unknown (finding|requirement|skill)|storage bound/i;
const TIMEOUT = /timed out/i;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Classifies why a perspective failed. `dispatched` says whether a metasession
 * actually started the turn: a timeout before dispatch is a capacity problem,
 * after dispatch it is a genuine timeout. Failures the review runner already
 * classified (carried in `details.failureClass`) keep that class.
 */
export function classifyReviewFailure(error: unknown, dispatched: boolean): ReviewFailure {
  const details = error instanceof AppError ? error.details as Partial<ReviewFailure> & { dispatched?: boolean } | undefined : undefined;
  if (details?.failureClass) {
    return { failureClass: details.failureClass, transient: details.transient ?? false };
  }
  if (error instanceof MetaSessionsUnavailableError) {
    // Recovery that is still running clears on its own; needing the user does not.
    return error.health.state === 'recovering'
      ? { failureClass: 'capacity', transient: true }
      : { failureClass: 'provider', transient: false };
  }
  if (error instanceof ProcessAdmissionError) return { failureClass: 'capacity', transient: true };
  if (error instanceof MetaAbortError && error.kind === 'timed_out') {
    return error.termination === 'not-started' && !dispatched
      ? { failureClass: 'capacity', transient: true }
      : { failureClass: 'timeout', transient: false };
  }
  const text = message(error);
  if (!dispatched && CAPACITY.test(text)) return { failureClass: 'capacity', transient: true };
  if (TRANSIENT_AFTER_DISPATCH.test(text)) return { failureClass: 'provider', transient: true };
  if (TIMEOUT.test(text)) return { failureClass: 'timeout', transient: false };
  if (AI_OUTPUT.test(text)) return { failureClass: 'ai', transient: false };
  return { failureClass: 'provider', transient: false };
}
