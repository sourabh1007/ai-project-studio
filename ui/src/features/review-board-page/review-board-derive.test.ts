import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ReviewBoard } from '../../lib/types.js';
import type { PerspectiveProgress } from './review-board-run-store.js';
import { deriveReviewBoard, useReviewBoardDerived } from './review-board-derive.js';

const entry = (status: PerspectiveProgress['status']) => ({ status } as PerspectiveProgress);

function board(overrides: Partial<Record<string, unknown>> = {}): ReviewBoard {
  return {
    perspectives: [
      { id: 'security', status: 'reviewed' },
      { id: 'tests', status: 'reviewed' },
      { id: 'docs', status: 'reviewed' },
    ],
    analyses: {
      security: { runId: 'r1', assessment: 'no-concerns' },
      tests: { runId: 'r1', assessment: 'concerns' },
      docs: { runId: 'r1', assessment: 'not-applicable' },
    },
    run: { id: 'r1', perspectiveIds: ['security', 'tests', 'docs'] },
    ...overrides,
  } as unknown as ReviewBoard;
}

it('derives empty facts without a board', () => {
  expect(deriveReviewBoard(null, {})).toEqual({
    perspectiveIds: [], totalPerspectives: 0, finishedCount: 0, activeCount: 0, reviewingCount: 0,
    failedProgress: [], progressBusy: false, perspectivesComplete: false, runAnalysesCurrent: true,
    runAnalysesSufficient: true,
  });
});

it('counts progress and completeness in one pass', () => {
  const failed = entry('error');
  const derived = deriveReviewBoard(board(), {
    security: entry('done'), tests: failed, docs: entry('analyzing'), extra: entry('pending'),
  });
  expect(derived).toMatchObject({
    perspectiveIds: ['security', 'tests', 'docs'], totalPerspectives: 3, finishedCount: 2, activeCount: 1,
    reviewingCount: 3, failedProgress: [failed], progressBusy: true,
    // docs is not applicable, but tests errored.
    perspectivesComplete: false, runAnalysesCurrent: true, runAnalysesSufficient: true,
  });
  const complete = deriveReviewBoard(board(), { security: entry('done'), tests: entry('done'), docs: entry('skipped') });
  expect(complete.perspectivesComplete).toBe(true);
  expect(complete.progressBusy).toBe(false);
});

it('flags stale, insufficient and not-started analyses', () => {
  const stale = board({
    analyses: { security: { runId: 'old', assessment: 'no-concerns' }, tests: { runId: 'r1', assessment: 'insufficient-evidence' } },
    perspectives: [{ id: 'security', status: 'not-started' }, { id: 'tests', status: 'reviewed' }],
  });
  const derived = deriveReviewBoard(stale, { security: entry('done'), tests: entry('done') });
  expect(derived.runAnalysesCurrent).toBe(false);
  expect(derived.runAnalysesSufficient).toBe(false);
  expect(derived.perspectivesComplete).toBe(false);
  const insufficient = deriveReviewBoard(board({ analyses: { security: { runId: 'r1', assessment: 'insufficient-evidence' },
    tests: { runId: 'r1' }, docs: { runId: 'r1' } } }), {});
  expect(insufficient.runAnalysesCurrent).toBe(true);
  expect(insufficient.runAnalysesSufficient).toBe(false);
  expect(deriveReviewBoard(board({ analyses: undefined, run: undefined }), {}).runAnalysesCurrent).toBe(true);
});

it('derives once per input change, not once per render', () => {
  let scans = 0;
  const perspectives = board().perspectives;
  const counted = board();
  Object.defineProperty(counted, 'perspectives', { get: () => { scans += 1; return perspectives; } });
  const progress: Record<string, PerspectiveProgress> = { security: entry('done') };
  const { result, rerender } = renderHook(({ b, p }) => useReviewBoardDerived(b, p), {
    initialProps: { b: counted, p: progress },
  });
  const first = result.current;
  rerender({ b: counted, p: progress });
  rerender({ b: counted, p: progress });
  expect(scans).toBe(1);
  expect(result.current).toBe(first);
  rerender({ b: counted, p: { ...progress, tests: entry('analyzing') } });
  expect(scans).toBe(2);
  expect(result.current.activeCount).toBe(1);
});
