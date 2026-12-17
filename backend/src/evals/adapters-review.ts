import { z } from 'zod';
import { prReviewDefaults } from '../pr-review/config.js';
import { parseGraphAnnotations } from '../pr-review/graph-annotation-parser.js';
import { parseFileExplanation, parseProblemStatement } from '../pr-review/pr-review-parser.js';
import { buildChangeGraphChatPrompt, buildFileExplanationPrompt, buildProblemStatementPrompt } from '../pr-review/pr-review-prompt.js';
import { reviewBoardDefaults } from '../review-board/config.js';
import type { PerspectiveAnalysis } from '../review-board/review-board-contract.js';
import { parseValidatedPerspectiveAnalysis } from '../review-board/review-board-parser.js';
import {
  buildReviewPrompt,
  DEFAULT_COMMON_REVIEW_GUIDANCE,
  DEFAULT_PERSPECTIVE_PROMPTS,
  PERSPECTIVE_LABELS,
  REVIEW_PERSPECTIVE_IDS,
} from '../review-board/review-board-perspective-prompts.js';
import { createReviewContextDiscovery } from '../review-board/review-context-discovery.js';
import type { ReviewContextDiscoveryPort } from '../review-board/review-run-contract.js';
import { buildChangeExplanationPrompt, buildImpactExplanationPrompt, parseBulletLists } from '../session-graphs/explain-prompts.js';
import { defineAdapter, EVAL_CLOCK, evalMetaRunner } from './adapter-kit.js';
import type { FeatureAdapter } from './eval-contract.js';

const budget = { maxContextChars: prReviewDefaults.maxContextChars };
type Discover = ReviewContextDiscoveryPort['discover'];

export const reviewAdapters: FeatureAdapter[] = [
  defineAdapter({
    featureId: 'pr-problem-statement',
    input: z.object({
      pull: z.object({ number: z.number().int().positive(), title: z.string().min(1), url: z.string().min(1) }),
      baseBranch: z.string().nullable().default('main'),
      description: z.string().nullable(),
    }),
    async run(input, ai) {
      return parseProblemStatement((await ai(buildProblemStatementPrompt({ ...input, config: prReviewDefaults }))).text);
    },
  }),
  defineAdapter({
    featureId: 'pr-file-explain',
    input: z.object({
      path: z.string().min(1), changeKind: z.string().default('modified'), problemStatement: z.string().min(1),
      diff: z.string(), isTest: z.boolean().default(false),
    }),
    async run(input, ai) {
      return parseFileExplanation((await ai(buildFileExplanationPrompt({ ...input, budget, config: prReviewDefaults }))).text);
    },
  }),
  defineAdapter({
    featureId: 'pr-graph-chat',
    input: z.object({
      category: z.enum(['code', 'test']).default('code'),
      graphSummary: z.string().min(1),
      messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() })).min(1),
      /** Real node paths of the change graph; annotations may only reference these. */
      validPaths: z.array(z.string()),
    }),
    async run(input, ai) {
      const prompt = buildChangeGraphChatPrompt({ ...input, budget, config: prReviewDefaults });
      return parseGraphAnnotations((await ai(prompt)).text, new Set(input.validPaths));
    },
  }),
  defineAdapter({
    featureId: 'review-perspectives',
    input: z.object({
      perspectiveId: z.enum(REVIEW_PERSPECTIVE_IDS),
      vars: z.record(z.string()).default({}),
    }),
    async run(input, ai) {
      const parts = DEFAULT_PERSPECTIVE_PROMPTS[input.perspectiveId];
      const prompt = buildReviewPrompt({ perspectiveId: input.perspectiveId, common: DEFAULT_COMMON_REVIEW_GUIDANCE,
        focus: parts.focus, issueFormat: parts.issueFormat,
        vars: { lensName: PERSPECTIVE_LABELS[input.perspectiveId], ...input.vars } });
      const parsed = parseValidatedPerspectiveAnalysis((await ai(prompt)).text, input.perspectiveId);
      const analysis: PerspectiveAnalysis = {
        perspectiveId: input.perspectiveId,
        perspective: { id: input.perspectiveId, name: PERSPECTIVE_LABELS[input.perspectiveId], why: 'Eval replay', source: 'core',
          status: parsed.findings.length ? 'blocked' : 'approved', risk: 'unknown', findings: parsed.findings },
        assessment: parsed.assessment, skipped: parsed.skipped, skipReason: parsed.skipReason, summary: parsed.summary,
        rationale: parsed.rationale, checks: parsed.checks, requirements: parsed.requirements,
      };
      return { analysis, findingCount: parsed.findings.length };
    },
  }),
  defineAdapter({
    featureId: 'review-context-discovery',
    input: z.object({
      pullUrl: z.string().min(1),
      description: z.string().default(''),
      capturedCode: z.string().default(''),
      requirements: z.array(z.object({ id: z.string(), text: z.string(), source: z.string(), priority: z.number() })).default([]),
    }),
    async run(input, ai) {
      const discovery = createReviewContextDiscovery({
        ai: evalMetaRunner(ai), clock: EVAL_CLOCK, config: reviewBoardDefaults,
        temporaryPrompts: {} as never,
      });
      const review = { featureId: 'eval-feature', headSha: 'eval-head', worktreePath: '.', description: input.description,
        pull: { url: input.pullUrl }, changeGraph: { generatedAt: EVAL_CLOCK.isoNow() } } as unknown as Parameters<Discover>[0];
      const context = { fingerprint: 'eval-context', evidence: input.capturedCode, warnings: [],
        requirements: input.requirements.map((entry) => ({ ...entry, fingerprint: entry.id })) } as unknown as Parameters<Discover>[1];
      const result = await discovery.discover(review, context, { providerId: 'eval', model: 'auto' } as Parameters<Discover>[2]);
      return { status: result.status, summary: result.summary, requirements: result.requirements, questions: result.questions };
    },
  }),
  defineAdapter({
    featureId: 'session-graph-explain',
    input: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('change'), path: z.string().min(1), status: z.string().default('modified'),
        patch: z.string(), related: z.array(z.string()).default([]), maxChars: z.number().int().positive().default(6000) }),
      z.object({ kind: z.literal('impact'), project: z.string().min(1), role: z.enum(['changed', 'impacted']),
        chain: z.array(z.string()).default([]), dependents: z.number().int().nonnegative().default(0), test: z.boolean().default(false),
        uses: z.array(z.string()).default([]), changes: z.array(z.object({ path: z.string(), status: z.string(), patch: z.string() })).default([]),
        maxChars: z.number().int().positive().default(6000) }),
    ]),
    async run(input, ai) {
      if (input.kind === 'change') {
        return parseBulletLists((await ai(buildChangeExplanationPrompt(input))).text, ['whatItDoes', 'whatChanged'] as const);
      }
      return parseBulletLists((await ai(buildImpactExplanationPrompt(input))).text, ['impact', 'risks', 'verify'] as const);
    },
  }),
];
