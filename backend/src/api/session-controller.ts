import { z } from 'zod';
import type { Logger } from '../kernel/logger.js';
import type { SessionLauncher } from '../session/session-launcher.js';
import type { SessionRepo } from '../session/session-repo-port.js';
import type { WorkspaceAdmin } from '../workspace/workspace-admin-service.js';
import type { Route } from './http-contract.js';
import { parseInput } from './request-validation.js';
import type { Session } from '../session/session-contract.js';
import {
  PromptHistoryUnavailableError,
  type PromptHistoryReader,
} from '../copilot-history/copilot-history-contract.js';
import type { FeatureEnvironment } from '../feature/feature-environment.js';

const startSessionSchema = z.object({
  providerId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  prompt: z.string().min(1),
  kind: z.enum(['dev', 'meta']).optional(),
  cwd: z.string().min(1).optional(),
  taskCheckoutId: z.string().min(1).optional(),
});

const relaunchSessionSchema = z.object({ taskCheckoutId: z.string().min(1).optional() });

const renameSessionSchema = z.object({
  name: z.string().max(120).nullable(),
});

export interface SessionControllerDeps {
  launcher: SessionLauncher;
  sessions: SessionRepo;
  admin: WorkspaceAdmin;
  history?: PromptHistoryReader;
  logger: Logger;
  /**
   * Resolves the feature-level working directory the very first (headless) run
   * of a session starts in — the PR worktree for PR-review features, otherwise
   * the repo checkout. New interactive sessions also share these checkouts;
   * previously recorded session copies are retained by `resolveSessionLaunchCwd`.
   */
  resolveCwd?: (featureId: string, taskCheckoutId?: string) => string | undefined;
  /**
   * Resolves the full working directory + branch a feature's sessions run in,
   * so the UI can show — and get consent for — the branch a cross-feature move
   * would switch a session to.
   */
  resolveEnvironment: (featureId: string) => Promise<FeatureEnvironment>;
  /**
   * Relaunches a session's live terminal in its feature's current working
   * directory. Called after a consented cross-feature move so the running CLI
   * comes up on the new branch. No-op when the session has no live terminal.
   */
  relaunchSession: (session: Session, taskCheckoutId?: string) => Promise<void>;
}

function includeInternal(query: string | undefined): boolean {
  return query === 'true' || query === '1';
}

function firstNonEmpty(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return null;
}

function enrichWorkTitles(
  sessions: Session[],
  history: Pick<PromptHistoryReader, 'read'> | undefined,
): Session[] {
  if (!history || sessions.length === 0) {
    return sessions;
  }
  // Internal (Review Board) metasessions are titled by their kind, and their
  // first message is the whole PR diff, so never read their history here.
  const titled = sessions.filter((session) => session.scope !== 'internal');
  if (titled.length === 0) {
    return sessions;
  }
  const historyById = new Map(
    history.read(titled.map((session) => session.id)).map((item) => [
      item.sessionId,
      item,
    ]),
  );
  return sessions.map((session) => {
    const item = historyById.get(session.id);
    const workTitle = firstNonEmpty(item?.firstUserMessage, item?.summary);
    return workTitle ? { ...session, workTitle } : session;
  });
}

/** Routes for starting sessions and reading them back. */
export function createSessionRoutes(deps: SessionControllerDeps): Route[] {
  return [
    {
      method: 'post',
      path: '/features/:featureId/sessions',
      handler: async (req) => {
        const { taskCheckoutId, ...input } = parseInput(startSessionSchema, req.body);
        const pinnedCwd = deps.resolveCwd?.(req.params.featureId, taskCheckoutId);
        const launched = await deps.launcher.start({
          featureId: req.params.featureId,
          ...input,
          prompt: input.prompt,
          cwd: pinnedCwd ?? input.cwd,
          signal: req.signal,
        });
        launched.completion.catch((error) =>
          deps.logger.error('Session run failed', error),
        );
        // `session.started` persists the row synchronously during `start()`, so
        // re-read it to return the database-assigned creation ordinal (`seq`).
        // The in-memory `launched.session` lacks `seq`, which would push the UI
        // onto a positional tab label that disagrees with the explorer row.
        return {
          status: 202,
          body: deps.sessions.get(launched.session.id) ?? launched.session,
        };
      },
    },
    {
      method: 'get',
      path: '/features/:featureId/sessions',
      handler: (req) => {
        const sessions = includeInternal(req.query.includeInternal)
          ? deps.sessions.listByFeatureAll(req.params.featureId)
          : deps.sessions.listByFeature(req.params.featureId);
        return {
          status: 200,
          body: enrichWorkTitles(sessions, deps.history),
        };
      },
    },
    {
      method: 'get',
      path: '/sessions/:id',
      handler: (req) => {
        const session = deps.sessions.get(req.params.id);
        if (!session) {
          return { status: 404, body: { error: { kind: 'not_found', message: 'Unknown session' } } };
        }
        return { status: 200, body: session };
      },
    },
    {
      method: 'get',
      path: '/sessions/:id/prompts',
      handler: async (req) => {
        const session = deps.sessions.get(req.params.id);
        if (!session) {
          return { status: 404, body: { error: { kind: 'not_found', message: 'Unknown session' } } };
        }
        // An unreadable history is an error, never an empty success, so clients
        // keep what they already show and retry instead of wiping it.
        if (!deps.history) {
          return { status: 503, body: { error: { kind: 'unavailable', message: 'Prompt history is not available.' } } };
        }
        try {
          return { status: 200, body: await deps.history.prompts(req.params.id) };
        } catch (error) {
          if (error instanceof PromptHistoryUnavailableError) {
            return { status: 503, body: { error: { kind: 'unavailable', message: error.message } } };
          }
          throw error;
        }
      },
    },
    {
      method: 'put',
      path: '/sessions/:id',
      handler: (req) => {
        const input = parseInput(renameSessionSchema, req.body);
        const session = deps.admin.renameSession(req.params.id, input.name);
        return { status: 200, body: session };
      },
    },
    {
      method: 'get',
      path: '/features/:featureId/environment',
      handler: async (req) => ({
        status: 200,
        body: await deps.resolveEnvironment(req.params.featureId),
      }),
    },
    {
      method: 'post',
      path: '/sessions/:id/relaunch',
      handler: async (req) => {
        const input = parseInput(relaunchSessionSchema, req.body ?? {});
        const session = deps.sessions.get(req.params.id);
        if (!session) {
          return { status: 404, body: { error: { kind: 'not_found', message: 'Unknown session' } } };
        }
        await deps.relaunchSession(session, input.taskCheckoutId);
        return { status: 200, body: session };
      },
    },
    {
      method: 'delete',
      path: '/sessions/:id',
      handler: async (req) => {
        await deps.admin.deleteSession(req.params.id);
        return { status: 200, body: { id: req.params.id } };
      },
    },
  ];
}
