import type { z } from 'zod';
import type { MetaRunner } from '../meta/meta-runner.js';
import type { Clock } from '../kernel/clock.js';
import type { AdapterBinding, EvalAi, FeatureAdapter } from './eval-contract.js';

/** Declares a feature adapter whose case input is validated by `input` before running. */
export function defineAdapter<S extends z.ZodTypeAny>(spec: {
  featureId: string;
  kind?: 'single-turn' | 'agentic';
  binding?: AdapterBinding;
  input: S;
  run(input: z.output<S>, ai: EvalAi): Promise<unknown>;
}): FeatureAdapter {
  return {
    featureId: spec.featureId,
    kind: spec.kind ?? 'single-turn',
    binding: spec.binding ?? 'production',
    async run(input, ai) {
      const parsed = spec.input.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        throw new Error(`Invalid ${spec.featureId} case input at ${issue.path.join('.') || '(root)'}: ${issue.message}`);
      }
      return spec.run(parsed.data, ai);
    },
  };
}

/**
 * A MetaRunner stand-in that routes production services' AI turns through the
 * eval AI (recording in replay, a real provider in live mode), so their private
 * prompt rendering and response parsing run unchanged.
 */
export function evalMetaRunner(ai: EvalAi): Pick<MetaRunner, 'run' | 'runDetailed'> {
  const runDetailed = async (request: { prompt: string }) => ({
    text: (await ai(request.prompt)).text, sessionId: 'eval-session', transport: 'session' as const,
    providerId: 'eval', requestedModel: 'auto', resolvedModel: null, providerSessionId: null, usage: null,
  });
  return {
    run: async (request) => (await runDetailed(request)).text,
    runDetailed,
  } as Pick<MetaRunner, 'run' | 'runDetailed'>;
}

/** Fixed clock so replayed services produce stable timestamps. */
export const EVAL_CLOCK: Clock = {
  now: () => new Date('2026-01-15T10:00:00.000Z'),
  isoNow: () => '2026-01-15T10:00:00.000Z',
};
