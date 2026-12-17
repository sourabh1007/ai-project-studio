import { z } from 'zod';
import type { BugBashScenario } from '../bug-bash/bug-bash-contract.js';
import { bugBashDefaults } from '../bug-bash/config.js';
import {
  buildDecomposePrompt,
  buildGeneratePrompt,
  buildPrerequisitesPrompt,
  buildReportPrompt,
  buildTesterPrompt,
  summarizeResults,
} from '../bug-bash/bug-bash-prompt.js';
import { parseAreas, parsePrerequisites, parseResults, parseScenarios } from '../bug-bash/bug-bash-scenarios.js';
import { buildRefinePrompt, parseRefineResponse } from '../refine-chat/refine-chat.js';
import { defineAdapter } from './adapter-kit.js';
import type { FeatureAdapter } from './eval-contract.js';

const feature = z.object({ featureInfo: z.string().min(1), setupInfo: z.string().default('') });

const scenario = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  input: z.string().default(''),
  steps: z.array(z.string()).default([]),
  expectedOutput: z.string().default(''),
  confirmation: z.string().default(''),
  status: z.enum(['pending', 'pass', 'fail', 'blocked']).default('pending'),
  observations: z.string().default(''),
  ran: z.boolean().default(false),
  actualOutput: z.string().default(''),
  blockedReason: z.enum(['permission', 'environment', 'tooling', 'other']).nullable().default(null),
  testerId: z.string().nullable().default(null),
  diagnostics: z.string().default(''),
  reproScript: z.string().default(''),
  evidenceGaps: z.array(z.string()).default([]),
});
const scenarios = z.array(scenario).min(1).transform((list) => list as BugBashScenario[]);
const message = z.object({ role: z.enum(['user', 'assistant']), content: z.string() });

export const bugBashAdapters: FeatureAdapter[] = [
  defineAdapter({
    featureId: 'bugbash-decompose',
    input: feature.extend({ maxAreas: z.number().int().positive().default(4) }),
    async run(input, ai) {
      return { areas: parseAreas((await ai(buildDecomposePrompt(bugBashDefaults.decomposePromptTemplate, input))).text) };
    },
  }),
  defineAdapter({
    featureId: 'bugbash-generate',
    input: feature.extend({ focus: z.string().optional() }),
    async run(input, ai) {
      return { scenarios: parseScenarios((await ai(buildGeneratePrompt(bugBashDefaults.generatePromptTemplate, input))).text) };
    },
  }),
  defineAdapter({
    featureId: 'bugbash-prerequisites',
    input: feature.extend({ otherInfo: z.string().default('') }),
    async run(input, ai) {
      const prompt = buildPrerequisitesPrompt(bugBashDefaults.prerequisitesPromptTemplate, input);
      return { prerequisites: parsePrerequisites((await ai(prompt)).text) };
    },
  }),
  defineAdapter({
    featureId: 'bugbash-report',
    input: z.object({ featureInfo: z.string().min(1), scenarios }),
    async run(input, ai) {
      const text = (await ai(buildReportPrompt(bugBashDefaults.reportPromptTemplate, input))).text.trim();
      // Mirrors bug-bash-service: an empty report falls back to the deterministic summary.
      return { report: text || summarizeResults(input.scenarios) };
    },
  }),
  defineAdapter({
    featureId: 'bugbash-refine',
    input: feature.extend({ scenarios, messages: z.array(message).default([]), message: z.string().min(1) }),
    async run(input, ai) {
      // Same builder arguments and revision handling as bug-bash-service's refine turn.
      const prompt = buildRefinePrompt(bugBashDefaults.refinePromptTemplate, {
        artifactLabel: 'bug bash test scenarios',
        featureContext: `Feature information:\n${input.featureInfo}\n\nSetup information:\n${input.setupInfo}`,
        artifact: JSON.stringify({ scenarios: input.scenarios.map(({ title, input: data, steps, expectedOutput, confirmation }) =>
          ({ title, input: data, steps, expectedOutput, confirmation })) }),
        revisedHint: 'When you change the scenarios, set "revised" to an object shaped ' +
          '{"scenarios":[{"title":"","input":"","steps":["",""],' +
          '"expectedOutput":"","confirmation":""}]} containing the COMPLETE new ' +
          'list of scenarios (not a diff). Otherwise set "revised" to null.',
        messages: input.messages,
        message: input.message,
      });
      const parsed = parseRefineResponse((await ai(prompt)).text);
      const revised = parsed.revised && typeof parsed.revised === 'object' ? parseScenarios(JSON.stringify(parsed.revised)) : [];
      return { reply: parsed.reply, revisedScenarios: revised };
    },
  }),
  defineAdapter({
    featureId: 'bugbash-tester',
    kind: 'agentic',
    input: feature.extend({ scenarios }),
    async run(input, ai) {
      return { results: parseResults((await ai(buildTesterPrompt(bugBashDefaults.testerPromptTemplate, input))).text) };
    },
  }),
];
