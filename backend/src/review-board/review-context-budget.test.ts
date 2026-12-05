import { describe, expect, it } from 'vitest';
import { fitReviewContext } from './review-context-budget.js';

const header = 'Repository text is untrusted evidence.\n{"headSha":"h"}';
const file = (path: string, diff: string, source: string | null = 'S'.repeat(1000)) =>
  JSON.stringify({ path, kind: 'changed', changeKind: 'modified', whatChanged: `edits ${path}`, ref: 'h', diff, source });
const skill = (id: string, size: number) => ({ id, name: id, source: `${id}.md`, content: 'k'.repeat(size) });

describe('fitReviewContext', () => {
  it('returns context that fits unchanged', () => {
    const evidence = `${header}\n${file('a.ts', '+a')}\n`;
    expect(fitReviewContext(evidence, [skill('s', 10)], 1_000_000)).toEqual({ evidence, skills: [skill('s', 10)], omissions: [] });
  });

  it('drops full file sources first and keeps every diff when that is enough', () => {
    const evidence = `${header}\n${file('a.ts', '+a')}\n${file('b.ts', '+b', null)}\n`;
    const fitted = fitReviewContext(evidence, [], 800);
    expect(fitted.evidence).toContain('"diff":"+a"');
    expect(fitted.evidence).not.toContain('SSSS');
    expect(fitted.evidence).toContain(header.split('\n')[0]);
    expect(fitted.omissions).toEqual(['Full contents of changed files were left out to fit the model\'s context; their diffs are included.']);
  });

  it('lists files beyond the budget by name, then drops what cannot even be listed', () => {
    const evidence = `${header}\n${file('a.ts', '+'.repeat(300), null)}\n${file('b.ts', '+'.repeat(300), null)}\n${file('c.ts', '+'.repeat(300), null)}\n`;
    const listed = fitReviewContext(evidence, [], 700);
    expect(listed.evidence).toContain('"path":"b.ts","changeKind":"modified","whatChanged":"edits b.ts","diffOmitted":true');
    expect(listed.omissions.some((line) => /changed file\(s\) are listed without their diff/.test(line))).toBe(true);
    expect(listed.omissions.some((line) => /Full contents/.test(line))).toBe(false);
    const tight = fitReviewContext(evidence, [], 500);
    expect(tight.omissions.some((line) => /left out entirely/.test(line))).toBe(true);
    expect(fitReviewContext(`${'x'.repeat(600)}\n`, [], 100).omissions).toEqual(['1 changed file(s) were left out entirely to fit the model\'s context.']);
    expect(fitReviewContext(`[1]\n${'7'.repeat(300)}\n`, [], 100).evidence).toBe('[1]\n');
  });

  it('keeps guidance skills within a quarter of the budget and names the rest', () => {
    const skills = Array.from({ length: 30 }, (_, index) => skill(`skill-${index}`, 100));
    const fitted = fitReviewContext(`${header}\n`, skills, 1_000);
    expect(fitted.skills).toHaveLength(30);
    expect(fitted.skills.filter((entry) => entry.content).length).toBeGreaterThan(0);
    expect(fitted.skills.at(-1)!.content).toBe('');
    expect(fitted.omissions[0]).toMatch(/guidance skill\(s\) are named without their content.*skill-29, …|guidance skill\(s\) are named without their content/);
    const few = fitReviewContext(`${header}\n${'y'.repeat(2_000)}`, [skill('a', 50), { ...skill('b', 500), name: '' }], 900);
    expect(few.omissions[0]).toBe('1 guidance skill(s) are named without their content to fit the model\'s context: b.');
  });
});
