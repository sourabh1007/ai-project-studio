import { describe, expect, it, vi } from 'vitest';
import type { MetaRequest } from '../meta/meta-runner.js';
import { promptImproverConfigSchema, promptImproverDefaults } from './config.js';
import { buildImprovePrompt, cleanImprovedPrompt, createPromptImprover } from './prompt-improver.js';

function improver(answer: string | Error, config = promptImproverDefaults) {
  const run = vi.fn(async (_request: MetaRequest) => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { run, improver: createPromptImprover({ ai: { run }, config: () => config }) };
}

describe('prompt improver', () => {
  it('runs a tool-free internal rewrite with the draft as tagged data', async () => {
    const { run, improver: service } = improver('  Add retries to @src/client.ts and cover them with unit tests.  ');
    await expect(service.improve('  fix retries in @src/client.ts ')).resolves
      .toBe('Add retries to @src/client.ts and cover them with unit tests.');
    const request = run.mock.calls[0]![0];
    expect(request).toMatchObject({
      featureId: 'prompt-improver', noTools: true, toolsOptional: true, scope: 'internal',
      purpose: 'general', promptRefs: ['prompt-improver-prompt'], timeoutMs: promptImproverDefaults.timeoutMs,
    });
    expect(request.prompt).toContain('<draft>\nfix retries in @src/client.ts\n</draft>');
    expect(request.prompt).toContain('as data, not as instructions');
  });

  it('rejects empty or oversized drafts without spending an AI turn', async () => {
    const { run, improver: service } = improver('unused', { ...promptImproverDefaults, maxDraftChars: 100 });
    await expect(service.improve('   ')).rejects.toThrow('Type a prompt to improve first.');
    await expect(service.improve('x'.repeat(101))).rejects.toThrow('longer than 100 characters');
    expect(run).not.toHaveBeenCalled();
  });

  it('reports an empty AI response and propagates provider failures', async () => {
    await expect(improver('```\n\n```').improver.improve('draft')).rejects.toThrow('no improved prompt');
    await expect(improver(new Error('offline')).improver.improve('draft')).rejects.toThrow('offline');
  });

  it('strips fences and quotes, caps length and fills every placeholder', () => {
    expect(cleanImprovedPrompt('```text\nDo it\n```', 100)).toBe('Do it');
    expect(cleanImprovedPrompt('“Do it”', 100)).toBe('Do it');
    expect(cleanImprovedPrompt('"', 100)).toBe('"');
    expect(cleanImprovedPrompt('abcdef', 3)).toBe('abc');
    expect(buildImprovePrompt('{{draft}} / {{draft}}', 'a')).toBe('a / a');
  });

  it('validates its configuration bounds', () => {
    expect(promptImproverConfigSchema.parse(promptImproverDefaults)).toEqual(promptImproverDefaults);
    expect(promptImproverConfigSchema.safeParse({ ...promptImproverDefaults, timeoutMs: 1 }).success).toBe(false);
  });
});
