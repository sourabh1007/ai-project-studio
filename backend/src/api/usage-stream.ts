import type { EventBus } from '../kernel/event-bus.js';
import type { SessionEventMap } from '../session/session-launcher.js';
import type { UsageRecordedMap } from '../usage/usage-recorder.js';
import type { RepositoryContextEventMap } from '../repository-context/repository-context-coordinator.js';
import type { PrReviewEventMap } from '../pr-review/pr-review-contract.js';
import type { ContextStatusEventMap } from '../context-store/context-status.js';
import type { AutomationEventMap } from '../automation/automation-service.js';
import type { SubagentEventMap } from '../automation/subagent-service.js';
import type { ReviewBoardEventMap } from '../review-board/review-board-contract.js';
import type { MetaUsageEventMap } from '../meta/meta-usage-capture.js';
import type { IdeControlEventMap } from '../ide-control/ide-control-contract.js';

/** Combined event map streamed to clients over SSE. */
export type StreamEventMap = SessionEventMap &
  UsageRecordedMap &
  RepositoryContextEventMap &
  PrReviewEventMap &
  ContextStatusEventMap &
  AutomationEventMap &
  SubagentEventMap &
  ReviewBoardEventMap & MetaUsageEventMap & IdeControlEventMap;

export type StreamEventName = keyof StreamEventMap;

/** Transport-agnostic sink for server-sent events. */
export interface SseSink {
  send(event: string, data: unknown): void;
}

export interface StreamOptions {
  /** Terminal clients already receive output through their dedicated WebSocket. */
  includeSessionOutput?: boolean;
}

const STREAM_EVENTS: StreamEventName[] = [
  'session.started',
  'session.output',
  'session.ended',
  'session.updated',
  'session.file',
  'session.notice',
  'usage.recorded',
  'meta.usage.updated',
  'repository.context.updated',
  'pr.review.updated',
  'context.status',
  'automation.updated',
  'automation.removed',
  'subagent.updated',
  'review.board.activity',
  'ide.command',
];

/**
 * Forwards selected workspace stream events onto an {@link SseSink}. Returns an
 * unsubscribe function that detaches all handlers. Kept transport-agnostic so
 * it is fully unit-testable without an HTTP response.
 */
export function subscribeStream(
  bus: EventBus<StreamEventMap>,
  sink: SseSink,
  options: StreamOptions = {},
): () => void {
  const events = options.includeSessionOutput === false
    ? STREAM_EVENTS.filter((event) => event !== 'session.output')
    : STREAM_EVENTS;
  const offs = events.map((event) =>
    bus.on(event, (payload) => {
      if (
        event.startsWith('session.') &&
        'scope' in (payload as object) &&
        (payload as { scope?: string }).scope === 'internal'
      ) {
        return;
      }
      sink.send(event as string, payload);
    }),
  );
  return () => {
    for (const off of offs) {
      off();
    }
  };
}
