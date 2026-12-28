import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type {
  ChangeGraphStep,
  ReviewBoard,
  ReviewFinding,
  ReviewFindingGroup,
  ReviewPublication,
} from '../../lib/types.js';
import { ReviewBusinessDetails, ReviewContextLoader } from './review-business-details.js';
import { ReviewContextSummary } from './review-context-summary.js';
import { ReviewFindingManagement } from './review-finding-management.js';
import { ReviewPublicationHistory } from './review-publication-history.js';

function finding(id: string, title: string): ReviewFinding {
  return { id, perspectiveId: 'security', title, detail: '', severity: 'medium', status: 'warning', evidence: [] } as unknown as ReviewFinding;
}

function group(id: string, title: string, observations: number, disposition?: ReviewFindingGroup['disposition']): ReviewFindingGroup {
  const main = finding(`${id}-o1`, title);
  return {
    id, finding: main, perspectiveIds: ['security'], skillIds: [], disposition,
    observations: Array.from({ length: observations }, (_, i) => ({ ...main, id: `${id}-o${i + 1}` })),
  };
}

function managedBoard(): ReviewBoard {
  return {
    featureId: 'feature',
    perspectives: [],
    uniqueFindings: [group('g1', 'Charge twice', 2, 'dismissed'), group('g2', 'Missing log', 1)],
    possibleDuplicates: [{ groupIds: ['g1', 'g2', 'ghost'], reason: 'Same root cause' }],
    run: {
      id: 'run-1', revision: 4,
      findingEvents: [
        { id: 'e1', action: 'disposition', disposition: 'dismissed', observationIds: ['g1-o1'], reason: 'Not needed', at: 't1' },
        { id: 'e2', action: 'severity', severity: 'high', observationIds: [], reason: 'Escalate', at: 't2' },
        { id: 'e3', action: 'undo', observationIds: [], reason: 'Oops', at: 't3', targetEventId: 'e1' },
      ],
    },
  } as unknown as ReviewBoard;
}

describe('ReviewFindingManagement', () => {
  it('keeps legacy boards read-only and explains missing groups and history', () => {
    render(<ReviewFindingManagement board={{ featureId: 'f', perspectives: [] } as unknown as ReviewBoard}
      running={false} onInspect={vi.fn()} />);
    expect(screen.getByText(/Legacy findings are read-only here/)).toBeInTheDocument();
    expect(screen.getByText('No unique finding groups available.')).toBeInTheDocument();
    expect(screen.getByText('No recorded finding decisions.')).toBeInTheDocument();
    expect(screen.getByLabelText('Review decision')).toBeDisabled();
  });

  it('selects duplicate candidates, merges, splits, re-rates and undoes decisions with reasons', async () => {
    const onManage = vi.fn().mockResolvedValue(undefined);
    const onInspect = vi.fn();
    const board = managedBoard();
    render(<ReviewFindingManagement board={board} running={false} onManage={onManage} onInspect={onInspect} />);
    expect(screen.getByText('Charge twice · Missing log · ghost')).toBeInTheDocument();
    expect(screen.getByText(/· medium · dismissed/)).toBeInTheDocument();
    expect(screen.getByText(/· medium · open/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect originals: Missing log' }));
    expect(onInspect).toHaveBeenCalledWith(board.uniqueFindings![1]);

    const reason = () => screen.getByLabelText('Finding management reason');
    const decision = screen.getByLabelText('Review decision');
    const save = () => screen.getByRole('button', { name: 'Save decision' });
    const g2 = screen.getByRole('checkbox', { name: /Missing log/ });

    fireEvent.click(screen.getByRole('button', { name: 'Select candidate groups 1' }));
    fireEvent.click(g2);
    expect(g2).not.toBeChecked();
    fireEvent.click(g2);
    expect(g2).toBeChecked();
    fireEvent.change(decision, { target: { value: 'merge' } });
    expect(screen.getByText(/Grouping changes presentation only/)).toBeInTheDocument();
    fireEvent.change(reason(), { target: { value: '  Same cause  ' } });
    await act(async () => { fireEvent.click(save()); });
    expect(onManage).toHaveBeenLastCalledWith({
      expectedRunId: 'run-1', expectedAssessmentRevision: 4, action: 'merge', groupIds: ['g1', 'g2'], reason: 'Same cause',
    });
    expect(reason()).toHaveValue('');
    expect(g2).not.toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: /Charge twice/ }));
    fireEvent.change(decision, { target: { value: 'split' } });
    fireEvent.change(reason(), { target: { value: 'Different causes' } });
    await act(async () => { fireEvent.click(save()); });
    expect(onManage).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'split', groupIds: ['g1'] }));

    fireEvent.click(g2);
    fireEvent.change(decision, { target: { value: 'split' } });
    expect(save()).toBeDisabled();
    fireEvent.change(decision, { target: { value: 'severity' } });
    expect(screen.getByText(/Explain why the recorded impact supports this severity/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Severity override'), { target: { value: 'critical' } });
    fireEvent.change(reason(), { target: { value: 'Data loss' } });
    await act(async () => { fireEvent.click(save()); });
    expect(onManage).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'severity', severity: 'critical', groupIds: ['g2'] }));

    const history = screen.getByText(/Decision history \(3\)/).closest('details')!;
    expect(within(history).getAllByText('Observations: none')).toHaveLength(2);
    expect(within(history).getByText('Observations: g1-o1')).toBeInTheDocument();
    expect(within(history).getByText('Target decision: e1')).toBeInTheDocument();
    expect(within(history).getByRole('button', { name: 'Undo decision e1' })).toBeDisabled();
    expect(within(history).queryByRole('button', { name: 'Undo decision e3' })).not.toBeInTheDocument();
    fireEvent.change(reason(), { target: { value: 'Revert escalation' } });
    await act(async () => { fireEvent.click(within(history).getByRole('button', { name: 'Undo decision e2' })); });
    expect(onManage).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'undo', groupIds: [], targetEventId: 'e2' }));
  });

  it('explains each disposition and keeps the draft when saving fails', async () => {
    const onManage = vi.fn().mockRejectedValueOnce(new Error('Revision conflict')).mockRejectedValueOnce('opaque');
    const board = { ...managedBoard(), findingHistory: [] } as ReviewBoard;
    render(<ReviewFindingManagement board={board} running={false} onManage={onManage} onInspect={vi.fn()} />);
    const decision = screen.getByLabelText('Review decision');
    expect(screen.getByText(/Dismissal does not mean the code was fixed/)).toBeInTheDocument();
    fireEvent.change(decision, { target: { value: 'fix-verified' } });
    expect(screen.getByText(/Posting a comment is not verification/)).toBeInTheDocument();
    fireEvent.change(decision, { target: { value: 'open' } });
    expect(screen.getByText(/need attention again/)).toBeInTheDocument();
    expect(screen.getByText('No recorded finding decisions.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /Missing log/ }));
    fireEvent.change(screen.getByLabelText('Finding management reason'), { target: { value: 'Regressed' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save decision' })); });
    expect(onManage).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'disposition', disposition: 'open' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Revision conflict');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save decision' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save this review decision.');
    expect(screen.getByLabelText('Finding management reason')).toHaveValue('Regressed');
  });
});

describe('ReviewPublicationHistory', () => {
  const records: ReviewPublication[] = [
    { key: 'k1', status: 'uncertain', startedAt: 't1', error: 'Timed out',
      input: { body: 'Line comment', path: 'src/a.ts', line: 3, expectedRunId: 'run-1' } },
    { key: 'k2', status: 'pending', startedAt: 't2', input: { body: 'PR comment' } },
    { key: 'k3', status: 'posted', startedAt: 't3', input: { body: 'Done' } },
  ] as ReviewPublication[];

  function renderHistory(reconcileReviewBoardPublication: ReturnType<typeof vi.fn>) {
    const onUpdate = vi.fn();
    render(<ApiProvider value={{ reconcileReviewBoardPublication } as unknown as ApiClient}>
      <ReviewPublicationHistory featureId="feature" pullUrl="https://example.test/pr/1" records={records}
        onUpdate={onUpdate} onClose={vi.fn()} />
    </ApiProvider>);
    return onUpdate;
  }

  it('reconciles one publication at a time and reports failures without resending', async () => {
    let finish!: (value: ReviewPublication) => void;
    const reconcile = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('Provider offline'))
      .mockRejectedValueOnce('opaque');
    const onUpdate = renderHistory(reconcile);
    expect(screen.getByText('t1 · src/a.ts:3')).toBeInTheDocument();
    expect(screen.getByText('t2 · PR-level comment')).toBeInTheDocument();
    expect(screen.getByText('Review run: run-1')).toBeInTheDocument();
    expect(screen.getAllByText('Review run: Legacy operation')).toHaveLength(2);
    expect(screen.getByText('Timed out')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reconcile publication 3' })).not.toBeInTheDocument();

    const first = screen.getByRole('button', { name: 'Reconcile publication 1' });
    const second = screen.getByRole('button', { name: 'Reconcile publication 2' });
    act(() => { first.click(); second.click(); });
    expect(reconcile).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Checking publication…' })).toBeDisabled();
    await act(async () => { finish({ ...records[0], status: 'posted' }); });
    expect(onUpdate).toHaveBeenCalledWith({ ...records[0], status: 'posted' });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reconcile publication 2' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Provider offline');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reconcile publication 2' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Publication could not be reconciled. No comment was resent.');
  });
});

describe('ReviewContextSummary', () => {
  const model = {
    projectType: 'web', primaryLanguages: [], secondaryLanguages: [], changedComponents: [],
    changedModules: [], changedRuntimePaths: [], deploymentModel: '',
  };
  const board = (changedFiles: number) => ({
    model, changedFiles, baseBranch: null, pull: { headSha: null },
  }) as unknown as ReviewBoard;

  it('names changed projects and falls back for unidentified details', () => {
    const graph = {
      nodes: [{ kind: 'changed', projectId: 'p1' }, { kind: 'changed', projectId: 'p2' }, { kind: 'context', projectId: 'p3' }],
      projects: [{ id: 'p1', name: 'Api', path: 'src/api' }, { id: 'p2', name: 'Web', path: '' }, { id: 'p3', name: 'Docs', path: 'docs' }],
    } as unknown as ChangeGraphStep;
    const onOpenFiles = vi.fn();
    render(<ReviewContextSummary board={board(1)} graph={graph} loading={false} error={null} onOpenFiles={onOpenFiles} />);
    expect(screen.getByText('Api, Web')).toBeInTheDocument();
    expect(screen.getByText('src/api')).toBeInTheDocument();
    expect(screen.queryByText('Docs')).not.toBeInTheDocument();
    expect(screen.getAllByText('Not identified')).toHaveLength(5);
    expect(screen.getAllByText('Unknown')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'View 1 changed files' }));
    expect(screen.getByRole('button', { name: 'View 1 changed files' })).toHaveTextContent('1 file changed');
    expect(onOpenFiles).toHaveBeenCalledOnce();
  });

  it('explains project evidence while loading, after errors, and when none was found', () => {
    const view = render(<ReviewContextSummary board={board(2)} graph={null} loading error={null} onOpenFiles={vi.fn()} />);
    expect(screen.getByText('Loading project evidence…')).toBeInTheDocument();
    expect(screen.getByText('2 files changed')).toBeInTheDocument();
    view.rerender(<ReviewContextSummary board={board(2)} graph={null} loading={false} error="Graph offline" onOpenFiles={vi.fn()} />);
    expect(screen.getByText('Project evidence unavailable. Retry loading changed files.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Graph offline');
    view.rerender(<ReviewContextSummary board={board(2)} graph={null} loading={false} error={null} onOpenFiles={vi.fn()} />);
    expect(screen.getByText('No project manifests identified in the change graph.')).toBeInTheDocument();
  });
});

describe('ReviewBusinessDetails and context loading', () => {
  const base = {
    featureId: 'feature', reviewUpdatedAt: 'u1', pull: { headSha: 'head' },
  } as unknown as ReviewBoard;

  it('lists captured requirements that were not assessed, with context gaps', () => {
    const board = { ...base, run: { context: {
      requirements: [{ id: 'r1', text: 'Keep one charge', source: 'request', fingerprint: 'fp' }],
      warnings: ['MCP unavailable'],
    } } } as unknown as ReviewBoard;
    render(<ReviewBusinessDetails board={board} onFinding={vi.fn()} onEvidence={vi.fn()} />);
    expect(screen.getByText('Keep one charge')).toBeInTheDocument();
    expect(screen.getByText('request · revision fp · not assessed')).toBeInTheDocument();
    expect(screen.getByText('MCP unavailable')).toBeInTheDocument();
  });

  it('shows assessed rows with inferred criteria, evidence and linked findings', () => {
    const onFinding = vi.fn();
    const onEvidence = vi.fn();
    const evidence = { source: 'src/a.ts', reason: 'charges once', confidence: 1, direct: true };
    const board = { ...base, businessMatrix: [
      { requirement: { id: 'r1', text: 'Inferred rule', source: 'repo', fingerprint: 'f1', priority: 100 },
        assessment: 'not-assessed', explanation: 'Checked', evidence: [evidence], findingIds: ['x1'] },
      { requirement: { id: 'r2', text: 'Documented rule', source: 'doc', fingerprint: 'f2', priority: 1 },
        assessment: 'supported', explanation: 'Fine', evidence: [], findingIds: [] },
    ] } as unknown as ReviewBoard;
    render(<ReviewBusinessDetails board={board} onFinding={onFinding} onEvidence={onEvidence} />);
    expect(screen.getByText(/Best-effort inferred criterion/)).toBeInTheDocument();
    expect(screen.getByText('not assessed')).toBeInTheDocument();
    expect(screen.getByText('No code evidence cited.')).toBeInTheDocument();
    expect(screen.getByText('No linked findings; this is not proof of compliance.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'src/a.ts' }));
    expect(onEvidence).toHaveBeenCalledWith(evidence);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect finding x1' }));
    expect(onFinding).toHaveBeenCalledWith('x1');
  });

  it('renders nothing without a loader or discovery, and shows captured discovery read-only', () => {
    const { container, rerender } = render(<ReviewContextLoader board={base} running={false} />);
    expect(container).toBeEmptyDOMElement();
    const board = { ...base, contextDiscovery: {
      status: 'loaded', generatedAt: 'g1', summary: '', requirements: [], questions: [],
    } } as unknown as ReviewBoard;
    rerender(<ReviewContextLoader board={board} running={false} />);
    expect(screen.getByText('Available context · g1. Existing assessments still refer to their captured review.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<ReviewContextLoader board={{ ...base, contextDiscovery: {
      status: 'loaded', generatedAt: 'g1', summary: '', questions: ['Add acceptance criteria.'],
      requirements: [
        { text: 'One charge per purchase.', kind: 'documented', source: 'BUSINESS.md@base', quote: 'Charge once.' },
        { text: 'Reuse the operation key.', kind: 'inferred', source: 'captured-change:context', quote: 'operationKey' },
      ],
    } } as unknown as ReviewBoard} running={false} />);
    expect(screen.getByRole('heading', { name: 'Documented requirements' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Inferred criteria · best effort' })).toBeInTheDocument();
    expect(screen.getByText('BUSINESS.md@base')).toBeInTheDocument();
    expect(screen.getByText('operationKey')).toBeInTheDocument();
    expect(screen.getByText('Evidence limitations (1)')).toBeInTheDocument();
    expect(screen.getByText('Add acceptance criteria.')).toBeInTheDocument();
  });

  it('loads context, rejects stale results and reports opaque failures', async () => {
    const fresh = { ...base, contextDiscovery: {
      status: 'empty', generatedAt: 'g2', summary: 'Nothing documented', requirements: [], questions: [],
      resources: [{ id: 'wiki-1', source: 'Team wiki: Billing' }],
    } } as unknown as ReviewBoard;
    const loadContext = vi.fn()
      .mockResolvedValueOnce({ ...fresh, reviewUpdatedAt: 'changed' })
      .mockRejectedValueOnce('opaque')
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce(fresh);
    render(<ReviewContextLoader board={base} running={false} loadContext={loadContext} />);
    const load = () => screen.getByRole('button', { name: /context with metasession/ });
    await act(async () => { fireEvent.click(load()); });
    expect(screen.getByRole('alert')).toHaveTextContent('Review changed while loading context. Reopen this view and retry.');
    await act(async () => { fireEvent.click(load()); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load business context.');
    await act(async () => { fireEvent.click(load()); });
    expect(load()).toHaveTextContent('Load context with metasession');
    await act(async () => { fireEvent.click(load()); });
    expect(screen.getByText('Nothing documented')).toBeInTheDocument();
    expect(screen.getByText(/No source-backed criteria could be established/)).toBeInTheDocument();
    expect(screen.getByText('Bluebird context sources (1)')).toBeInTheDocument();
    expect(screen.getByText('Team wiki: Billing')).toBeInTheDocument();
    expect(load()).toHaveTextContent('Reload context with metasession');
  });

  it('cancels an in-flight context load and ignores its late result', async () => {
    let finish!: (value: ReviewBoard) => void;
    let fail!: (reason: unknown) => void;
    const loadContext = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const board = { ...base, run: { context: { discovery: { status: 'failed' } } } } as unknown as ReviewBoard;
    render(<ReviewContextLoader board={board} running={false} loadContext={loadContext} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Additional context was unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Load context with metasession' }));
    expect(screen.getByRole('status')).toHaveTextContent('Gathering source-backed context');
    expect(screen.getByRole('button', { name: 'Loading with metasession…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel context loading' }));
    expect(loadContext.mock.calls[0][0].aborted).toBe(true);
    await act(async () => { finish({ ...base, contextDiscovery: { status: 'loaded', generatedAt: 'late', summary: 'Late', requirements: [], questions: [] } } as unknown as ReviewBoard); });
    expect(screen.queryByText('Late')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load context with metasession' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel context loading' }));
    await act(async () => { fail(new Error('late failure')); });
    expect(screen.queryByText('late failure')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load context with metasession' })).toBeEnabled();
  });
});
