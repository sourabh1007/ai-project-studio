import { describe, expect, it } from 'vitest';
import { fillPromptTemplate } from './prompt-template.js';

describe('fillPromptTemplate', () => {
  it('fills every occurrence and leaves unknown placeholders intact', () => {
    expect(fillPromptTemplate('{{a}}-{{a}} {{missing}}', { a: 'x' })).toBe('x-x {{missing}}');
  });

  it('never re-renders placeholders that appear inside substituted values', () => {
    expect(fillPromptTemplate('P: {{problem}}\nC: {{context}}', { problem: 'see {{context}}', context: 'SECRET' }))
      .toBe('P: see {{context}}\nC: SECRET');
  });

  it('inserts $ replacement patterns literally', () => {
    expect(fillPromptTemplate('[{{v}}]', { v: "$& $' $` $$ $1" })).toBe("[$& $' $` $$ $1]");
  });

  it('ignores inherited object keys', () => {
    expect(fillPromptTemplate('{{toString}}', {})).toBe('{{toString}}');
  });
});
