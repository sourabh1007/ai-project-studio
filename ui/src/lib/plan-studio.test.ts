import { describe, expect, it } from 'vitest';
import {
  adoptedProblem,
  agentPlanFilename,
  buildAgentReadyPlan,
  consolePreview,
  mergeLivePlan,
  shouldRefreshLivePlan,
  splitMermaid,
} from './plan-studio.js';

describe('consolePreview', () => {
  it('drops TUI chrome, collapses blank runs and keeps the newest lines', () => {
    const transcript = '\r\n╭────╮\r\n│ > add retry to uploads   \n⠋⠙⠹\n\n\n● Sure — which client?\n───\n> the S3 one\n\n';
    expect(consolePreview(transcript)).toEqual(['│ > add retry to uploads', '', '● Sure — which client?', '> the S3 one']);
    expect(consolePreview('a\nb\nc', 2)).toEqual(['b', 'c']);
    expect(consolePreview('')).toEqual([]);
  });
});

describe('shouldRefreshLivePlan', () => {
  const base = { length: 500, plannedLength: null, changedAt: 0, now: 3_000, inFlight: false };
  it('re-plans after a quiet pause once the discussion moved on enough', () => {
    expect(shouldRefreshLivePlan(base)).toBe(true);
    expect(shouldRefreshLivePlan({ ...base, plannedLength: 400 })).toBe(true);
    expect(shouldRefreshLivePlan({ ...base, plannedLength: 480 })).toBe(false);
    expect(shouldRefreshLivePlan({ ...base, plannedLength: 480, minDelta: 10 })).toBe(true);
  });
  it('never re-plans while busy, while text is still changing, or with an empty console', () => {
    expect(shouldRefreshLivePlan({ ...base, inFlight: true })).toBe(false);
    expect(shouldRefreshLivePlan({ ...base, now: 1_000 })).toBe(false);
    expect(shouldRefreshLivePlan({ ...base, now: 1_000, idleMs: 500 })).toBe(true);
    expect(shouldRefreshLivePlan({ ...base, length: 0 })).toBe(false);
  });
});

describe('splitMermaid', () => {
  it('separates prose from mermaid diagrams and skips empty pieces', () => {
    expect(splitMermaid('## Goal\nShip\n\n```mermaid\nflowchart LR\n A-->B\n```\n## Steps\n1. x')).toEqual([
      { kind: 'markdown', text: '## Goal\nShip' },
      { kind: 'mermaid', code: 'flowchart LR\n A-->B' },
      { kind: 'markdown', text: '## Steps\n1. x' },
    ]);
    expect(splitMermaid('```mermaid title\n\n```')).toEqual([]);
    expect(splitMermaid('```mermaid\ngraph TD\n```')).toEqual([{ kind: 'mermaid', code: 'graph TD' }]);
    expect(splitMermaid('')).toEqual([]);
  });
});

describe('buildAgentReadyPlan', () => {
  it('emits parseable front matter, the problem, the plan and agent instructions', () => {
    const doc = buildAgentReadyPlan({
      title: ' Add "retry" ', summary: ' Retries\nuploads ', problem: ' Uploads fail ', plan: '## Goal\nRetry',
      repository: 'org/repo', baseBranch: 'main', generatedAt: '2026-12-17T00:00:00.000Z',
    });
    expect(doc).toBe([
      '---', 'kind: agent-task-plan', 'version: 1', 'title: "Add \\"retry\\""', 'summary: "Retries uploads"',
      'repository: "org/repo"', 'base_branch: "main"', 'generated: "2026-12-17T00:00:00.000Z"', '---',
      '# Add "retry"', '', '> Retries\nuploads', '', '## Problem', 'Uploads fail', '', '## Goal\nRetry', '',
      '## Agent instructions',
      '- Execute the Steps in order; keep each change scoped to the listed files.',
      '- Stop and ask when an Open question blocks a step instead of guessing.',
      '- Verify every Acceptance criterion and run the affected tests before finishing.',
    ].join('\n') + '\n');
  });
  it('omits optional fields and falls back to a default title', () => {
    const doc = buildAgentReadyPlan({ title: '  ', summary: ' ', problem: null, plan: 'P', generatedAt: 'now' });
    expect(doc.startsWith('---\nkind: agent-task-plan\nversion: 1\ntitle: "New task"\ngenerated: "now"\n---\n# New task\n\nP\n')).toBe(true);
    expect(doc).not.toContain('repository:');
  });
});

describe('agentPlanFilename', () => {
  it('slugs the title and falls back when nothing is left', () => {
    expect(agentPlanFilename('Add S3 retry!')).toBe('add-s3-retry.plan.md');
    expect(agentPlanFilename('***')).toBe('task.plan.md');
  });
});

describe('mergeLivePlan', () => {
  type Plan = { title: string | null; summary: string | null; problem: string | null; plan: string; suggestions: string[] };
  const good: Plan = { title: 'T', summary: 'S', problem: 'P', plan: 'PLAN', suggestions: ['a'] };
  const thin: Plan = { title: null, summary: null, problem: null, plan: '', suggestions: ['b'] };
  it('keeps the last good plan fields when a turn comes back thin, but takes new suggestions', () => {
    expect(mergeLivePlan(good, thin)).toEqual({ ...good, suggestions: ['b'] });
    expect(mergeLivePlan(null, thin)).toEqual(thin);
    expect(mergeLivePlan(thin, good)).toEqual(good);
  });
});

describe('adoptedProblem', () => {
  it('prefers the distilled problem, then the summary, then the title, then the fallback', () => {
    const base = { title: ' T ', summary: ' S ', problem: ' P ', plan: 'x' };
    expect(adoptedProblem(base, 'F')).toBe('P');
    expect(adoptedProblem({ ...base, problem: ' ' }, 'F')).toBe('S');
    expect(adoptedProblem({ ...base, problem: null, summary: null }, 'F')).toBe('T');
    expect(adoptedProblem({ ...base, problem: null, summary: null, title: null }, 'F')).toBe('F');
  });
});
