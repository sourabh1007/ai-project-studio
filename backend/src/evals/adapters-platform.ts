import { z } from 'zod';
import { createActionRunner } from '../automation/action-runner.js';
import type { AiInvoker } from '../automation/automation-ports.js';
import { createCheckRunner } from '../automation/check-runner.js';
import type { ConfigObject } from '../config/config-contract.js';
import type { FieldMeta } from '../config/config-schema-describe.js';
import { buildSettingsContext, createSettingsAssistant } from '../config/settings-assistant.js';
import { searchSettings } from '../config/settings-search.js';
import { contextDefaults } from '../context-store/config.js';
import { createContextMergeRunner, type ContextMergeRunnerDeps } from '../context-store/context-merge-runner.js';
import { featureTasksDefaults } from '../feature-tasks/config.js';
import { parseTaskPlan } from '../feature-tasks/task-plan-parser.js';
import { buildTaskPlanPrompt } from '../feature-tasks/task-plan-prompt-builder.js';
import type { PlannerTask } from '../planner/planner-contract.js';
import { plannerSummaryDefaults } from '../planner-summary/config.js';
import { buildPlannerSummaryPrompt } from '../planner-summary/planner-summary-prompt.js';
import { finalizeSummary } from '../planner-summary/planner-summary-response.js';
import { plannerTrackingDefaults } from '../planner-tracking/config.js';
import type { WorkEvidence } from '../planner-tracking/tracking-contract.js';
import { createWorkTracker, type WorkTrackerDeps } from '../planner-tracking/work-tracker.js';
import { promptImproverDefaults } from '../prompt-improver/config.js';
import { createPromptImprover } from '../prompt-improver/prompt-improver.js';
import { repoInsightsDefaults } from '../repo-insights/config.js';
import { repositoryContextDefaults } from '../repository-context/config.js';
import { buildRepositoryAnalysisPrompt, normalizeRepositoryContext } from '../repository-context/prompt-builder.js';
import { createSessionSummaryRunner, type SessionSummaryRunnerDeps } from '../session-summary/session-summary-runner.js';
import { summarizerDefaults } from '../summarizer/config.js';
import { buildSummaryPrompt } from '../summarizer/summary-prompt-builder.js';
import { extractSummaryText } from '../summarizer/summary-response-extractor.js';
import type { FeatureTranscripts } from '../summarizer/summarizer-contract.js';
import { defineAdapter, EVAL_CLOCK, evalMetaRunner } from './adapter-kit.js';
import type { EvalAi, FeatureAdapter } from './eval-contract.js';

const transcript = (text: string) => ({ sessionId: 'eval-meta', stdout: [text], stderr: [], exitCode: 0 });
const settingsSchema = z.record(z.record(z.unknown())).transform((value) => value as unknown as Record<string, FieldMeta>);
const devSession = z.object({ provider: z.string().default('copilot'), model: z.string().default('auto'), prompt: z.string(), output: z.string() });

/** A meta-session launcher fake: the turn's prompt goes to the eval AI, its reply becomes the meta transcript. */
function evalLauncher(ai: EvalAi, devOutput: string) {
  let reply = '';
  return {
    launcher: { start: async (request: { prompt: string }) => {
      reply = (await ai(request.prompt)).text;
      return { completion: Promise.resolve({ id: 'eval-meta' }) };
    } },
    transcripts: { load: async (id: string) => transcript(id === 'eval-meta' ? reply : devOutput) },
  };
}

function aiInvoker(ai: EvalAi): AiInvoker {
  return { run: async (request) => ({ text: (await ai(request.prompt)).text, sessionId: 'eval-session' }) } as AiInvoker;
}

const unusedPort = {} as never;
const noop = (): void => undefined;

const plannerTask = z.object({
  id: z.string().min(1), title: z.string().min(1), notes: z.string().default(''), date: z.string(),
  status: z.enum(['open', 'done']).default('open'), priority: z.enum(['p0', 'p1', 'p2', 'p3']).default('p2'),
  prUrl: z.string().default(''),
}).transform((task): PlannerTask => ({
  ...task, kind: task.prUrl ? 'pr' : 'task', repoId: null, launchKind: null, featureId: null, sessionId: null,
  launchLabel: null, backloggedAt: null, createdAt: EVAL_CLOCK.isoNow(), updatedAt: EVAL_CLOCK.isoNow(),
}));

export const platformAdapters: FeatureAdapter[] = [
  defineAdapter({
    featureId: 'settings-explain',
    input: z.object({ schema: settingsSchema, current: z.record(z.unknown()).default({}), namespace: z.string().min(1),
      key: z.string().optional(), question: z.string().min(1) }),
    async run(input, ai) {
      const context = buildSettingsContext(input.schema, input.current as ConfigObject, input.namespace, input.key);
      const assistant = createSettingsAssistant({ ai: evalMetaRunner(ai) });
      return { answer: await assistant.ask({ namespace: input.namespace, key: input.key, question: input.question }, context) };
    },
  }),
  defineAdapter({
    featureId: 'settings-search',
    input: z.object({ query: z.string().min(2), schema: settingsSchema,
      ui: z.array(z.object({ id: z.string(), label: z.string(), description: z.string() })).default([]) }),
    async run(input, ai) {
      return searchSettings({ query: input.query, ui: input.ui }, input.schema, createSettingsAssistant({ ai: evalMetaRunner(ai) }));
    },
  }),
  defineAdapter({
    featureId: 'prompt-improver',
    input: z.object({ draft: z.string() }),
    async run(input, ai) {
      return { improved: await createPromptImprover({ ai: evalMetaRunner(ai), config: () => promptImproverDefaults }).improve(input.draft) };
    },
  }),
  defineAdapter({
    featureId: 'context-merge',
    input: z.object({ featureName: z.string().min(1), featureDescription: z.string().default(''),
      existingContext: z.string().default(''), sessionOutput: z.string() }),
    async run(input, ai) {
      const io = evalLauncher(ai, input.sessionOutput);
      const document = { scope: 'feature', scopeId: 'eval-feature', content: input.existingContext };
      const runner = createContextMergeRunner({
        sessions: { get: () => ({ id: 'eval-dev', featureId: 'eval-feature' }) },
        features: { get: () => ({ name: input.featureName, description: input.featureDescription }) },
        transcripts: io.transcripts, launcher: io.launcher,
        service: { get: () => document, setContent: (update: { content: string }) => ({ ...document, content: update.content }) },
        summarizerConfig: summarizerDefaults, config: contextDefaults,
      } as unknown as ContextMergeRunnerDeps);
      const saved = await runner.merge({ sessionId: 'eval-dev' });
      return { content: saved?.content ?? null };
    },
  }),
  defineAdapter({
    featureId: 'feature-summary',
    input: z.object({ featureName: z.string().min(1), featureDescription: z.string().default(''), sessions: z.array(devSession) }),
    async run(input, ai) {
      const collected = {
        feature: { name: input.featureName, description: input.featureDescription },
        sessions: input.sessions.map((entry) => ({
          session: { provider: entry.provider, requestedModel: entry.model, resolvedModel: null, prompt: entry.prompt },
          transcript: transcript(entry.output),
        })),
      } as unknown as FeatureTranscripts;
      const reply = (await ai(buildSummaryPrompt(collected, summarizerDefaults))).text;
      return { summary: extractSummaryText(transcript(reply), summarizerDefaults) };
    },
  }),
  defineAdapter({
    featureId: 'session-summary',
    input: z.object({ featureName: z.string().min(1), featureDescription: z.string().default(''), session: devSession }),
    async run(input, ai) {
      const io = evalLauncher(ai, input.session.output);
      const runner = createSessionSummaryRunner({
        sessions: { get: () => ({ id: 'eval-dev', featureId: 'eval-feature', provider: input.session.provider,
          requestedModel: input.session.model, resolvedModel: null, prompt: input.session.prompt }) },
        features: { get: () => ({ name: input.featureName, description: input.featureDescription }) },
        transcripts: io.transcripts, launcher: io.launcher,
        store: { save: noop }, clock: EVAL_CLOCK, config: summarizerDefaults,
      } as unknown as SessionSummaryRunnerDeps);
      return { summary: (await runner.summarize({ sessionId: 'eval-dev' })).content };
    },
  }),
  defineAdapter({
    featureId: 'planner-summary',
    input: z.object({ scope: z.enum(['day', 'month', 'year']), date: z.string(), guidance: z.string().default(''),
      tasks: z.array(plannerTask) }),
    async run(input, ai) {
      const prompt = buildPlannerSummaryPrompt(input.tasks, { scope: input.scope, date: input.date, prompt: input.guidance },
        plannerSummaryDefaults);
      return { summary: finalizeSummary((await ai(prompt)).text, plannerSummaryDefaults) };
    },
  }),
  defineAdapter({
    featureId: 'planner-tracking',
    input: z.object({
      name: z.string().min(1), repoId: z.string().nullable().default(null),
      evidence: z.array(z.object({
        id: z.string().min(1), kind: z.enum(['prompt', 'response', 'agent', 'skill', 'pr']), label: z.string().default(''),
        text: z.string(), at: z.string(), sessionId: z.string().nullable().default(null), completed: z.boolean().default(false),
      })),
      existing: z.array(plannerTask).default([]),
    }),
    async run(input, ai) {
      const created: PlannerTask[] = [];
      const tracker = createWorkTracker({
        source: {
          page: () => ['eval-feature'],
          read: async () => ({ featureId: 'eval-feature', repoId: input.repoId, name: input.name, evidence: input.evidence as WorkEvidence[] }),
          exists: () => true,
        },
        // Only the store/planner members a tracking pass touches are provided.
        store: {
          enabled: () => true, cursor: () => null, saveCursor: noop, save: noop, get: () => null,
          candidates: () => ({ tasks: [...input.existing], work: [] }), atomic: (apply: () => void) => apply(),
        } as unknown as WorkTrackerDeps['store'],
        planner: {
          create: (task: PlannerTask) => { created.push(task); }, update: noop,
          get: (id: string) => input.existing.find((task) => task.id === id) ?? null,
        } as unknown as WorkTrackerDeps['planner'],
        meta: evalMetaRunner(ai), clock: EVAL_CLOCK, ids: { next: () => `task-${created.length + 1}` },
        config: plannerTrackingDefaults, workspace: () => ({ name: input.name, repositoryName: null }),
      });
      await tracker.tick(new AbortController().signal);
      return {
        outcome: tracker.status().lastRun!.outcome,
        tasks: created.map((task) => ({ title: task.title, notes: task.notes, status: task.status })),
      };
    },
  }),
  defineAdapter({
    featureId: 'feature-task-plan',
    input: z.object({ name: z.string().min(1), description: z.string().default('') }),
    async run(input, ai) {
      const feature = { id: 'eval-feature', name: input.name, description: input.description, createdAt: EVAL_CLOCK.isoNow(), summary: null };
      return { tasks: parseTaskPlan((await ai(buildTaskPlanPrompt(feature, featureTasksDefaults))).text, featureTasksDefaults) };
    },
  }),
  defineAdapter({
    featureId: 'automation-check',
    input: z.object({ prompt: z.string().min(1) }),
    async run(input, ai) {
      const runner = createCheckRunner({ ai: aiInvoker(ai), shell: unusedPort, http: unusedPort, ci: unusedPort, timeoutMs: 60_000 });
      const result = await runner.run({ type: 'ai', prompt: input.prompt },
        { automationId: 'eval-automation', origin: { sessionId: null, featureId: null } });
      return { status: result.status, code: result.code, text: result.text };
    },
  }),
  defineAdapter({
    featureId: 'automation-action',
    kind: 'agentic',
    input: z.object({ type: z.enum(['metasession', 'report']), prompt: z.string().min(1) }),
    async run(input, ai) {
      const runner = createActionRunner({ ai: aiInvoker(ai), shell: unusedPort, subagents: unusedPort, timeoutMs: 60_000 });
      return runner.run({ type: input.type, prompt: input.prompt }, { automationId: 'eval-automation', origin: { sessionId: null, featureId: null } });
    },
  }),
  defineAdapter({
    featureId: 'self-heal',
    binding: 'production-template',
    input: z.object({ errorText: z.string() }),
    async run(input, ai) {
      // Mirrors the inline launch-failure diagnosis prompt in main.ts (no importable builder exists yet).
      const prompt = 'An interactive AI coding CLI session failed to start with the ' +
        'error output below. In 1-2 short sentences, state the most ' +
        'likely cause and the concrete fix (for example a missing or ' +
        'deleted working directory, the CLI not being installed, or a ' +
        'permissions problem). Be concise; do not use tools.\n\n---\n' + input.errorText;
      const diagnosis = (await ai(prompt)).text.trim();
      return { diagnosis: diagnosis.length > 0 ? diagnosis : null };
    },
  }),
  defineAdapter({
    featureId: 'repo-insights',
    binding: 'production-template',
    input: z.object({ section: z.string().min(1), repository: z.string().min(1), branch: z.string().default('main'), evidence: z.string() }),
    async run(input, ai) {
      // The production template from repo-insights config, rendered with the same placeholders as the service.
      const enrichment = repoInsightsDefaults.enrichment;
      const prompt = enrichment.promptTemplate.replaceAll('{section}', input.section).replaceAll('{repository}', input.repository)
        .replaceAll('{branch}', input.branch).replaceAll('{evidence}', input.evidence);
      return { analysis: (await ai(prompt)).text.trim().slice(0, enrichment.maxAnalysisChars) };
    },
  }),
  defineAdapter({
    featureId: 'repo-context-analysis',
    input: z.object({ tree: z.string(), files: z.array(z.object({ path: z.string(), content: z.string() })).default([]) }),
    async run(input, ai) {
      const evidence = { sourceRevision: 'eval', tree: input.tree, files: input.files, totalFileCount: input.files.length,
        omittedFileCount: 0, totalContentChars: input.files.reduce((sum, file) => sum + file.content.length, 0), largeRepository: false };
      const reply = (await ai(buildRepositoryAnalysisPrompt(evidence, repositoryContextDefaults))).text;
      return { context: normalizeRepositoryContext(reply, repositoryContextDefaults) };
    },
  }),
];
