import { AppError, ValidationError } from '../kernel/error-types.js';
import type { MetaRunner } from '../meta/meta-runner.js';
import type { PromptImproverConfig } from './config.js';

/** Rewrites a draft console prompt; never sends it anywhere else. */
export interface PromptImprover {
  improve(draft: string): Promise<string>;
}

export interface PromptImproverDeps {
  ai: Pick<MetaRunner, 'run'>;
  config: () => PromptImproverConfig;
}

export function buildImprovePrompt(template: string, draft: string): string {
  return template.split('{{draft}}').join(draft);
}

/** Strips wrappers models add despite instructions (code fences, quotes) and caps length. */
export function cleanImprovedPrompt(raw: string, maxChars: number): string {
  let text = raw.trim();
  const fenced = /^```[\w-]*\r?\n([\s\S]*?)\r?\n```$/.exec(text);
  if (fenced) text = fenced[1]!.trim();
  const quoted = /^(["“'])([\s\S]*)(["”'])$/.exec(text);
  if (quoted && text.length > 1) text = quoted[2]!.trim();
  return text.slice(0, maxChars).trim();
}

/**
 * A tool-free, internally scoped rewrite turn: the draft is improved for
 * clarity without running tools, touching the session or submitting anything.
 */
export function createPromptImprover(deps: PromptImproverDeps): PromptImprover {
  return {
    async improve(draft) {
      const config = deps.config();
      const trimmed = draft.trim();
      if (!trimmed) throw new ValidationError('Type a prompt to improve first.');
      if (trimmed.length > config.maxDraftChars) {
        throw new ValidationError(`Prompts longer than ${config.maxDraftChars} characters cannot be improved.`);
      }
      const raw = await deps.ai.run({
        featureId: 'prompt-improver',
        prompt: buildImprovePrompt(config.promptTemplate, trimmed),
        noTools: true,
        toolsOptional: true,
        scope: 'internal',
        purpose: 'general',
        label: 'Improve console prompt',
        promptRefs: ['prompt-improver-prompt'],
        timeoutMs: config.timeoutMs,
      });
      const improved = cleanImprovedPrompt(raw, config.maxResultChars);
      if (!improved) throw new AppError('unavailable', 'The AI returned no improved prompt. Retry, or edit the prompt yourself.');
      return improved;
    },
  };
}
