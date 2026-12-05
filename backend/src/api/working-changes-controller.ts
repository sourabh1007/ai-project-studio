import { ValidationError } from '../kernel/error-types.js';
import type { FileAction, HunkAction, WorkingChangesService } from '../working-changes/working-changes-contract.js';
import type { Route } from './http-contract.js';

export interface WorkingChangesControllerDeps {
  workingChanges: WorkingChangesService;
}

function body(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ValidationError('A JSON body is required.');
  return raw as Record<string, unknown>;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Review a session's uncommitted changes: list, diff, accept/revert hunks or files, undo, commit. */
export function createWorkingChangesRoutes(deps: WorkingChangesControllerDeps): Route[] {
  const service = deps.workingChanges;
  return [
    {
      method: 'get',
      path: '/sessions/:sessionId/changes',
      handler: async (req) => ({
        status: 200,
        body: await service.list(req.params.sessionId, { scanUntracked: req.query.untracked === 'all' }),
      }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/changes/diff',
      handler: async (req) => ({ status: 200, body: await service.diff(req.params.sessionId, text(req.query.path)) }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/changes/preview',
      handler: async (req) => ({ status: 200, body: await service.preview(req.params.sessionId) }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/changes/preview/diff',
      handler: async (req) => ({ status: 200, body: await service.previewDiff(req.params.sessionId, text(req.query.path)) }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/changes/preview/content',
      handler: async (req) => ({ status: 200, body: await service.previewContent(req.params.sessionId, text(req.query.path)) }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/changes/session-files',
      handler: async (req) => ({ status: 200, body: await service.sessionFiles(req.params.sessionId) }),
    },
    {
      method: 'get',
      path: '/sessions/:sessionId/changes/session-files/content',
      handler: async (req) => ({ status: 200, body: await service.sessionFileContent(req.params.sessionId, text(req.query.path)) }),
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/changes/hunk',
      handler: async (req) => {
        const input = body(req.body);
        return {
          status: 200,
          body: await service.hunk(req.params.sessionId, {
            path: text(input.path),
            hunkId: text(input.hunkId),
            token: text(input.token),
            action: text(input.action) as HunkAction,
          }),
        };
      },
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/changes/file',
      handler: async (req) => {
        const input = body(req.body);
        return {
          status: 200,
          body: await service.file(req.params.sessionId, {
            path: text(input.path),
            token: typeof input.token === 'string' ? input.token : undefined,
            action: text(input.action) as FileAction,
          }),
        };
      },
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/changes/files',
      handler: async (req) => {
        const input = body(req.body);
        const paths = Array.isArray(input.paths) ? input.paths.filter((path): path is string => typeof path === 'string') : [];
        return {
          status: 200,
          body: await service.files(req.params.sessionId, { paths, action: text(input.action) as 'stage' | 'revert' }),
        };
      },
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/changes/undo',
      handler: async (req) => ({ status: 200, body: await service.undo(req.params.sessionId, text(body(req.body).undoId)) }),
    },
    {
      method: 'post',
      path: '/sessions/:sessionId/changes/commit',
      handler: async (req) => ({ status: 200, body: await service.commit(req.params.sessionId, { message: text(body(req.body).message) }) }),
    },
  ];
}
