import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewBoard } from '../../lib/types.js';
import { ReviewInsights, reviewAttentionByPath } from './review-insights.js';

const located = {
  id: 'located', perspectiveId: 'security', skillIds: ['policy'], requirementIds: ['rule-2'],
  evidence: [
    { source: 'ignored', location: { path: 'src/a.ts', line: 1 } },
    { source: 'src/b.ts:4 — cited text' },
    { source: 'prose without a path' },
  ],
};
const unlocated = { id: 'unlocated', perspectiveId: 'business', evidence: [{ source: 'general concern' }] };

function legacyBoard(overrides: Partial<ReviewBoard> = {}): ReviewBoard {
  return {
    featureId: 'feature',
    perspectives: [
      { id: 'security', name: 'Security', status: 'reviewed', findings: [located] },
      { id: 'business', name: 'Business', status: 'skipped', findings: [unlocated] },
    ],
    ...overrides,
  } as unknown as ReviewBoard;
}

describe('ReviewInsights for legacy and run-backed boards', () => {
  it('derives per-path attention from perspective findings when a board has no unique groups', () => {
    expect(reviewAttentionByPath(legacyBoard())).toEqual({ 'src/a.ts': 1, 'src/b.ts': 1 });
  });

  it('shows legacy snapshots read-only with unlocated concerns kept separate', () => {
    render(<ReviewInsights board={legacyBoard()} />);
    expect(screen.getByText(/Run: Legacy snapshot · revision unavailable · 2 unique groups/)).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Unlocated' })).toBeInTheDocument();
    expect(screen.getAllByRole('cell', { name: '0 · skipped' })).toHaveLength(2);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'skills' } });
    expect(screen.getByText(/No recorded data in this scope/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'business' } });
    expect(screen.getByText(/No recorded data in this scope/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'timeline' } });
    expect(screen.getByRole('region', { name: 'Execution timeline' })).toBeInTheDocument();
  });

  it('filters by unlocated files, skills and requirement links on a run-backed board', () => {
    const board = legacyBoard({
      run: {
        id: 'run-7', revision: 2, model: 'gpt', status: 'completed',
        startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:05.000Z',
        context: { skills: [{ id: 'policy', name: 'Policy', source: 'AGENTS.md', fingerprint: 'fp' }] },
      } as unknown as ReviewBoard['run'],
      businessMatrix: [{
        requirement: { id: 'rule-2', text: 'Keep data', source: 'request' },
        assessment: 'supported', findingIds: [],
      }] as unknown as ReviewBoard['businessMatrix'],
    });
    const onFilter = vi.fn();
    render(<ReviewInsights board={board} onFilter={onFilter} />);
    expect(screen.getByText(/Run: run-7 · revision 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unlocated, Business: 1' }));
    expect(onFilter).toHaveBeenLastCalledWith({ file: '__unlocated', perspective: 'business' });
    fireEvent.click(screen.getByRole('button', { name: 'src/a.ts, Security: 1' }));
    expect(onFilter).toHaveBeenLastCalledWith({ file: 'src/a.ts', perspective: 'security' });

    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'skills' } });
    fireEvent.click(screen.getByRole('button', { name: 'Policy · AGENTS.md · fp, Security: 1' }));
    expect(onFilter).toHaveBeenLastCalledWith({ skill: 'policy', perspective: 'security' });

    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'business' } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep data · request, Linked groups: 1' }));
    expect(onFilter).toHaveBeenLastCalledWith({ requirement: 'rule-2' });

    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'timeline' } });
    expect(screen.getByText('5.00 s')).toBeInTheDocument();
  });

  it('shows an unfinished run as in progress and keeps read-only skill and requirement cells', () => {
    const board = legacyBoard({
      run: {
        id: 'run-8', revision: 1, model: 'gpt', status: 'running', startedAt: '2026-01-01T00:00:00.000Z',
        context: { skills: [{ id: 'policy', name: 'Policy', source: 'AGENTS.md', fingerprint: 'fp' }] },
      } as unknown as ReviewBoard['run'],
      businessMatrix: [{
        requirement: { id: 'other', text: 'Other rule', source: 'request' },
        assessment: 'not-assessed', findingIds: ['unlocated'],
      }] as unknown as ReviewBoard['businessMatrix'],
    });
    render(<ReviewInsights board={board} />);
    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'skills' } });
    expect(screen.getByRole('rowheader', { name: 'Policy · AGENTS.md · fp' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'business' } });
    expect(screen.getByRole('cell', { name: 'not-assessed' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'timeline' } });
    expect(screen.getByText('In progress')).toBeInTheDocument();
  });
});
