import { z } from 'zod';
import type { PromptImprover } from '../prompt-improver/prompt-improver.js';
import type { Route } from './http-contract.js';
import { parseInput } from './request-validation.js';

const improveSchema = z.object({ draft: z.string().min(1).max(40_000) });

/** POST /prompts/improve: returns an improved draft; never submits it to a session. */
export function createPromptImproverRoutes(deps: { improver: PromptImprover }): Route[] {
  return [{
    method: 'post',
    path: '/prompts/improve',
    handler: async (req) => {
      const { draft } = parseInput(improveSchema, req.body);
      return { status: 200, body: { prompt: await deps.improver.improve(draft) } };
    },
  }];
}
