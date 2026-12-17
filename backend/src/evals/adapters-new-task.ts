import { z } from 'zod';
import { newTaskDefaults } from '../new-task/config.js';
import { parseChangedFiles } from '../new-task/new-task-git.js';
import { createNewTaskLivePlanner } from '../new-task/new-task-live-plan.js';
import {
  buildClarifyPrompt,
  buildDecomposePrompt,
  buildPlanPrompt,
  buildReviewPrompt,
  buildWorkerPrompt,
  parseClarifyResponse,
  parsePlanResult,
} from '../new-task/new-task-prompt.js';
import { parseDecomposition } from '../new-task/new-task-team.js';
import { buildRefinePrompt, parseRefineResponse } from '../refine-chat/refine-chat.js';
import { defineAdapter, evalMetaRunner } from './adapter-kit.js';
import type { FeatureAdapter } from './eval-contract.js';

const problem = z.object({ problem: z.string().min(1), context: z.string().default('') });
const message = z.object({ role: z.enum(['user', 'assistant']), content: z.string() });
const lastLine = (text: string): string => text.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? '';

export const newTaskAdapters: FeatureAdapter[] = [
  defineAdapter({
    featureId: 'newtask-clarify',
    input: problem,
    async run(input, ai) {
      const prompt = buildClarifyPrompt(newTaskDefaults.clarifyPromptTemplate, input);
      return parseClarifyResponse((await ai(prompt)).text, input.problem);
    },
  }),
  defineAdapter({
    featureId: 'newtask-plan',
    input: problem.extend({ suggestion: z.string().optional() }),
    async run(input, ai) {
      return parsePlanResult((await ai(buildPlanPrompt(newTaskDefaults.planPromptTemplate, input))).text);
    },
  }),
  defineAdapter({
    featureId: 'newtask-refine',
    input: problem.extend({ plan: z.string(), messages: z.array(message).default([]), message: z.string().min(1) }),
    async run(input, ai) {
      // Mirrors the arguments new-task-service passes to the shared refine-chat builder.
      const prompt = buildRefinePrompt(newTaskDefaults.refinePromptTemplate, {
        artifactLabel: 'implementation plan',
        featureContext: `Problem:\n${input.problem}\n\nContext:\n${input.context}`,
        artifact: input.plan,
        revisedHint: 'When you change the plan, set "revised" to the COMPLETE new plan as ' +
          'a markdown string (not a diff). Otherwise set "revised" to null.',
        messages: input.messages,
        message: input.message,
      });
      return parseRefineResponse((await ai(prompt)).text);
    },
  }),
  defineAdapter({
    featureId: 'newtask-live-plan',
    input: z.object({ transcript: z.string(), notes: z.string().optional(), previousPlan: z.string().optional() }),
    async run(input, ai) {
      const planner = createNewTaskLivePlanner({
        ai: evalMetaRunner(ai),
        config: newTaskDefaults,
        readTranscript: () => input.transcript,
      });
      return planner.update({ featureId: 'eval-feature', attachmentId: 'eval-attachment', sessionId: 'eval-console',
        notes: input.notes, previousPlan: input.previousPlan });
    },
  }),
  defineAdapter({
    featureId: 'newtask-decompose',
    input: problem.extend({ plan: z.string().min(1), maxWorkers: z.number().int().positive().default(newTaskDefaults.maxWorkers) }),
    async run(input, ai) {
      const prompt = buildDecomposePrompt(newTaskDefaults.decomposePromptTemplate, input);
      return { slices: parseDecomposition((await ai(prompt)).text, input.maxWorkers) };
    },
  }),
  defineAdapter({
    featureId: 'newtask-review',
    input: problem.extend({ plan: z.string().min(1) }),
    async run(input, ai) {
      const reply = (await ai(buildReviewPrompt(newTaskDefaults.reviewPromptTemplate, input))).text;
      return { summary: lastLine(reply), reply: reply.trim() };
    },
  }),
  defineAdapter({
    featureId: 'newtask-worker',
    kind: 'agentic',
    input: problem.extend({
      plan: z.string().min(1), title: z.string().min(1), description: z.string().default(''),
      files: z.array(z.string()), role: z.string().default('developer'),
      /** `git status --porcelain` captured after the worker finished (the scenario's observed effect). */
      porcelain: z.string().default(''),
    }),
    async run(input, ai) {
      const reply = (await ai(buildWorkerPrompt(newTaskDefaults.workerPromptTemplate, input))).text;
      return { summary: lastLine(reply), changedFiles: parseChangedFiles(input.porcelain) };
    },
  }),
];
