import { describe, expect, it, vi } from 'vitest';
import { createLoggingMetaRunner } from './logging-meta-runner.js';
import type { MetaRequest, MetaRunner } from './meta-runner.js';

function harness(base: Partial<MetaRunner>) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let t = 1000;
  const runner = createLoggingMetaRunner({ base: base as MetaRunner, logger, now: () => (t += 250) });
  return { runner, logger };
}

const request: MetaRequest = { featureId: 'f1', prompt: 'secret prompt', label: 'Review board · security', purpose: 'review-board' };

describe('logging meta runner', () => {
  it('logs who asked and how a turn finished, never the prompt', async () => {
    const { runner, logger } = harness({
      run: async () => 'done',
      runDetailed: vi.fn()
        .mockResolvedValueOnce({ text: 'ok', sessionId: 's1', transport: 'warm-acp', resolvedModel: 'gpt-5.5', providerSessionId: 'p1', usage: { inputTokens: 1, outputTokens: 2, nanoAiu: null, credits: null } })
        .mockResolvedValueOnce({ text: '', sessionId: 's2' }),
    });
    expect(await runner.run(request)).toBe('done');
    expect(logger.info).toHaveBeenNthCalledWith(1, 'AI operation started', expect.objectContaining({
      label: 'Review board · security', purpose: 'review-board', featureId: 'f1', promptChars: 13, forceCold: false, requireWarm: false, operationId: null,
    }));
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('secret prompt');
    expect(logger.info).toHaveBeenNthCalledWith(2, 'AI operation finished', expect.objectContaining({ durationMs: 250, responseChars: 4 }));
    await runner.runDetailed({ ...request, label: undefined, operationId: 'op1', model: 'auto', providerId: 'agency', scope: 'internal',
      forceCold: true, requireWarm: true, correlation: { runId: 'r1' } });
    expect(logger.info).toHaveBeenNthCalledWith(3, 'AI operation started', expect.objectContaining({
      label: 'review-board', operationId: 'op1', model: 'auto', providerId: 'agency', scope: 'internal', forceCold: true, requireWarm: true, correlation: { runId: 'r1' } }));
    expect(logger.info).toHaveBeenNthCalledWith(4, 'AI operation finished', expect.objectContaining({
      sessionId: 's1', transport: 'warm-acp', resolvedModel: 'gpt-5.5', providerSessionId: 'p1', usage: expect.any(Object) }));
    await runner.runDetailed({ featureId: 'f', prompt: '' });
    expect(logger.info).toHaveBeenLastCalledWith('AI operation finished', expect.objectContaining({
      label: null, purpose: null, transport: null, resolvedModel: null, providerSessionId: null }));
    expect(logger.info.mock.calls.at(-1)![1]).not.toHaveProperty('usage');
  });

  it('logs failures with their cause chain and cancellations separately', async () => {
    const inner = Object.assign(new Error('Pool down', { cause: new Error('ACP exited', { cause: 'code 1' }) }), { kind: 'provider' });
    const { runner, logger } = harness({ runDetailed: vi.fn().mockRejectedValueOnce(inner).mockRejectedValueOnce('plain').mockRejectedValueOnce(new Error('aborted')) });
    await expect(runner.runDetailed(request)).rejects.toBe(inner);
    expect(logger.error).toHaveBeenCalledWith('AI operation failed', expect.objectContaining({
      error: 'Pool down', errorName: 'Error', errorKind: 'provider', causes: ['Error: ACP exited', 'code 1'], stack: expect.any(String) }));
    await expect(runner.runDetailed(request)).rejects.toBe('plain');
    expect(logger.error).toHaveBeenLastCalledWith('AI operation failed', expect.objectContaining({ error: 'plain' }));
    const controller = new AbortController();
    controller.abort();
    const noStack = new Error('aborted');
    await expect(runner.runDetailed({ ...request, signal: controller.signal })).rejects.toThrow('aborted');
    expect(logger.info).toHaveBeenLastCalledWith('AI operation cancelled', expect.objectContaining({ error: 'aborted' }));
    expect(noStack.stack).toBeDefined();
    const bare = Object.assign(new Error('no stack'), { stack: undefined });
    const second = harness({ run: vi.fn().mockRejectedValue(bare) });
    await expect(second.runner.run(request)).rejects.toBe(bare);
    expect(second.logger.error.mock.calls[0]![1]).not.toHaveProperty('stack');
    expect(second.logger.error.mock.calls[0]![1]).not.toHaveProperty('causes');
  });
});
