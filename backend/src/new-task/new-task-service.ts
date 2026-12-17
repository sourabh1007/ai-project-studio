/**
 * Application service backing the New Task agent.
 *
 * The service is thin orchestration over injected ports: it persists the run,
 * drives the AI planner and implementer, isolates the change in a dedicated git
 * worktree, opens a pull request, and converts the task into a Review-Board-
 * eligible "PR task". All I/O lives behind ports so the 100% coverage gate can
 * exercise every branch without a provider, git, or GitHub.
 */

import type { Clock } from '../kernel/clock.js';
import type { EventBus } from '../kernel/event-bus.js';
import { ConflictError, NotFoundError, ValidationError } from '../kernel/error-types.js';
import { MetaAbortError, type MetaRunner } from '../meta/meta-runner.js';
import type { NewTaskConfig } from './config.js';
import { buildPlanPrompt } from './new-task-prompt.js';
import {
  buildClarifyPrompt,
  parseClarifyResponse,
  parsePlanResult,
} from './new-task-prompt.js';
import {
  buildRefinePrompt,
  parseRefineResponse,
  type RefineChatMessage,
} from '../refine-chat/refine-chat.js';
import { agentMetricsOf, type NewTaskTeam } from './new-task-team.js';
import type {
  NewTaskAgent,
  NewTaskEventMap,
  NewTaskFeaturePort,
  NewTaskGitPort,
  NewTaskImplementSink,
  NewTaskInputs,
  NewTaskPlanDocPort,
  NewTaskPrPort,
  NewTaskReviewPort,
  NewTaskRun,
  NewTaskRunRepo,
  NewTaskService,
  NewTaskWorkspaceResolver,
} from './new-task-contract.js';

/** Dependencies for {@link createNewTaskService}. */
export interface NewTaskServiceDeps {
  repo: NewTaskRunRepo;
  workspace: NewTaskWorkspaceResolver;
  git: NewTaskGitPort;
  pr: NewTaskPrPort;
  reviews: NewTaskReviewPort;
  /** Renames the task's feature to the planned title. */
  feature: NewTaskFeaturePort;
  /** Writes the plan document into the worktree so it ships on the branch. */
  planDoc: NewTaskPlanDocPort;
  config: NewTaskConfig;
  clock: Clock;
  /** The reusable "run an AI prompt" primitive. */
  ai: Pick<MetaRunner, 'runDetailed'>;
  /** The manager-led team that implements an approved plan in parallel. */
  team: NewTaskTeam;
  /** Publishes live progress so the UI can stream it over the bus too. */
  bus: Pick<EventBus<NewTaskEventMap>, 'emit'>;
}

/** Read the message from an unknown thrown value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Render the exact prompt handed to the metasession as a single, multi-line
 * activity entry so the live log opens with "here is what the agent was asked
 * to do" before the streamed reasoning/tool events arrive. The UI log renders
 * each entry with `white-space: pre-wrap`, so the embedded newlines are kept.
 */
function promptActivity(prompt: string): string {
  return `📝 Prompt sent to the agent:\n${prompt.trim()}`;
}

/** Derive a concise PR title from the problem statement. */
export function deriveTitle(problem: string): string {
  const firstLine =
    problem
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? 'New task';
  const max = 72;
  return firstLine.length <= max
    ? firstLine
    : `${firstLine.slice(0, max - 1)}…`;
}

/**
 * Azure DevOps rejects a pull-request description longer than 4000 characters,
 * so keep the composed body comfortably under that ceiling. The body is now
 * concise (problem + solution summary + a pointer to the committed plan), so it
 * rarely approaches the limit, but the final clamp guards a misbehaving summary.
 */
export const PR_BODY_MAX = 3900;

/** Repo-relative path the full plan is committed to on the branch. */
export const PLAN_DOC_PATH = 'NEWTASK-PLAN.md';

/** Longest problem excerpt kept in the concise PR description. */
const PROBLEM_EXCERPT_MAX = 600;

/** The first paragraph of `text`, trimmed and clamped to `max` characters. */
function firstParagraph(text: string, max: number): string {
  const trimmed = text.trim();
  const breakAt = trimmed.search(/\n\s*\n/);
  const paragraph = (breakAt === -1 ? trimmed : trimmed.slice(0, breakAt)).trim();
  return paragraph.length <= max
    ? paragraph
    : `${paragraph.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Compose a concise PR body: the problem (first paragraph) and the solution
 * summary only, plus a pointer to the full plan committed on the branch. The
 * exhaustive plan lives in {@link PLAN_DOC_PATH}, not the description.
 */
export function derivePrBody(run: NewTaskRun): string {
  const problem = firstParagraph(run.problem, PROBLEM_EXCERPT_MAX) || '_(none)_';
  const summary =
    (run.summary ?? '').trim() ||
    firstParagraph(run.plan ?? '', PROBLEM_EXCERPT_MAX) ||
    '_(see the attached plan)_';
  const body = [
    '## Problem',
    problem,
    '',
    '## Solution',
    summary,
    '',
    `📄 The full implementation plan is committed on this branch as \`${PLAN_DOC_PATH}\`.`,
  ].join('\n');
  return body.length <= PR_BODY_MAX ? body : `${body.slice(0, PR_BODY_MAX - 1)}…`;
}

/** The exported plan document: an H1 of the task title over the plan markdown. */
export function buildPlanDoc(run: NewTaskRun): string {
  const title = (run.title ?? '').trim() || deriveTitle(run.problem);
  return `# ${title}\n\n${(run.plan ?? '').trim()}\n`;
}

export function createNewTaskService(
  deps: NewTaskServiceDeps,
): NewTaskService {
  function touch(run: NewTaskRun, patch: Partial<NewTaskRun>): NewTaskRun {
    const next: NewTaskRun = {
      ...run,
      ...patch,
      updatedAt: deps.clock.isoNow(),
    };
    deps.repo.update(next);
    return next;
  }

  function emit(
    run: NewTaskRun,
    phase: NewTaskEventMap['new-task.activity']['phase'],
    line: string,
    agentId?: string,
  ): void {
    deps.bus.emit('new-task.activity', { runId: run.id, phase, line, agentId });
  }

  /** Build the single-agent "Planner" snapshot from a planning turn's result. */
  function plannerAgent(
    result: { sessionId: string; usage?: Parameters<typeof agentMetricsOf>[0]['usage'] },
    durationMs: number,
  ): NewTaskAgent {
    const metrics = agentMetricsOf(result as Parameters<typeof agentMetricsOf>[0]);
    return {
      id: 'planner',
      sessionIds: [result.sessionId],
      parentId: null,
      role: 'planner',
      title: 'Planner',
      files: [],
      status: 'done',
      startedAt: null,
      durationMs,
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      credits: metrics.credits,
    };
  }

  function requireRun(attachmentId: string): NewTaskRun {
    const run = deps.repo.get(attachmentId);
    if (!run) {
      throw new NotFoundError(`No New Task run for attachment: ${attachmentId}`);
    }
    return run;
  }

  function requireEditable(run: NewTaskRun): void {
    if (run.status === 'planning' || run.status === 'implementing') {
      throw new ConflictError('Wait for the active task to finish before editing it.');
    }
  }

  const service: NewTaskService = {
    get(attachmentId) {
      return deps.repo.get(attachmentId);
    },

    reset(attachmentId) {
      const run = deps.repo.get(attachmentId);
      if (!run) {
        return null;
      }
      if (run.status === 'pr-created') {
        // A shipped task has an open PR; there is nothing to cancel or reset.
        return run;
      }
      return touch(run, {
        status: 'draft',
        plan: null,
        planLog: [],
        title: null,
        summary: null,
        error: null,
      });
    },

    async fileDiff(attachmentId, path) {
      const run = requireRun(attachmentId);
      const cleanPath = path.trim();
      if (cleanPath.length === 0) {
        throw new ValidationError('A file path is required.');
      }
      if (!run.branch) {
        throw new ValidationError(
          'This task has no branch yet, so there is no diff to show.',
        );
      }
      const workspace = deps.workspace.resolve(run.featureId);
      const worktreePath = deps.git.worktreePathFor(
        workspace.repoLocalPath,
        run.id,
      );
      return deps.git.fileDiff({
        worktreePath,
        baseBranch: workspace.baseBranch,
        path: cleanPath,
      });
    },

    saveInputs(attachmentId, featureId, inputs: NewTaskInputs) {
      const problem = inputs.problem.trim();
      if (problem.length === 0) {
        throw new ValidationError('A problem statement is required.');
      }
      const context = inputs.context.trim();
      const existing = deps.repo.get(attachmentId);
      if (existing && existing.status === 'pr-created') {
        throw new ValidationError(
          'This task already has an open pull request; start a new task to solve another problem.',
        );
      }
      const now = deps.clock.isoNow();
      if (existing) {
        requireEditable(existing);
        // Re-editing resets the plan and any prior failure back to a draft.
        return touch(existing, {
          featureId,
          problem,
          context,
          plan: null,
          planLog: [],
          title: null,
          summary: null,
          status: 'draft',
          error: null,
        });
      }
      const run: NewTaskRun = {
        id: attachmentId,
        featureId,
        problem,
        context,
        plan: null,
        status: 'draft',
        branch: null,
        prNumber: null,
        prUrl: null,
        reviewFeatureId: null,
        error: null,
        agents: [],
        planLog: [],
        title: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };
      deps.repo.create(run);
      return run;
    },

    async clarify(featureId, inputs: NewTaskInputs, signal) {
      const problem = inputs.problem.trim();
      if (problem.length === 0) {
        throw new ValidationError('A problem statement is required.');
      }
      const context = inputs.context.trim();
      const workspace = deps.workspace.resolve(featureId);
      const prompt = buildClarifyPrompt(deps.config.clarifyPromptTemplate, {
        problem,
        context,
      });
      const result = await deps.ai.runDetailed({
        featureId,
        prompt,
        cwd: workspace.repoLocalPath,
        scope: 'internal',
        model: 'auto',
        label: 'New task · Clarify',
        timeoutMs: deps.config.planTimeoutMs,
        signal,
      });
      return parseClarifyResponse(result.text, problem);
    },

    async refine(attachmentId, history: RefineChatMessage[], message, signal) {
      const run = requireRun(attachmentId);
      requireEditable(run);
      const snapshot = JSON.stringify(run);
      const text = message.trim();
      if (text.length === 0) {
        throw new ValidationError('A message is required.');
      }
      const workspace = deps.workspace.resolve(run.featureId);
      const prompt = buildRefinePrompt(deps.config.refinePromptTemplate, {
        artifactLabel: 'implementation plan',
        featureContext: `Problem:\n${run.problem}\n\nContext:\n${run.context}`,
        artifact: run.plan ?? '',
        revisedHint:
          'When you change the plan, set "revised" to the COMPLETE new plan as ' +
          'a markdown string (not a diff). Otherwise set "revised" to null.',
        messages: history,
        message: text,
      });
      const result = await deps.ai.runDetailed({
        featureId: run.featureId,
        correlation: { runId: run.id, attachmentId: run.id, agentId: 'new-task' },
        prompt,
        cwd: workspace.repoLocalPath,
        scope: 'internal',
        model: 'auto',
        label: 'New task · Refine',
        timeoutMs: deps.config.planTimeoutMs,
        signal,
      });
      if (JSON.stringify(requireRun(attachmentId)) !== snapshot) {
        throw new ConflictError('The task changed while refining. Review the current plan and try again.');
      }
      const parsed = parseRefineResponse(result.text);
      const proposal =
        typeof parsed.revised === 'string' && parsed.revised.trim().length > 0
          ? parsed.revised.trim()
          : null;
      // Do NOT persist the revision here: the user reviews the proposal and
      // accepts it via applyRefinedPlan. The run is returned unchanged.
      return { reply: parsed.reply, run, proposal };
    },

    applyRefinedPlan(attachmentId, plan) {
      const run = requireRun(attachmentId);
      requireEditable(run);
      if (run.status === 'pr-created') {
        throw new ValidationError(
          'This task already has an open pull request; its plan is frozen.',
        );
      }
      const text = plan.trim();
      if (text.length === 0) {
        throw new ValidationError('A non-empty plan is required.');
      }
      return touch(run, { plan: text });
    },

    async adoptPlan(attachmentId, featureId, input) {
      const planText = input.plan.trim();
      if (planText.length === 0) throw new ValidationError('A non-empty plan is required.');
      let run = service.saveInputs(attachmentId, featureId, { problem: input.problem, context: input.context ?? '' });
      const workspace = deps.workspace.resolve(run.featureId);
      const worktree = await deps.git.prepareWorktree({
        repoLocalPath: workspace.repoLocalPath,
        baseBranch: input.baseBranch?.trim() || workspace.baseBranch,
        runId: run.id,
        name: run.problem,
        previousBranch: run.branch ?? undefined,
        resume: false,
      });
      const title = input.title?.trim() || deriveTitle(run.problem);
      deps.feature.rename(run.featureId, title);
      run = touch(run, {
        branch: worktree.branch,
        plan: planText,
        title,
        summary: input.summary?.trim() || null,
        status: 'planned',
        planLog: ['🗣️ Plan agreed in the planning console and adopted without a separate planning turn.'],
      });
      return run;
    },

    async plan(attachmentId, signal, sink, options) {
      let run = requireRun(attachmentId);
      if (run.status === 'pr-created') {
        throw new ValidationError(
          'This task already has an open pull request.',
        );
      }
      const workspace = deps.workspace.resolve(run.featureId);
      const baseBranch = options?.baseBranch?.trim() || workspace.baseBranch;
      const resume = run.status === 'failed';
      run = touch(run, { status: 'planning', error: null });
      try {
        const planPrompt = buildPlanPrompt(deps.config.planPromptTemplate, {
          problem: run.problem,
          context: run.context,
          suggestion: options?.suggestion,
        });
        // Open the live log with the exact prompt and a worktree-prep notice
        // *before* the (potentially slow) git fetch/worktree add, so the panel
        // is never blank while git prepares the isolated checkout.
        sink?.activity({ phase: 'planning', line: promptActivity(planPrompt) });
        sink?.activity({
          phase: 'planning',
          line: `🌱 Preparing an isolated worktree from ${baseBranch}…`,
        });
        const worktree = await deps.git.prepareWorktree({
          repoLocalPath: workspace.repoLocalPath,
          baseBranch,
          runId: run.id,
          name: run.problem,
          previousBranch: run.branch ?? undefined,
          resume,
        });
        run = touch(run, { branch: worktree.branch });
        sink?.activity({
          phase: 'planning',
          line: `🌿 Working on branch ${worktree.branch}.`,
        });
        const plannerStartedMs = deps.clock.now().getTime();
        // Capture the planner's analysis trail so a revisited planned run can
        // replay how the plan was reached (the live log is otherwise lost once
        // the run settles).
        const planLog: string[] = [];
        const result = await deps.ai.runDetailed({
          featureId: run.featureId,
          correlation: { runId: run.id, attachmentId: run.id, agentId: 'new-task' },
          prompt: planPrompt,
          cwd: worktree.worktreePath,
          scope: 'internal',
          // Pin the auto model so the warm-route policy keeps this turn eligible
          // for a warm metasession regardless of the user's configured meta
          // model. Warm sessions run the provider's default model anyway, and
          // pinning a specific model here would cold-spawn a process per turn
          // (leaving the warm pool idle), which is exactly the stall this path
          // must avoid.
          model: 'auto',
          label: 'New task',
          timeoutMs: deps.config.planTimeoutMs,
          signal,
          onActivity: (line) => {
            planLog.push(line);
            emit(run, 'planning', line, 'planner');
            sink?.activity({ phase: 'planning', line, agentId: 'planner' });
          },
        });
        const planner = plannerAgent(
          result,
          deps.clock.now().getTime() - plannerStartedMs,
        );
        sink?.agent?.(planner);
        // Lift the concise title + solution summary out of the plan and rename
        // the task's feature so the workspace reflects the work, not the
        // placeholder it was created with.
        const parsed = parsePlanResult(result.text);
        const title = parsed.title ?? deriveTitle(run.problem);
        deps.feature.rename(run.featureId, title);
        const planned = touch(run, {
          plan: parsed.plan,
          title,
          summary: parsed.summary,
          status: 'planned',
          agents: [planner],
          planLog,
        });
        sink?.done(planned);
        return planned;
      } catch (error) {
        if (signal?.aborted) {
          // The user cancelled: the cancel endpoint resets the run to a clean
          // draft, so don't clobber that with a failure state here.
          sink?.failed('Planning was cancelled.');
          return run;
        }
        const message = errorMessage(error);
        const failed = touch(run, { status: 'failed', error: message });
        if (sink) {
          sink.failed(message);
          return failed;
        }
        throw error;
      }
    },

    async implement(
      attachmentId,
      sink: NewTaskImplementSink,
      signal,
    ) {
      let run = requireRun(attachmentId);
      if (run.status === 'pr-created') {
        sink.failed('This task already has an open pull request.');
        return;
      }
      if (
        (run.status !== 'planned' &&
          run.status !== 'implementing' &&
          run.status !== 'failed') ||
        !run.plan ||
        !run.branch
      ) {
        sink.failed('Approve a plan before implementing.');
        return;
      }
      const workspace = deps.workspace.resolve(run.featureId);
      const branch = run.branch;
      const plan = run.plan;
      const worktreePath = deps.git.worktreePathFor(
        workspace.repoLocalPath,
        run.id,
      );
      run = touch(run, { status: 'implementing', error: null });
      try {
        sink.activity({
          phase: 'implementing',
          line: '👥 Assembling a team of agents to implement the plan…',
        });
        const team = await deps.team.implement({
          correlation: { runId: run.id, attachmentId: run.id, agentId: 'new-task' },
          featureId: run.featureId,
          worktreePath,
          problem: run.problem,
          context: run.context,
          plan,
          signal,
          sink: {
            activity: (activity) => {
              sink.activity(activity);
              emit(run, activity.phase, activity.line, activity.agentId);
            },
            agent: (agent) => sink.agent?.(agent),
          },
        });
        // Keep the planner snapshot(s) from the planning pass so the summary can
        // still show planning time/credits alongside the implementation team.
        const planners = run.agents.filter((agent) => agent.role === 'planner');
        run = touch(run, { agents: [...planners, ...team.agents] });
        const committed = await deps.git.commitAll({
          worktreePath,
          message: deriveTitle(run.problem),
        });
        // A prior attempt may have committed (and even pushed) the branch before
        // failing at the pull-request step; on a re-run the worktree is clean, so
        // fall back to whatever the branch already changed against its base rather
        // than reporting "no changes".
        const shipped = committed.committed
          ? committed.files
          : await deps.git.changedFilesAgainst({
              worktreePath,
              baseBranch: workspace.baseBranch,
            });
        if (!committed.committed && shipped.length === 0) {
          throw new ValidationError(
            'The implementation made no file changes, so there is nothing to open a pull request for.',
          );
        }
        // Attach the full plan to the branch as a committed .md so it ships with
        // the pull request (the description only carries a concise summary). This
        // is a separate commit made AFTER the empty-change guard so the plan doc
        // never masks an implementation that changed nothing.
        await deps.planDoc.write({
          worktreePath,
          path: PLAN_DOC_PATH,
          content: buildPlanDoc(run),
        });
        await deps.git.commitAll({
          worktreePath,
          message: `Add implementation plan (${PLAN_DOC_PATH})`,
        });
        sink.activity({ phase: 'creating-pr', line: 'Pushing the branch…' });
        await deps.git.pushBranch({ worktreePath, branch });
        sink.activity({ phase: 'creating-pr', line: 'Opening the pull request…' });
        const pull = await deps.pr.create({
          repoId: workspace.repoId,
          worktreePath,
          branch,
          baseBranch: workspace.baseBranch,
          title: run.title?.trim() || deriveTitle(run.problem),
          body: derivePrBody(run),
        });
        const reviewFeatureId = await deps.reviews.makeEligible({
          repoId: workspace.repoId,
          prNumber: pull.number,
          featureId: run.featureId,
        });
        run = touch(run, {
          status: 'pr-created',
          prNumber: pull.number,
          prUrl: pull.url,
          reviewFeatureId,
        });
        emit(run, 'done', `Opened pull request #${pull.number}.`);
        sink.activity({
          phase: 'done',
          line: `Opened pull request #${pull.number}.`,
        });
        sink.done(run, shipped);
      } catch (error) {
        if (signal?.aborted) {
          // The user cancelled: the cancel endpoint resets the run to a clean
          // draft, so don't clobber that with a failure state here.
          sink.failed('Implementation was cancelled.');
          return;
        }
        const message =
          error instanceof MetaAbortError
            ? 'The implementation was cancelled.'
            : errorMessage(error);
        touch(run, { status: 'failed', error: message });
        sink.failed(message);
      }
    },
  };
  return service;
}
