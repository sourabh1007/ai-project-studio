import { useMemo } from 'react';
import type { ReviewBoard } from '../../lib/types.js';
import type { PerspectiveProgress } from './review-board-run-store.js';

/** Per-render facts about a board's perspectives, derived in one pass. */
export interface ReviewBoardDerived {
  perspectiveIds: string[];
  totalPerspectives: number;
  /** Perspectives done, skipped or errored. */
  finishedCount: number;
  /** Perspectives analysing or retrying right now. */
  activeCount: number;
  /** Progress entries the reviewer has picked up (anything not still pending). */
  reviewingCount: number;
  /** Progress entries that failed, for failure grouping. */
  failedProgress: PerspectiveProgress[];
  /** Some progress entry is analysing, pending or retrying. */
  progressBusy: boolean;
  /**
   * Every perspective finished (or is not applicable), has started and has
   * sufficient evidence.
   */
  perspectivesComplete: boolean;
  /** No run, or every run perspective has an analysis from this run. */
  runAnalysesCurrent: boolean;
  /** As `runAnalysesCurrent`, and none of them lacks evidence. */
  runAnalysesSufficient: boolean;
}

const FINISHED = new Set(['done', 'skipped', 'error']);
const ACTIVE = new Set(['analyzing', 'retrying']);
const BUSY = new Set(['analyzing', 'pending', 'retrying']);

/**
 * Walks the board's perspectives, run analyses and live progress once instead
 * of re-filtering them for every counter on every render.
 */
export function deriveReviewBoard(
  board: ReviewBoard | null | undefined,
  progress: Record<string, PerspectiveProgress>,
): ReviewBoardDerived {
  const perspectiveIds: string[] = [];
  let finishedCount = 0;
  let activeCount = 0;
  let perspectivesComplete = true;
  const analyses = board?.analyses;
  for (const perspective of board?.perspectives ?? []) {
    perspectiveIds.push(perspective.id);
    const status = progress[perspective.id]?.status ?? '';
    if (FINISHED.has(status)) finishedCount += 1;
    if (ACTIVE.has(status)) activeCount += 1;
    const assessment = analyses?.[perspective.id]?.assessment;
    if ((status !== 'done' && assessment !== 'not-applicable') || perspective.status === 'not-started' ||
      assessment === 'insufficient-evidence') perspectivesComplete = false;
  }
  let reviewingCount = 0;
  let progressBusy = false;
  const failedProgress: PerspectiveProgress[] = [];
  for (const entry of Object.values(progress)) {
    if (entry.status !== 'pending') reviewingCount += 1;
    if (entry.status === 'error') failedProgress.push(entry);
    if (BUSY.has(entry.status)) progressBusy = true;
  }
  let runAnalysesCurrent = true;
  let runAnalysesSufficient = true;
  const run = board?.run;
  for (const id of run?.perspectiveIds ?? []) {
    const analysis = analyses?.[id];
    if (analysis?.runId !== run!.id) runAnalysesCurrent = false;
    if (analysis?.runId !== run!.id || analysis.assessment === 'insufficient-evidence') runAnalysesSufficient = false;
  }
  return {
    perspectiveIds,
    totalPerspectives: perspectiveIds.length,
    finishedCount,
    activeCount,
    reviewingCount,
    failedProgress,
    progressBusy,
    perspectivesComplete: perspectiveIds.length > 0 && perspectivesComplete,
    runAnalysesCurrent,
    runAnalysesSufficient,
  };
}

/** Memoized {@link deriveReviewBoard}: recomputes only when the board or progress changes. */
export function useReviewBoardDerived(
  board: ReviewBoard | null | undefined,
  progress: Record<string, PerspectiveProgress>,
): ReviewBoardDerived {
  return useMemo(() => deriveReviewBoard(board, progress), [board, progress]);
}
