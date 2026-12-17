import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { ReviewBoard, ReviewFinding, ReviewFindingGroup } from '../../lib/types.js';
import { ReviewOverview, ReviewShortText } from './review-overview.js';

const model = {
  projectType: 'web', projectTypeConfidence: 1, confidence: 1, primaryLanguages: [], secondaryLanguages: [],
  changedComponents: [], changedModules: [], changedRuntimePaths: [], configurationSystems: [], testSignals: [],
  deploymentModel: '', contracts: [], blastRadiusDimensions: [], evidence: [],
};

function finding(overrides: Partial<ReviewFinding>): ReviewFinding {
  return {
    id: 'f', perspectiveId: 'security', title: 'Finding', detail: 'Problem: Something breaks.', severity: 'medium',
    status: 'warning', evidence: [], ...overrides,
  } as ReviewFinding;
}

function baseBoard(overrides: Partial<ReviewBoard> = {}): ReviewBoard {
  return {
    featureId: 'feature', repoId: 'repo', worktreePath: 'C:\\repo', baseBranch: 'main',
    recommendation: 'request-changes', summary: { open: 0, blocking: 0, warnings: 0, suggestions: 0 },
    reviewUpdatedAt: 'u', generatedAt: 'g', model, pull: { number: 1, title: 'PR', url: 'https://example.test/1', headSha: 'head' },
    changedFiles: 1, perspectives: [], ...overrides,
  } as unknown as ReviewBoard;
}

function renderOverview(board: ReviewBoard, extra: Partial<ComponentProps<typeof ReviewOverview>> = {}) {
  const callbacks = { onPost: vi.fn(), onDiff: vi.fn(), onDisposition: vi.fn(), onReviewDetails: vi.fn() };
  const props = { board, complete: true, running: false, resolutions: {}, publications: {}, ...callbacks, ...extra };
  const view = render(<ReviewOverview {...props} />);
  return { ...callbacks, ...view, props };
}

const dialog = () => screen.getByRole('dialog');

describe('ReviewShortText', () => {
  it('shows short diagrams inline and folds long diagrams into the full explanation', () => {
    const { container, rerender } = render(<ReviewShortText diagrams text={'Intro words.\n\n```text\nA -> B\n```'} />);
    expect(container.querySelector('pre')).toHaveTextContent('A -> B');
    expect(screen.queryByText('Full explanation')).not.toBeInTheDocument();
    rerender(<ReviewShortText diagrams text={`Intro words.\n\n\`\`\`\n${'step\n'.repeat(8)}\`\`\``} />);
    expect(container.querySelector('.rb-short-text > pre')).toBeNull();
    expect(screen.getByText('Full explanation')).toBeInTheDocument();
  });

  it('marks a word-limited preview as truncated', () => {
    const { container } = render(<ReviewShortText text={'word '.repeat(40)} previewText={'go '.repeat(40)} />);
    expect(container.querySelector('.rb-two-line')!.textContent).toMatch(/go…$/);
  });
});

describe('ReviewOverview for legacy boards', () => {
  const highFinding = finding({
    id: 'f1', title: 'Handler leaks', detail: '', severity: 'high', requirementIds: ['req-1'],
    evidence: [{ source: 'src/x.ts:12 — handler', reason: 'Leaks', confidence: 1, direct: true }],
  });
  const unlocatedFinding = finding({
    id: 'f2', title: 'General concern', detail: 'Fix/verify: Add a regression test.',
    evidence: [{ source: 'general prose', reason: '', confidence: 1, direct: true }],
  });
  const businessFinding = finding({
    id: 'f3', perspectiveId: 'business', title: 'Rule unclear', severity: 'low',
    evidence: [{ source: 'src/y.ts', reason: 'no line', confidence: 1, direct: true }],
  });
  const legacy = () => baseBoard({
    pull: { number: 1, title: 'PR', url: 'u', headSha: '' } as ReviewBoard['pull'],
    perspectives: [
      { id: 'security', name: 'Security', why: '', source: 'core', status: 'blocked', risk: 'high', findings: [highFinding, unlocatedFinding] },
      { id: 'business', name: 'Business', why: '', source: 'detected', status: 'warning', risk: 'low', findings: [businessFinding] },
    ] as unknown as ReviewBoard['perspectives'],
    businessMatrix: [
      { requirement: { id: 'req-1', text: 'Req one', source: 'doc', fingerprint: 'a', priority: 1 }, assessment: 'supported', explanation: '', evidence: [], findingIds: [] },
      { requirement: { id: 'req-2', text: 'Req two', source: 'doc', fingerprint: 'b', priority: 1 }, assessment: 'violated', explanation: '', evidence: [], findingIds: ['f3'] },
    ] as unknown as ReviewBoard['businessMatrix'],
  });

  it('shows locations, publication states, discussions and local resolutions', () => {
    const { onDiff, onDisposition } = renderOverview(legacy(), {
      complete: false,
      resolutions: { f1: 'resolved' }, resolutionReasons: { f1: 'Checked tests' },
      publications: { f2: 'pending', f3: 'uncertain' },
      discussion: { matches: { f2: [
        { id: 't1', status: 'active', url: 'https://example.test/t1' },
        { id: 't2', status: 'resolved', url: 'https://example.test/t2' },
      ] }, warnings: ['Thread search was rate limited'] },
    });
    expect(screen.getByRole('note')).toHaveTextContent('Discussion access incomplete: Thread search was rate limited');
    expect(screen.getByText('Fix verified')).toBeInTheDocument();
    expect(screen.getByText('handler')).toBeInTheDocument();
    expect(screen.getByText('Line 12')).toBeInTheDocument();
    expect(screen.getByText('Line not given')).toBeInTheDocument();
    expect(screen.getAllByTitle("Open this file's diff").map((node) => node.textContent)).toContain('src/y.tsLine not given');
    expect(screen.getByText('Publication pending — check status')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Publication uncertain — check the PR before retrying');
    expect(screen.getAllByRole('button', { name: 'Check publication' })).toHaveLength(2);
    expect(screen.getByText('View discussion (resolved)').parentElement).toHaveTextContent(', View discussion (resolved)');
    expect(screen.getByText(/^Fix:/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('src/x.ts'));
    expect(onDiff).toHaveBeenCalledWith(highFinding);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(onDisposition).toHaveBeenCalledWith(['f1'], null);
  });

  it('filters by file, perspective, requirement and status', () => {
    renderOverview(legacy(), { resolutions: { f1: 'resolved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filter review comments' }));
    const visibleTitles = () => screen.queryAllByRole('heading', { level: 4 }).map((node) => node.getAttribute('aria-label')).filter(Boolean);
    fireEvent.change(screen.getByLabelText('Filter file'), { target: { value: '__unlocated' } });
    expect(visibleTitles()).toEqual(['General concern']);
    fireEvent.change(screen.getByLabelText('Filter file'), { target: { value: 'src/y.ts' } });
    expect(visibleTitles()).toEqual(['Rule unclear']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    fireEvent.change(screen.getByLabelText('Filter disposition'), { target: { value: 'open' } });
    expect(visibleTitles()).toEqual(['General concern', 'Rule unclear']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    fireEvent.click(screen.getByText('More filters and review insights'));
    fireEvent.change(screen.getByLabelText('Filter perspective'), { target: { value: 'business' } });
    expect(visibleTitles()).toEqual(['Rule unclear']);
    fireEvent.change(screen.getByLabelText('Filter perspective'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter requirement'), { target: { value: 'req-1' } });
    expect(visibleTitles()).toEqual(['Handler leaks']);
    fireEvent.change(screen.getByLabelText('Filter requirement'), { target: { value: 'req-2' } });
    expect(visibleTitles()).toEqual(['Rule unclear']);
    fireEvent.change(screen.getByLabelText('Filter skill'), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: 'src/x.ts, Security: 1' }));
    expect(screen.getByLabelText('Filter requirement')).toHaveValue('');
    expect(screen.getByLabelText('Filter file')).toHaveValue('src/x.ts');
    expect(visibleTitles()).toEqual(['Handler leaks']);
  });

  it('explains a legacy finding and records local decisions with reasons', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 0; });
    const { onDisposition, onDiff } = renderOverview(legacy(), { resolutionReasons: { f1: 'Checked tests' } });
    fireEvent.click(screen.getByRole('button', { name: 'Why this comment? Handler leaks' }));
    expect(within(dialog()).getByText('Security')).toBeInTheDocument();
    expect(within(dialog()).getByText('Unavailable on legacy review')).toBeInTheDocument();
    expect(within(dialog()).getByText('Unavailable requirement req-1')).toBeInTheDocument();
    expect(within(dialog()).getByText('No skill citations recorded for this comment.')).toBeInTheDocument();
    expect(within(dialog()).getByText('Recorded reason: Checked tests')).toBeInTheDocument();
    expect(within(dialog()).getByText('No exact thread match reported.')).toBeInTheDocument();

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Review decision' }));
    expect(within(dialog()).getByLabelText('Disposition reason')).toHaveFocus();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Dismiss with reason' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason for dismissal.');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Verify fix' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Describe how the fix was verified.');
    fireEvent.change(within(dialog()).getByLabelText('Disposition reason'), { target: { value: ' Not applicable ' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Dismiss with reason' }));
    expect(onDisposition).toHaveBeenLastCalledWith(['f1'], 'ignored', 'Not applicable');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Reopen comment' }));
    expect(onDisposition).toHaveBeenLastCalledWith(['f1'], null, '');

    fireEvent.click(within(dialog()).getByRole('button', { name: 'src/x.ts:12 — handler' }));
    expect(onDiff).toHaveBeenCalledWith(highFinding);
    raf.mockRestore();
  });

  it('describes empty reviews according to their state', () => {
    const empty = baseBoard();
    const view = renderOverview(empty, { running: true });
    expect(screen.getByRole('status')).toHaveTextContent('Review in progress.');
    view.rerender(<ReviewOverview {...view.props} running={false} complete />);
    expect(screen.getByRole('status')).toHaveTextContent('No issues found in the completed review.');
    view.rerender(<ReviewOverview {...view.props} running={false} complete={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('Review incomplete. No comments yet');
  });
});

describe('ReviewOverview for run-backed boards', () => {
  const o1 = finding({ id: 'o1', title: 'Charge twice', severity: 'high', skillIds: ['repo-skill'], requirementIds: ['req-1'],
    evidence: [{ source: 'src/pay.ts', reason: 'dup', confidence: 1, direct: true, location: { path: 'src/pay.ts', line: 5, side: 'RIGHT', derived: true } }] });
  const o2 = finding({ id: 'o2', perspectiveId: 'business', title: 'Charge twice (business)', requirementIds: ['req-9'] });
  const lone = finding({ id: 'lone', title: 'Lonely finding', severity: 'low', skillIds: ['shared:ctx'] });
  const dismissedFinding = finding({ id: 'd1', title: 'Old note', severity: 'suggestion' });
  const groups = (): ReviewFindingGroup[] => [
    { id: 'g1', finding: o1, observations: [o1, o2], perspectiveIds: ['security', 'ghost'], skillIds: ['repo-skill', 'missing-skill'],
      disposition: 'fix-verified', dispositionReason: 'Verified in CI' },
    { id: 'g2', finding: lone, observations: [], perspectiveIds: ['security'], skillIds: ['shared:ctx'], disposition: 'open' },
    { id: 'g3', finding: dismissedFinding, observations: [dismissedFinding], perspectiveIds: ['security'], skillIds: [], disposition: 'dismissed' },
  ];
  const skill = (id: string, extra: Record<string, unknown> = {}) => ({
    id, name: `Skill ${id}`, source: id.startsWith('studio:') || id.startsWith('shared:') ? id : 'AGENTS.md',
    fingerprint: `fp-${id}`, content: 'Follow the rules.', perspectiveIds: [], ...extra,
  });
  const runBoard = (overrides: Partial<ReviewBoard> = {}) => baseBoard({
    perspectives: [{ id: 'security', name: 'Security', findings: [o1, lone, dismissedFinding] },
      { id: 'business', name: 'Business', findings: [o2] }] as unknown as ReviewBoard['perspectives'],
    uniqueFindings: groups(),
    analyses: { security: { resolvedModel: 'gpt-x' } } as unknown as ReviewBoard['analyses'],
    run: {
      id: 'run-1', revision: 3, status: 'completed', providerId: 'cli', model: 'auto', perspectiveIds: ['security', 'business'],
      context: {
        evidence: '', warnings: [], businessRequirements: '',
        requirements: [{ id: 'req-1', text: 'Charge once', source: 'BUSINESS.md', fingerprint: 'r1' }],
        skills: [skill('repo-skill'), skill('shared:ctx'), skill('studio:idle', { content: '' }),
          skill('lazy', { contentStatus: 'not-loaded', content: '' }), skill('broken', { contentStatus: 'failed', content: '' })],
      },
    } as unknown as ReviewBoard['run'],
    ...overrides,
  });

  it('records managed dispositions against the run and reports opaque failures', async () => {
    const onManage = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce('opaque');
    renderOverview(runBoard(), { onManage });
    expect(screen.getByText('Fix verified')).toBeInTheDocument();
    expect(screen.getByText('Dismissed')).toBeInTheDocument();
    expect(screen.getByTitle('Open the diff at this line').querySelector('.is-matched')).toHaveAttribute('title', 'Matched from the code this comment cites');

    fireEvent.click(screen.getAllByRole('button', { name: 'Reopen' })[0]);
    expect(within(dialog()).getByText('Recorded disposition')).toBeInTheDocument();
    expect(within(dialog()).getByText('Recorded reason: Verified in CI')).toBeInTheDocument();
    expect(within(dialog()).getByText('Security, ghost')).toBeInTheDocument();
    expect(within(dialog()).getByText('Security actual model: gpt-x')).toBeInTheDocument();
    expect(within(dialog()).getByText('ghost actual model: not reported')).toBeInTheDocument();
    expect(within(dialog()).getByText('Charge once')).toBeInTheDocument();
    expect(within(dialog()).getByText('BUSINESS.md · revision r1')).toBeInTheDocument();
    expect(within(dialog()).getByText('Unavailable requirement req-9')).toBeInTheDocument();
    expect(within(dialog()).getByText('Snapshot unavailable')).toBeInTheDocument();
    expect(within(dialog()).getByText('Recorded model:').parentElement).toHaveTextContent('cli / auto');

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Reopen comment' }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason for reopening.');
    const reason = within(dialog()).getByLabelText('Disposition reason');
    fireEvent.change(reason, { target: { value: 'Verified again' } });
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Verify fix' })); });
    expect(onManage).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedRunId: 'run-1', expectedAssessmentRevision: 3, groupIds: ['g1'], disposition: 'fix-verified', reason: 'Verified again',
    }));
    fireEvent.change(reason, { target: { value: 'Not relevant' } });
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Dismiss with reason' })); });
    expect(onManage).toHaveBeenLastCalledWith(expect.objectContaining({ disposition: 'dismissed' }));
    fireEvent.change(reason, { target: { value: 'Regressed' } });
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Reopen comment' })); });
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Could not save this finding decision.');

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Skill repo-skill' }));
    expect(within(dialog()).getByRole('heading', { name: 'Skills cited by review comments (2)' })).toBeInTheDocument();
  });

  it('keeps the dialog open with a neutral title when the selected group disappears', () => {
    const { rerender, props } = renderOverview(runBoard(), { onManage: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Why this comment? Lonely finding' }));
    expect(within(dialog()).getByText('No code evidence recorded for this finding.')).toBeInTheDocument();
    rerender(<ReviewOverview {...props} board={runBoard({ uniqueFindings: groups().filter((group) => group.id !== 'g2') })} />);
    expect(screen.getByRole('heading', { name: 'Comment details' })).toBeInTheDocument();
  });

  it('shows live discussion state inside a finding and refreshes it on demand', () => {
    const onRefreshDiscussion = vi.fn();
    const { rerender, props } = renderOverview(runBoard(), {
      onRefreshDiscussion,
      discussion: { matches: { g2: [{ id: 't', status: 'active', url: 'https://example.test/t' }] }, warnings: [] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Why this comment? Lonely finding' }));
    expect(within(dialog()).getByText('Live PR discussion').closest('details')).toHaveAttribute('open');
    expect(within(dialog()).getByText('Already discussed — active')).toBeInTheDocument();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Refresh live discussion' }));
    expect(onRefreshDiscussion).toHaveBeenCalledOnce();
    rerender(<ReviewOverview {...props} discussion={{ matches: {}, warnings: ['Search incomplete'] }} />);
    expect(within(dialog()).getByText('Thread matching is incomplete.')).toBeInTheDocument();
    expect(within(dialog()).getByText('Search incomplete')).toBeInTheDocument();
  });

  it('filters by cited skills from tags, finding chips and insights', () => {
    const value = runBoard();
    value.uniqueFindings![1] = { ...value.uniqueFindings![1], skillIds: [], finding: { ...lone, skillIds: [] } };
    renderOverview(value, { onManage: vi.fn() });
    const tags = screen.getByRole('group', { name: 'Skills guiding this review' });
    expect(within(tags).getByRole('button', { name: /Skill repo-skill/ })).toHaveAttribute('title', expect.stringContaining('cited by 1 comment —'));
    const chips = [...document.querySelectorAll<HTMLElement>('[aria-label="Skills behind this comment"]')];
    fireEvent.click(within(chips[0]).getByRole('button', { name: 'Skill repo-skill' }));
    expect(within(chips[0]).getByRole('button', { name: 'Skill repo-skill' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(chips[0]).getByRole('button', { name: 'Skill repo-skill' }));
    expect(screen.getByRole('button', { name: 'Why this comment? Lonely finding' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Filter review comments' }));
    fireEvent.click(screen.getByText('More filters and review insights'));
    fireEvent.change(screen.getByLabelText('Filter skill'), { target: { value: 'studio:idle' } });
    const idleTag = within(tags).getByRole('button', { name: /Skill studio:idle/ });
    expect(idleTag).toBeDisabled();
    expect(idleTag).toHaveAttribute('title', expect.stringContaining('captured as context; no comment cites it'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    fireEvent.click(screen.getByRole('checkbox', { name: /All observations/ }));
    expect(screen.getByText(/Showing 4 of 4 observations/)).toBeInTheDocument();
  });

  it('counts plural skill citations and lists every captured skill state', () => {
    const value = runBoard();
    value.uniqueFindings![0].skillIds.push('shared:ctx');
    renderOverview(value, { onManage: vi.fn() });
    const tags = screen.getByRole('group', { name: 'Skills guiding this review' });
    expect(within(tags).getByRole('button', { name: /Skill shared:ctx/ })).toHaveAttribute('title', expect.stringContaining('cited by 2 comments'));
    fireEvent.click(within(tags).getByRole('button', { name: 'Skills and related comments' }));
    expect(within(dialog()).getAllByText('Captured for 2 checks.').length).toBeGreaterThan(0);
    within(dialog()).getAllByText(/Other captured references/).forEach((node) => fireEvent.click(node));
    expect(within(dialog()).getByText(/Instructions were not loaded because of discovery limits/)).toBeInTheDocument();
    expect(within(dialog()).getByText(/Instructions could not be loaded/)).toBeInTheDocument();
    fireEvent.click(within(dialog()).getAllByRole('button', { name: /high: Charge twice/ })[0]);
    expect(within(dialog()).getByRole('heading', { name: 'Charge twice' })).toBeInTheDocument();
  });

  it('opens finding management for run-backed boards', () => {
    renderOverview(runBoard(), { onManage: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Filter review comments' }));
    fireEvent.click(screen.getByText('More filters and review insights'));
    fireEvent.click(screen.getByRole('button', { name: /Group, split or see decision history/ }));
    expect(screen.getByRole('heading', { name: 'Manage review comments and history' })).toBeInTheDocument();
  });

  it('uses local decisions, written locations and requirement insights for unmanaged grouped boards', () => {
    const grouped = finding({ id: 'u1f', title: 'Grouped concern', detail: 'Where: src/where.ts line 4',
      evidence: [{ source: 'src/where.ts', reason: 'cited', confidence: 1, direct: true }] });
    const value = baseBoard({
      perspectives: [{ id: 'security', name: 'Security', findings: [grouped] }] as unknown as ReviewBoard['perspectives'],
      uniqueFindings: [{ id: 'u1', finding: grouped, observations: [], perspectiveIds: ['security'], skillIds: [] }],
      businessMatrix: [{ requirement: { id: 'req', text: 'Rule', source: 's', fingerprint: 'f', priority: 1 },
        assessment: 'violated', explanation: '', evidence: [], findingIds: ['u1f'] }] as unknown as ReviewBoard['businessMatrix'],
      run: { id: 'r', revision: 1, perspectiveIds: [], providerId: 'cli', model: 'auto',
        context: { skills: [skill('repo-skill')], warnings: [], evidence: undefined } } as unknown as ReviewBoard['run'],
    });
    renderOverview(value, { resolutions: { u1f: 'ignored' } });
    expect(screen.getByText('Dismissed')).toBeInTheDocument();
    expect(screen.getByText('Line 4')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Filter review comments' }));
    fireEvent.click(screen.getByText('More filters and review insights'));
    fireEvent.change(screen.getByLabelText('Review insight'), { target: { value: 'business' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rule · s, Linked groups: 1' }));
    expect(screen.getByLabelText('Filter requirement')).toHaveValue('req');
    expect(screen.getByLabelText('Filter perspective')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Skills and related comments' }));
    expect(within(dialog()).getByText('Captured for 0 checks.')).toBeInTheDocument();
  });

  it('explains when a review captured no structured code evidence', () => {
    renderOverview(baseBoard());
    fireEvent.click(screen.getByRole('button', { name: 'Solution and changed code' }));
    fireEvent.click(within(dialog()).getByText('Captured code and revision'));
    expect(within(dialog()).getByText('No structured code evidence was recorded for this saved review.')).toBeInTheDocument();
  });
});

describe('ReviewOverview explanations', () => {
  it('flags a solution that only repeats the problem and links business findings', () => {
    const onEvidence = vi.fn();
    const target = finding({ id: 'x1', title: 'Linked finding' });
    const value = baseBoard({
      problem: 'Retries charge twice.', solution: 'Retries charge twice.\n\nMore detail.',
      perspectives: [{ id: 'security', name: 'Security', findings: [target] }] as unknown as ReviewBoard['perspectives'],
      businessMatrix: [{ requirement: { id: 'r', text: 'Rule', source: 's', fingerprint: 'f', priority: 1 }, assessment: 'violated',
        explanation: '', evidence: [{ source: 'src/a.ts', reason: 'why', confidence: 1, direct: true }], findingIds: ['missing', 'x1'] }] as unknown as ReviewBoard['businessMatrix'],
    });
    const view = renderOverview(value, { onEvidence });
    fireEvent.click(screen.getByRole('button', { name: 'Problem and solution' }));
    expect(within(dialog()).getByText('This review did not capture a distinct explanation of the implemented fix.')).toBeInTheDocument();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Inspect finding missing' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'src/a.ts' }));
    expect(onEvidence).toHaveBeenCalledWith(expect.objectContaining({ source: 'src/a.ts' }));

    view.rerender(<ReviewOverview {...view.props} onEvidence={undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Problem and solution' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'src/a.ts' }));
    expect(view.onReviewDetails).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Problem and solution' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Inspect finding x1' }));
    expect(within(dialog()).getByRole('heading', { name: 'Linked finding' })).toBeInTheDocument();
  });

  it('explains missing problems and skipped walkthroughs while analysis runs', () => {
    renderOverview(baseBoard({
      analyses: { 'problem-solution': { skipped: true, rationale: [{ label: 'Problem example', detail: 'ignored' }] } } as unknown as ReviewBoard['analyses'],
    }), { running: true });
    fireEvent.click(screen.getByRole('button', { name: 'Problem and solution' }));
    expect(within(dialog()).getByText('The problem has not been explained yet.')).toBeInTheDocument();
    expect(within(dialog()).getAllByText('The scenario example is still being analysed.')).toHaveLength(2);
    expect(within(dialog()).queryByText('ignored')).not.toBeInTheDocument();
  });

  it('does not repeat an example that matches the explanation itself', () => {
    renderOverview(baseBoard({
      problem: 'Retries charge twice.', solution: 'Reuse the key.',
      analyses: { 'problem-solution': { rationale: [{ label: 'Problem example', detail: 'Retries charge twice.' }] } } as unknown as ReviewBoard['analyses'],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Problem and solution' }));
    expect(within(dialog()).getAllByText('No scenario example was recorded for this saved review.')).toHaveLength(2);
    expect(within(dialog()).getByLabelText('Before and after review diagram')).toHaveTextContent('AFTER: the described change');
  });

  it('lists structured captured files and their gaps in the solution view', () => {
    const evidence = [
      'null',
      'plain metadata line',
      JSON.stringify({ path: 'a.ts', diff: '+added\n-removed\n context', whatChanged: 'No changes produced' }),
      JSON.stringify({ path: 'b.ts' }),
      JSON.stringify({ path: 'c.ts', source: 'const x = 1;', whatChanged: 'Adds a constant' }),
    ].join('\n');
    const value = baseBoard({
      pull: { number: 1, title: 'PR', url: 'u', headSha: '' } as ReviewBoard['pull'],
      run: { id: 'r', revision: 1, context: { evidence, skills: [], warnings: [] } } as unknown as ReviewBoard['run'],
    });
    const { onReviewDetails } = renderOverview(value);
    fireEvent.click(screen.getByRole('button', { name: 'Solution and changed code' }));
    fireEvent.click(within(dialog()).getByText('Captured code and revision'));
    expect(within(dialog()).getByText('unknown')).toBeInTheDocument();
    expect(within(dialog()).getByText('-removed')).toHaveClass('rb-code-removed');
    expect(within(dialog()).getByText('+added')).toHaveClass('rb-code-added');
    expect(within(dialog()).queryByText('No changes produced')).not.toBeInTheDocument();
    expect(within(dialog()).getByText(/Code content was not captured for this file/)).toBeInTheDocument();
    expect(within(dialog()).getByText('const x = 1;')).toBeInTheDocument();
    expect(within(dialog()).getByText('Adds a constant')).toBeInTheDocument();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Inspect code, diffs and perspectives' }));
    expect(onReviewDetails).toHaveBeenCalledOnce();
  });
});
