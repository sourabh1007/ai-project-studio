import { useMemo } from 'react';
import type { BugBashRun, Feature, NewTaskRun } from '../../lib/types.js';
import { bugBashNotification, newTaskNotification } from './notification-events.js';
import { useTransitionNotification } from './use-transition-notification.js';

/**
 * The page's effective run status: a plan/implement/generate/run pass in flight
 * locally counts as that phase even before the backend reports it, so a re-plan
 * (planned → planning → planned) is still one real transition.
 */
function effectiveStatus<S extends string>(status: S | undefined, busy: S | null): S | null {
  return busy ?? status ?? null;
}

/** Plan ready / implementation finished / failed notifications for a mounted New Task page. */
export function useNewTaskNotifications(feature: Pick<Feature, 'id' | 'name'>, attachmentId: string, run: NewTaskRun | null,
  flags: { loading: boolean; planning: boolean; implementing: boolean }): void {
  const status = flags.loading ? null
    : effectiveStatus(run?.status, flags.planning ? 'planning' : flags.implementing ? 'implementing' : null);
  const value = useMemo(() => status === null ? null : {
    id: attachmentId, status, error: run?.error ?? null, prNumber: run?.prNumber ?? null, title: run?.title ?? null,
  }, [attachmentId, status, run?.error, run?.prNumber, run?.title]);
  useTransitionNotification(value, (previous, next) => newTaskNotification(feature.id, attachmentId, feature.name, previous, next));
}

/** Scenarios ready / bug bash finished / failed notifications for a mounted Bug Bash page. */
export function useBugBashNotifications(feature: Pick<Feature, 'id' | 'name'>, attachmentId: string, run: BugBashRun | null,
  flags: { loading: boolean; generating: boolean; running: boolean }): void {
  const status = flags.loading ? null
    : effectiveStatus(run?.status, flags.generating ? 'generating' : flags.running ? 'running' : null);
  const value = useMemo(() => status === null ? null : {
    id: attachmentId, status, error: run?.error ?? null, scenarios: run?.scenarios ?? [],
  }, [attachmentId, status, run?.error, run?.scenarios]);
  useTransitionNotification(value, (previous, next) => bugBashNotification(feature.id, attachmentId, feature.name, previous, next));
}
