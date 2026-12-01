import { describe, expect, it } from 'vitest';
import type { PlannerTask } from '../planner/planner-contract.js';
import { plannerSummaryDefaults } from './config.js';
import { buildPlannerSummaryPrompt } from './planner-summary-prompt.js';

function task(partial: Partial<PlannerTask>): PlannerTask {
  return {
    id: 'id',
    title: 'Task',
    notes: '',
    priority: 'p2',
    status: 'open',
    kind: 'task',
    prUrl: '',
    date: '2026-02-10',
    repoId: null,
    launchKind: null,
    featureId: null,
    sessionId: null,
    launchLabel: null,
    backloggedAt: null,
    createdAt: '2026-02-10T00:00:00.000Z',
    updatedAt: '2026-02-10T00:00:00.000Z',
    ...partial,
  };
}

const config = plannerSummaryDefaults;

describe('buildPlannerSummaryPrompt', () => {
  it('renders scope, range, totals, guidance and done/open task lines', () => {
    const prompt = buildPlannerSummaryPrompt(
      [
        task({ title: 'Ship it', status: 'done', priority: 'p0', date: '2026-02-11' }),
        task({ title: 'Write docs', status: 'open', priority: 'p1' }),
      ],
      { scope: 'month', date: '2026-02-10', prompt: 'Focus on wins' },
      config,
    );
    expect(prompt).toContain('Summarize the month of 2026-02 using only');
    expect(prompt).toContain('<totals>2 tasks: 1 done, 1 open</totals>');
    expect(prompt).toContain('<instructions>\nFocus on wins\n</instructions>');
    // Sorted by date, so the 10th comes before the 11th.
    expect(prompt).toContain('- [ ] 2026-02-10 · p1 · Write docs\n- [x] 2026-02-11 · p0 · Ship it');
  });

  it('adds the pull-request link and clipped, single-line notes', () => {
    const prompt = buildPlannerSummaryPrompt(
      [task({ title: 'Fix', prUrl: ' https://x/pr/1 ', notes: `line one\n\n${'a'.repeat(400)}` })],
      { scope: 'day', date: '2026-02-10', prompt: 'x' },
      config,
    );
    expect(prompt).toContain('· Fix — https://x/pr/1\n  Notes: line one aaa');
    expect(prompt).toMatch(/Notes: line one a{291}…\n/);
  });

  it('uses the custom status placeholder when a template asks for it', () => {
    const prompt = buildPlannerSummaryPrompt(
      [task({ status: 'done' }), task({})],
      { scope: 'day', date: '2026-02-10', prompt: 'x' },
      { ...config, taskTemplate: '{{status}}:{{title}}' },
    );
    expect(prompt).toContain('done:Task\nopen:Task');
  });

  it('counts tasks past the list budget instead of listing them', () => {
    const prompt = buildPlannerSummaryPrompt(
      [task({ title: 'A'.repeat(50) }), task({ title: 'B' }), task({ title: 'C' })],
      { scope: 'day', date: '2026-02-10', prompt: 'x' },
      { ...config, maxTaskListChars: 40 },
    );
    expect(prompt).toContain('A'.repeat(50));
    expect(prompt).not.toContain('· B');
    expect(prompt).toContain('- … 2 more tasks not listed (counted in the totals)');
    expect(prompt).toContain('<totals>3 tasks: 0 done, 3 open</totals>');
  });

  it('falls back to the scope default guidance when the prompt is blank', () => {
    for (const scope of ['day', 'month', 'year'] as const) {
      const prompt = buildPlannerSummaryPrompt(
        [task({})],
        { scope, date: '2026-02-10', prompt: '   ' },
        config,
      );
      expect(prompt).toContain(`<instructions>\n${config.defaultGuidance[scope]}\n</instructions>`);
    }
  });

  it('uses the no-tasks placeholder when the scope is empty', () => {
    const prompt = buildPlannerSummaryPrompt(
      [],
      { scope: 'year', date: '2026-02-10', prompt: 'anything' },
      config,
    );
    expect(prompt).toContain(config.noTasksPlaceholder);
    expect(prompt).toContain('<totals>0 tasks: 0 done, 0 open</totals>');
  });
});