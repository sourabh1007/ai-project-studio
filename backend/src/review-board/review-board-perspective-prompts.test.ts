import { describe, expect, it } from 'vitest';
import {
  buildReviewPrompt,
  CONCISE_REVIEW_OUTPUT,
  PROBLEM_SOLUTION_EXPLANATION_OUTPUT,
  COMMON_PROMPT_PLACEHOLDERS,
  DEFAULT_COMMON_REVIEW_GUIDANCE,
  DEFAULT_PERSPECTIVE_PROMPTS,
  PERSPECTIVE_CONFIG_KEYS,
  PERSPECTIVE_LABELS,
  RESPONSE_ENVELOPE,
  REVIEW_PERSPECTIVE_IDS,
} from './review-board-perspective-prompts.js';

describe('review-board perspective prompt system', () => {
  it('enforces concise, diagram-first output for every lens after saved verbose guidance without weakening the schema', () => {
    for (const id of REVIEW_PERSPECTIVE_IDS) {
      const prompt = buildReviewPrompt({
        perspectiveId: id,
        common: 'Write a long explanation.', focus: DEFAULT_PERSPECTIVE_PROMPTS[id].focus,
        issueFormat: DEFAULT_PERSPECTIVE_PROMPTS[id].issueFormat, vars: {},
      });
      expect(prompt.endsWith(id === 'problem-solution' ? PROBLEM_SOLUTION_EXPLANATION_OUTPUT : CONCISE_REVIEW_OUTPUT)).toBe(true);
      expect(prompt).toContain('1-2 short sentences');
      expect(prompt).toContain('35 words');
      expect(prompt).toContain('unsupported diagram fields');
      expect(prompt).toContain(RESPONSE_ENVELOPE);
    }
  });
  it('requires distinct before/after examples and captured code even with saved older guidance', () => {
    const prompt = buildReviewPrompt({ perspectiveId: 'problem-solution', common: 'COMMON',
      focus: 'Older focus.', issueFormat: 'Only repeat the same summary.', vars: {} });
    expect(prompt).toContain('"Problem example" and "Solution example"');
    expect(prompt).toContain('same simple scenario/input');
    expect(prompt).toContain('verbatim contiguous excerpt of at most 12 lines');
    expect(prompt).toContain('never nested Markdown fences');
    expect(prompt).toContain('Do not invent code, join unrelated hunks');
    expect(prompt).toContain(RESPONSE_ENVELOPE);
    expect(prompt.endsWith(PROBLEM_SOLUTION_EXPLANATION_OUTPUT)).toBe(true);
  });
  it('asks for plain-English before/after diagrams grounded in the captured code rather than invented flows', () => {
    const { focus, issueFormat } = DEFAULT_PERSPECTIVE_PROMPTS['problem-solution'];
    expect(focus).toContain('a high-level diagram');
    expect(focus).toContain('a low-level diagram');
    expect(focus).toContain('raw ASCII');
    expect(focus).toContain('not Markdown fences');
    expect(focus).toContain('Every node and arrow must follow from captured evidence');
    expect(focus).toContain('omit its rationale');
    for (const label of ['Problem high-level diagram', 'Problem low-level diagram', 'Solution high-level diagram', 'Solution low-level diagram']) {
      expect(issueFormat).toContain(`"${label}"`);
      expect(PROBLEM_SOLUTION_EXPLANATION_OUTPUT).toContain(`"${label}"`);
    }
  });
  it('fixes exact location guidance in the non-editable response contract', () => {
    expect(RESPONSE_ENVELOPE).toContain('"location": { "path": "<repo-relative path>",');
    expect(RESPONSE_ENVELOPE).toContain('"line": <number>, "side": "RIGHT" | "LEFT"');
    expect(RESPONSE_ENVELOPE).toContain('omit "location" rather than guess');
    expect(RESPONSE_ENVELOPE).toContain('starts the new (RIGHT) side at line c');
    expect(RESPONSE_ENVELOPE).toContain('Deletions belong on LEFT');
    expect(RESPONSE_ENVELOPE).toContain('Write "source" as "path — Symbol"');
  });
  it('defines a bespoke, non-empty focus and issue format for every lens', () => {
    for (const id of REVIEW_PERSPECTIVE_IDS) {
      const parts = DEFAULT_PERSPECTIVE_PROMPTS[id];
      expect(parts.focus.trim().length).toBeGreaterThan(0);
      expect(parts.issueFormat.trim().length).toBeGreaterThan(0);
      expect(PERSPECTIVE_LABELS[id].length).toBeGreaterThan(0);
      const keys = PERSPECTIVE_CONFIG_KEYS[id];
      expect(keys.focus.endsWith('Focus')).toBe(true);
      expect(keys.issueFormat.endsWith('IssueFormat')).toBe(true);
    }
  });

  it('exposes unique config keys across all lenses', () => {
    const keys = REVIEW_PERSPECTIVE_IDS.flatMap((id) => [
      PERSPECTIVE_CONFIG_KEYS[id].focus,
      PERSPECTIVE_CONFIG_KEYS[id].issueFormat,
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('names the primary languages and config formats in the common guidance', () => {
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).toContain('C#');
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).toContain('C++');
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).toContain('Java');
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).toContain('XML');
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).toContain('YAML');
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).toContain('{{lensName}}');
  });

  it('lists the common placeholders the focus sections can use', () => {
    expect(COMMON_PROMPT_PLACEHOLDERS).toContain('lensName');
    expect(COMMON_PROMPT_PLACEHOLDERS).toContain('changedFiles');
  });

  it('assembles the three sections then the fixed response envelope', () => {
    const prompt = buildReviewPrompt({
      common: 'COMMON for {{lensName}}',
      focus: 'FOCUS on {{prTitle}}',
      issueFormat: 'FORMAT',
      vars: { lensName: 'Security', prTitle: 'Add caching' },
    });
    expect(prompt).toContain('COMMON for Security');
    expect(prompt).toContain('FOCUS on Add caching');
    expect(prompt).toContain('FORMAT');
    expect(prompt).toContain('## Response format');
    expect(prompt).toContain('"skipped": boolean');
    // Order: common, focus, issue format, envelope.
    expect(prompt.indexOf('COMMON')).toBeLessThan(prompt.indexOf('FOCUS'));
    expect(prompt.indexOf('FOCUS')).toBeLessThan(prompt.indexOf('FORMAT'));
    expect(prompt.indexOf('FORMAT')).toBeLessThan(
      prompt.indexOf('## Response format'),
    );
  });

  it('leaves unreferenced placeholders untouched', () => {
    const prompt = buildReviewPrompt({
      common: 'C',
      focus: 'F {{distilledProblem}}',
      issueFormat: 'I',
      vars: {},
    });
    expect(prompt).toContain('{{distilledProblem}}');
  });

  it('keeps the response envelope out of the editable sections', () => {
    expect(RESPONSE_ENVELOPE).toContain('"findings"');
    expect(DEFAULT_COMMON_REVIEW_GUIDANCE).not.toContain('## Response format');
  });

  it("fills the problem-solution focus's extra placeholders", () => {
    const prompt = buildReviewPrompt({
      common: DEFAULT_COMMON_REVIEW_GUIDANCE,
      focus: DEFAULT_PERSPECTIVE_PROMPTS['problem-solution'].focus,
      issueFormat: DEFAULT_PERSPECTIVE_PROMPTS['problem-solution'].issueFormat,
      vars: {
        distilledProblem: 'Reads are slow.',
        solutionDigest: 'Adds a read-through cache.',
      },
    });
    expect(prompt).toContain('Reads are slow.');
    expect(prompt).toContain('Adds a read-through cache.');
  });
});
