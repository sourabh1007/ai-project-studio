import { describe, it, expect, vi } from 'vitest';
import { ProviderError } from '../../kernel/error-types.js';
import { createAcpMetaRunner, type AcpTurnPool } from './acp-meta-runner.js';
import type { AcpTurnResult } from './acp-client.js';

function fakePool(
  behaviour: (request: {
    prompt: string;
    cwd?: string;
    deadlineAt?: number;
    timeoutMs?: number;
    onActivity?: (text: string) => void;
    onNotice?: (line: string) => void;
    onStart?: () => void;
    onSession?: (sessionId: string) => void;
    signal?: AbortSignal;
  }) => AcpTurnResult,
): {
  pool: AcpTurnPool;
  calls: {
    prompt: string;
    cwd?: string;
    deadlineAt?: number;
    timeoutMs?: number;
    purpose?: string;
    label?: string;
    agentId?: string;
    signal?: AbortSignal;
  }[];
} {
  const calls: {
    prompt: string;
    cwd?: string;
    deadlineAt?: number;
    timeoutMs?: number;
    purpose?: string;
    label?: string;
    agentId?: string;
    signal?: AbortSignal;
  }[] = [];
  const pool: AcpTurnPool = {
    run(request, context) {
      request.onStart?.();
      request.onSession?.('acp-internal');
      calls.push({
        prompt: request.prompt,
        cwd: request.cwd,
        deadlineAt: request.deadlineAt,
        timeoutMs: request.timeoutMs,
        purpose: context?.purpose,
        label: context?.label,
        agentId: context?.agentId,
        signal: request.signal,
      });
      return Promise.resolve(behaviour(request));
    },
  };
  return { pool, calls };
}

const result = (text: string): AcpTurnResult => ({
  text,
  sessionId: 'acp-internal',
  stopReason: 'end_turn',
  usage: null,
});

function deps(
  pool: AcpTurnPool,
  overrides: Partial<Parameters<typeof createAcpMetaRunner>[0]> = {},
): Parameters<typeof createAcpMetaRunner>[0] {
  return {
    pool,
    newSessionId: () => 'sess-1',
    providerId: 'copilot',
    defaultModel: () => 'auto',
    ...overrides,
  };
}

describe('createAcpMetaRunner', () => {
  it('forwards strict review model and absolute budget to the leased worker', async () => {
    const run = vi.fn(async () => result('reviewed'));
    const runner = createAcpMetaRunner(deps({ run }));
    await runner.runDetailed({ featureId: 'f', prompt: 'p', model: 'named', requireWarm: true, deadlineAt: 100 });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'named', hardDeadlineAt: 100 }), expect.anything());
  });
  it('bounds the lease wait by the queue deadline and every turn by the absolute deadline', async () => {
    const run = vi.fn(async () => result('ok'));
    const runner = createAcpMetaRunner(deps({ run }));
    await runner.runDetailed({ featureId: 'f', prompt: 'p', queueDeadlineAt: 30, deadlineAt: 130 });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ deadlineAt: 30, hardDeadlineAt: 130 }), expect.anything());
  });
  it.each([false, true])('keeps one warm observer through capacity, bootstrap and settlement (failure=%s)', async (fail) => {
    const phase = vi.fn();
    const beginAttempt = vi.fn(() => phase);
    const runner = createAcpMetaRunner(deps({ run: async (request) => {
      request.onExecutionPhase?.('admission');
      request.onExecutionPhase?.('preparing');
      if (fail) throw new Error('bootstrap failed');
      request.onExecutionPhase?.('dispatched');
      return result('answer');
    } }));
    const run = runner.runDetailed({ featureId: 'f', prompt: 'p', beginAttempt });
    if (fail) await expect(run).rejects.toThrow('bootstrap failed');
    else await run;
    expect(beginAttempt).toHaveBeenCalledWith('warm-acp');
    expect(phase.mock.calls.flat()).toEqual(fail ? ['admission', 'preparing', 'failed']
      : ['admission', 'preparing', 'dispatched', 'returned']);
  });
  it('raises the CLI error a turn replied with instead of returning it as an answer', async () => {
    const phase = vi.fn();
    const runner = createAcpMetaRunner(deps({
      run: async () => result("Error: Execution failed: Auto couldn't pick a model: the routing service is unavailable.\n"),
    }));
    const run = runner.runDetailed({ featureId: 'f', prompt: 'p', beginAttempt: () => phase });
    await expect(run).rejects.toBeInstanceOf(ProviderError);
    await expect(runner.runDetailed({ featureId: 'f', prompt: 'p' }))
      .rejects.toThrow("The AI CLI failed: Auto couldn't pick a model: the routing service is unavailable.");
    expect(phase).toHaveBeenCalledWith('failed');
    const answer = createAcpMetaRunner(deps({ run: async () => result('Error: Execution failed: x\nbut then an answer') }));
    await expect(answer.runDetailed({ featureId: 'f', prompt: 'p' })).resolves.toMatchObject({ text: 'Error: Execution failed: x\nbut then an answer' });
  });
  it('reports a CLI error reply so recovery can classify it, even if reporting throws', async () => {
    const onCliFailure = vi.fn(() => { throw new Error('reporting broke'); });
    const runner = createAcpMetaRunner(deps({ run: async () => result('Error: Execution failed: 401 Unauthorized\n') }, { onCliFailure }));
    await expect(runner.runDetailed({ featureId: 'f', prompt: 'p' })).rejects.toThrow('The AI CLI failed: 401 Unauthorized');
    expect(onCliFailure).toHaveBeenCalledWith('401 Unauthorized', undefined);
  });
  it('recovers a reply the CLI committed without streaming it, and ignores a failed recovery', async () => {
    const recoverReply = vi.fn(async () => '```json\n{}\n```');
    const notices: string[] = [];
    const runner = createAcpMetaRunner(deps({ run: async () => result('  ') }, { recoverReply }));
    await expect(runner.runDetailed({ featureId: 'f', prompt: 'p', onActivity: (line) => notices.push(line) }))
      .resolves.toMatchObject({ text: '```json\n{}\n```' });
    expect(recoverReply).toHaveBeenCalledWith('acp-internal');
    expect(notices.join('')).toContain('recovered from the CLI session transcript');
    for (const recover of [async () => null, async () => { throw new Error('io'); }]) {
      const empty = createAcpMetaRunner(deps({ run: async () => result('') }, { recoverReply: recover }));
      await expect(empty.runDetailed({ featureId: 'f', prompt: 'p' })).resolves.toMatchObject({ text: '' });
    }
    const streamed = vi.fn(async () => 'never');
    await createAcpMetaRunner(deps({ run: async () => result('streamed') }, { recoverReply: streamed }))
      .runDetailed({ featureId: 'f', prompt: 'p' });
    expect(streamed).not.toHaveBeenCalled();
  });
  it('does not publish a synthetic warm attempt if bootstrap fails before a provider session exists', async () => {
    const onStart = vi.fn();
    const runner = createAcpMetaRunner(deps({
      run: async () => { throw new Error('bootstrap failed'); },
    }));
    await expect(runner.runDetailed({ featureId: 'f', prompt: 'p', onStart })).rejects.toThrow('bootstrap failed');
    expect(onStart).not.toHaveBeenCalled();
  });
  it('publishes the provider identity before a warm turn completes, including failures', async () => {
    const onStart = vi.fn();
    const runner = createAcpMetaRunner(deps({
      run: async (request) => {
        request.onStart?.();
        request.onSession?.('vendor');
        throw new Error('provider failed');
      },
    }));
    await expect(runner.runDetailed({ featureId: 'f', prompt: 'p', onStart })).rejects.toThrow('provider failed');
    expect(onStart).toHaveBeenLastCalledWith('sess-1', {
      providerId: 'copilot', providerSessionId: 'vendor', transport: 'warm-acp',
    });
    await expect(runner.runDetailed({ featureId: 'f', prompt: 'p' })).rejects.toThrow('provider failed');
  });
  it('runs a turn inline and reports the minted session id via onStart', async () => {
    const { pool, calls } = fakePool(() => result('answer'));
    const runner = createAcpMetaRunner(deps(pool));
    const started: string[] = [];
    const controller = new AbortController();
    const out = await runner.runDetailed({
      featureId: 'f',
      prompt: 'the full prompt',
      cwd: 'C:\\repo',
      timeoutMs: 12_345,
      onStart: (id) => started.push(id),
      signal: controller.signal,
    });
    expect(out).toEqual({
      text: 'answer',
      sessionId: 'sess-1',
      transport: 'warm-acp',
      providerId: 'copilot',
      requestedModel: 'auto',
      resolvedModel: null,
      providerSessionId: 'acp-internal',
      usage: {
        inputTokens: null,
        outputTokens: null,
        nanoAiu: null,
        credits: null,
      },
    });
    expect(started).toEqual(['sess-1']);
    expect(calls).toEqual([
      {
        prompt: 'the full prompt',
        cwd: 'C:\\repo',
        deadlineAt: undefined,
        timeoutMs: 12_345,
        signal: controller.signal,
      },
    ]);
  });

  it('forwards an existing absolute deadline unchanged', async () => {
    const { pool, calls } = fakePool(() => result('answer'));
    const runner = createAcpMetaRunner(deps(pool));
    await runner.runDetailed({
      featureId: 'f',
      prompt: 'the full prompt',
      deadlineAt: 456,
      timeoutMs: 12_345,
    });
    expect(calls[0]?.deadlineAt).toBe(456);
  });

  it('buffers streamed chunks into whole activity lines and flushes the remainder', async () => {
    const activity: string[] = [];
    const { pool } = fakePool((request) => {
      request.onActivity?.('hel');
      request.onActivity?.('lo\nwor');
      request.onActivity?.('ld\n\n');
      request.onActivity?.('tail');
      return result('done');
    });
    const runner = createAcpMetaRunner(deps(pool, { newSessionId: () => 's' }));
    await runner.runDetailed({
      featureId: 'f',
      prompt: 'p',
      onActivity: (line) => activity.push(line),
    });
    // 'hello', 'world', an empty line (dropped), then flushed 'tail'.
    expect(activity).toEqual(['💬 hello', '💬 world', '💬 tail']);
  });

  it('does not flush an empty trailing buffer', async () => {
    const activity: string[] = [];
    const { pool } = fakePool((request) => {
      request.onActivity?.('only line\n');
      return result('done');
    });
    const runner = createAcpMetaRunner(deps(pool, { newSessionId: () => 's' }));
    await runner.runDetailed({
      featureId: 'f',
      prompt: 'p',
      onActivity: (line) => activity.push(line),
    });
    expect(activity).toEqual(['💬 only line']);
  });

  it('runs without an onActivity callback', async () => {
    const { pool } = fakePool((request) => {
      // No activity sink provided.
      expect(request.onActivity).toBeUndefined();
      expect(request.onNotice).toBeUndefined();
      return result('quiet');
    });
    const runner = createAcpMetaRunner(deps(pool, { newSessionId: () => 's' }));
    const out = await runner.runDetailed({ featureId: 'f', prompt: 'p' });
    expect(out.text).toBe('quiet');
  });

  it('forwards pre-formatted notices verbatim through the activity sink', async () => {
    const activity: string[] = [];
    const { pool } = fakePool((request) => {
      request.onNotice?.('🔧 Read README.md');
      request.onActivity?.('plan text\n');
      request.onNotice?.('🤔 thinking hard');
      return result('done');
    });
    const runner = createAcpMetaRunner(deps(pool, { newSessionId: () => 's' }));
    await runner.runDetailed({
      featureId: 'f',
      prompt: 'p',
      onActivity: (line) => activity.push(line),
    });
    // Notices pass straight through (no 💬 prefix, no line buffering); the
    // streamed text is still buffered and prefixed as before.
    expect(activity).toEqual([
      '🔧 Read README.md',
      '💬 plan text',
      '🤔 thinking hard',
    ]);
  });

  it("attributes the turn to the request's purpose for the usage history", async () => {
    const { pool, calls } = fakePool(() => result('ok'));
    const runner = createAcpMetaRunner(
      deps(pool, { newSessionId: () => 's', purpose: 'general' }),
    );
    await runner.runDetailed({
      featureId: 'f',
      prompt: 'p',
      purpose: 'pr-review',
      label: 'PR review · problem statement',
    });
    expect(calls[0].purpose).toBe('pr-review');
    expect(calls[0].label).toBe('PR review · problem statement');
    expect(calls[0].agentId).toBeUndefined();
    await runner.runDetailed({ featureId: 'f', prompt: 'p', correlation: { runId: 'r', agentId: 'review-board' } });
    expect(calls[1].agentId).toBe('review-board');
  });

  it("falls back to the pool's purpose when the request has none", async () => {
    const { pool, calls } = fakePool(() => result('ok'));
    const runner = createAcpMetaRunner(
      deps(pool, { newSessionId: () => 's', purpose: 'general' }),
    );
    await runner.runDetailed({ featureId: 'f', prompt: 'p' });
    expect(calls[0].purpose).toBe('general');
  });

  it('clips over-long lines', async () => {
    const activity: string[] = [];
    const long = 'x'.repeat(200);
    const { pool } = fakePool((request) => {
      request.onActivity?.(`${long}\n`);
      return result('done');
    });
    const runner = createAcpMetaRunner(deps(pool, { newSessionId: () => 's' }));
    await runner.runDetailed({
      featureId: 'f',
      prompt: 'p',
      onActivity: (line) => activity.push(line),
    });
    expect(activity[0].length).toBeLessThan(long.length);
    expect(activity[0].endsWith('…')).toBe(true);
  });

  it('reports the model a turn actually ran on when the requested one was not offered', async () => {
    const result = (used: string | null) => ({ text: 'done', sessionId: 'p', stopReason: 'end_turn', usage: null,
      modelFallback: { requested: 'claude-sonnet-4.5', used } });
    const known = createAcpMetaRunner(deps(fakePool(() => result('gpt-5.4')).pool));
    await expect(known.runDetailed({ featureId: 'f', prompt: 'p', model: 'claude-sonnet-4.5' }))
      .resolves.toMatchObject({ requestedModel: 'claude-sonnet-4.5', resolvedModel: 'gpt-5.4' });
    const unknown = createAcpMetaRunner(deps(fakePool(() => result(null)).pool));
    await expect(unknown.runDetailed({ featureId: 'f', prompt: 'p', model: 'claude-sonnet-4.5' }))
      .resolves.toMatchObject({ resolvedModel: 'session default' });
  });
  it('preserves warm token usage when the provider reports it', async () => {
    const { pool } = fakePool(() => ({
      text: 'done',
      sessionId: 'provider-session',
      stopReason: 'end_turn',
      usage: { inputTokens: 11, outputTokens: 7 },
    }));
    const runner = createAcpMetaRunner(deps(pool));

    await expect(
      runner.runDetailed({ featureId: 'f', prompt: 'p' }),
    ).resolves.toMatchObject({
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        nanoAiu: null,
        credits: null,
      },
    });
  });
});
