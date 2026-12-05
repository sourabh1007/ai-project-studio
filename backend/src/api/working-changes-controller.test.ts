import { describe, expect, it, vi } from 'vitest';
import { createWorkingChangesRoutes } from './working-changes-controller.js';
import type { HttpRequest, Route } from './http-contract.js';
import type { WorkingChangesService } from '../working-changes/working-changes-contract.js';

function setup() {
  const mocks = {
    list: vi.fn(async () => ({ files: [] })),
    diff: vi.fn(async () => ({ path: 'a' })),
    hunk: vi.fn(async () => ({ diff: {}, undo: null })),
    file: vi.fn(async () => ({ diff: {}, undo: null })),
    files: vi.fn(async () => ({ undo: null })),
    undo: vi.fn(async () => ({ restored: ['a'] })),
    commit: vi.fn(async () => ({ commit: 'abc', files: 1 })),
    preview: vi.fn(async () => ({ files: [], commits: [] })),
    previewDiff: vi.fn(async () => ({ path: 'a', hunks: [] })),
    previewContent: vi.fn(async () => ({ path: 'a.md', exists: true, tooLarge: false, content: '# a', encoding: 'utf8' })),
    sessionFiles: vi.fn(async () => ({ cwd: 'C:/r', files: [] })),
    sessionFileContent: vi.fn(async () => ({ path: 'C:/x/deck.html', exists: true, tooLarge: false, content: '', encoding: 'utf8' })),
  };
  const service = mocks;
  const routes = createWorkingChangesRoutes({ workingChanges: mocks as unknown as WorkingChangesService });
  const call = (method: string, path: string, req: Partial<HttpRequest>) => {
    const route = routes.find((item: Route) => item.method === method && item.path === path)!;
    return route.handler({ params: { sessionId: 's1' }, query: {}, body: undefined, ...req });
  };
  return { service, call };
}

describe('working-changes routes', () => {
  it('lists changes, scanning untracked files only when asked', async () => {
    const { service, call } = setup();
    expect(await call('get', '/sessions/:sessionId/changes', {})).toEqual({ status: 200, body: { files: [] } });
    await call('get', '/sessions/:sessionId/changes', { query: { untracked: 'all' } });
    expect(service.list.mock.calls).toEqual([['s1', { scanUntracked: false }], ['s1', { scanUntracked: true }]]);
  });

  it('reads one file diff and coerces a missing path', async () => {
    const { service, call } = setup();
    await call('get', '/sessions/:sessionId/changes/diff', { query: { path: 'a.ts' } });
    await call('get', '/sessions/:sessionId/changes/diff', {});
    expect(service.diff.mock.calls).toEqual([['s1', 'a.ts'], ['s1', '']]);
  });

  it('reads the pull request preview and one file against the target branch', async () => {
    const { service, call } = setup();
    expect(await call('get', '/sessions/:sessionId/changes/preview', {})).toEqual({ status: 200, body: { files: [], commits: [] } });
    await call('get', '/sessions/:sessionId/changes/preview/diff', { query: { path: 'a.ts' } });
    expect(service.preview).toHaveBeenCalledWith('s1');
    expect(service.previewDiff).toHaveBeenCalledWith('s1', 'a.ts');
    await call('get', '/sessions/:sessionId/changes/preview/content', { query: { path: 'a.md' } });
    expect(service.previewContent).toHaveBeenCalledWith('s1', 'a.md');
    await call('get', '/sessions/:sessionId/changes/session-files', {});
    expect(service.sessionFiles).toHaveBeenCalledWith('s1');
    await call('get', '/sessions/:sessionId/changes/session-files/content', { query: { path: 'C:/x/deck.html' } });
    expect(service.sessionFileContent).toHaveBeenCalledWith('s1', 'C:/x/deck.html');
  });

  it('forwards hunk, file, bulk, undo and commit actions', async () => {
    const { service, call } = setup();
    await call('post', '/sessions/:sessionId/changes/hunk', { body: { path: 'a', hunkId: 'h', token: 't', action: 'stage' } });
    expect(service.hunk).toHaveBeenCalledWith('s1', { path: 'a', hunkId: 'h', token: 't', action: 'stage' });
    await call('post', '/sessions/:sessionId/changes/file', { body: { path: 'a', token: 't', action: 'revert' } });
    await call('post', '/sessions/:sessionId/changes/file', { body: { path: 'a', token: 7, action: 'stage' } });
    expect(service.file.mock.calls).toEqual([
      ['s1', { path: 'a', token: 't', action: 'revert' }],
      ['s1', { path: 'a', token: undefined, action: 'stage' }],
    ]);
    await call('post', '/sessions/:sessionId/changes/files', { body: { paths: ['a', 3, 'b'], action: 'stage' } });
    await call('post', '/sessions/:sessionId/changes/files', { body: { paths: 'a', action: 'revert' } });
    expect(service.files.mock.calls).toEqual([['s1', { paths: ['a', 'b'], action: 'stage' }], ['s1', { paths: [], action: 'revert' }]]);
    expect(await call('post', '/sessions/:sessionId/changes/undo', { body: { undoId: 'u1' } })).toEqual({ status: 200, body: { restored: ['a'] } });
    expect(await call('post', '/sessions/:sessionId/changes/commit', { body: { message: 'm' } })).toEqual({ status: 200, body: { commit: 'abc', files: 1 } });
    expect(service.commit).toHaveBeenCalledWith('s1', { message: 'm' });
  });

  it('rejects requests without a JSON object body', async () => {
    const { call } = setup();
    for (const body of [undefined, null, [], 'x']) {
      await expect(call('post', '/sessions/:sessionId/changes/commit', { body })).rejects.toThrow(/JSON body/);
    }
  });
});
