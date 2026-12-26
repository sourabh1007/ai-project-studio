import type { ReviewCapacityState, ReviewFailureClass } from './types.js';

/** What a reviewer should read, and do, for each kind of perspective failure. */
const FAILURE_COPY: Record<ReviewFailureClass, { title: string; action: string }> = {
  connection: {
    title: 'Connection to the review was lost',
    action: 'The review keeps running on the backend; the board reconnects automatically. Reload the board if this persists.',
  },
  capacity: {
    title: 'No metasession was available',
    action: 'Free a metasession or raise the pool size in Settings › Metasessions, then retry the review.',
  },
  timeout: {
    title: 'The reviewer ran out of time',
    action: 'Retry the review. For a very large change, review fewer perspectives or split the change.',
  },
  provider: {
    title: 'The AI CLI reported an error',
    action: 'Check the CLI sign-in, the selected model and Metasession health, then retry the review.',
  },
  ai: {
    title: 'The reviewer returned an unusable result',
    action: 'Retry the review; the reviewer is asked to correct its output automatically.',
  },
};

/** Browser transport failures that say nothing about the review itself. */
const CONNECTION = /failed to fetch|networkerror|network error|load failed|stream ended|lost connection|connection (was )?(lost|reset|closed)/i;
const CAPACITY = /warm pool|metasession|process slot|free memory|capacity/i;
const TIMEOUT = /timed out|timeout/i;
const AI_OUTPUT = /invalid|json|rejected|unusable|retry this perspective/i;

/** The class of a perspective failure: the backend's when known, else inferred from its message. */
export function reviewFailureClass(message: string | null | undefined, known?: ReviewFailureClass | null): ReviewFailureClass {
  if (known) return known;
  const text = message ?? '';
  if (CONNECTION.test(text)) return 'connection';
  if (CAPACITY.test(text)) return 'capacity';
  if (TIMEOUT.test(text)) return 'timeout';
  if (AI_OUTPUT.test(text)) return 'ai';
  return 'provider';
}

export interface ReviewFailureSummary {
  failureClass: ReviewFailureClass;
  title: string;
  action: string;
  count: number;
  /** Distinct technical messages; raw browser transport errors are never included. */
  details: string[];
}

/** Group failed perspectives by class, most frequent first, with a message and action per class. */
export function summarizeReviewFailures(
  failures: readonly { error: string | null; failureClass?: ReviewFailureClass | null }[],
): ReviewFailureSummary[] {
  const groups = new Map<ReviewFailureClass, ReviewFailureSummary>();
  for (const failure of failures) {
    const failureClass = reviewFailureClass(failure.error, failure.failureClass);
    const group = groups.get(failureClass) ?? { failureClass, ...FAILURE_COPY[failureClass], count: 0, details: [] };
    group.count += 1;
    const detail = failure.error?.trim();
    if (detail && !CONNECTION.test(detail) && !group.details.includes(detail)) group.details.push(detail);
    groups.set(failureClass, group);
  }
  return [...groups.values()].sort((left, right) => right.count - left.count);
}

/** One perspective's failure as a title, action and optional technical detail. */
export function describeReviewFailure(error: string | null, failureClass?: ReviewFailureClass | null): ReviewFailureSummary {
  return summarizeReviewFailures([{ error, failureClass }])[0];
}

/** A plain-language line for what a run is waiting on, or null when nothing needs saying. */
export function describeReviewCapacity(capacity: ReviewCapacityState | null): string | null {
  if (!capacity || capacity.state === 'ready') return null;
  const reason = capacity.reason ? ` (${capacity.reason})` : '';
  if (capacity.state === 'cold-fallback') {
    return `No warm metasession is ready${reason}. Perspectives without one run on one-off CLI processes instead.`;
  }
  if (capacity.state === 'unavailable') return `No metasession became ready${reason}.`;
  return capacity.starting > 0
    ? `Waiting for metasessions — ${capacity.starting} of ${capacity.target} starting…${reason}`
    : `Waiting for a metasession${reason}…`;
}
