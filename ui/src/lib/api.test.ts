import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, inLongRequestLane, isSlowRead, LONG_REQUEST_METHODS, USAGE_EVENTS_PAGE_SIZE, type FetchLike } from './api.js';
import { MAX_PARALLEL_META_TURNS, MAX_PARALLEL_READS, MAX_PARALLEL_SLOW_READS } from './meta-concurrency.js';
import type { RequestLane } from './request-lane.js';

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function mockFetch(response: Response): { fetchImpl: FetchLike; calls: Array<[string, RequestInit | undefined]> } {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push([input, init]);
    return response;
  };
  return { fetchImpl, calls };
}

describe('createApiClient', () => {
  it('never lets a read issued after a write join a read that started before it', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const api = createApiClient({ fetchImpl });
    const before = api.getGithubStatus();
    await api.backgroundJobAction('system/maintenance', 'pause');
    const after = api.getGithubStatus();
    await Promise.all([before, after]);
    expect(calls.filter(([url]) => url === '/api/github/status')).toHaveLength(2);
  });
  it('shares one in-flight plain read between identical callers, then fetches afresh', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const api = createApiClient({ fetchImpl });
    const [first, second] = await Promise.all([api.getGithubStatus(), api.getGithubStatus()]);
    expect(calls).toHaveLength(1);
    expect(second).toBe(first);
    await api.getGithubStatus();
    expect(calls).toHaveLength(2);
  });
  it('sends at most the read-lane limit of reads at once and starts each timeout when it is sent', async () => {
    vi.useFakeTimers();
    try {
      const pending: Array<() => void> = [];
      let started = 0;
      const fetchImpl: FetchLike = (_input, init) => new Promise((resolve, reject) => {
        started += 1;
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        pending.push(() => resolve(jsonResponse([])));
      });
      const api = createApiClient({ fetchImpl, getTimeoutMs: 1_000 });
      const reads = ['a', 'b', 'c', 'd', 'e'].map((id) => api.listGroups(id));
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toBe(MAX_PARALLEL_READS);
      await vi.advanceTimersByTimeAsync(900);
      for (const finish of pending.splice(0)) finish();
      await vi.advanceTimersByTimeAsync(900);
      // The queued reads were sent only now, so 900 ms in they have not timed out.
      expect(started).toBe(5);
      for (const finish of pending.splice(0)) finish();
      await expect(Promise.all(reads)).resolves.toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps a burst of slow status reads in their own lane so interactive reads are sent at once', async () => {
    const pending: Array<() => void> = [];
    const sent: string[] = [];
    const fetchImpl: FetchLike = (input) => new Promise((resolve) => {
      sent.push(input);
      pending.push(() => resolve(jsonResponse([])));
    });
    const api = createApiClient({ fetchImpl });
    const slow = [
      api.getSystemHealth(), api.getAgencyStatus(), api.getGithubStatus(),
      api.getWorkingChanges('s1'), api.getMetaUsage(),
    ];
    const interactive = ['a', 'b', 'c'].map((id) => api.listGroups(id));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent.filter((url) => url.includes('/groups'))).toHaveLength(3);
    expect(sent.filter((url) => !url.includes('/groups'))).toHaveLength(MAX_PARALLEL_SLOW_READS);
    while (pending.length) {
      for (const finish of pending.splice(0)) finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await expect(Promise.all([...slow, ...interactive])).resolves.toHaveLength(8);
    expect(sent).toHaveLength(8);
  });
  it('classifies only status and inspection reads as slow', () => {
    expect(isSlowRead('/providers/bootstrap')).toBe(true);
    expect(isSlowRead('/azure-devops/status?url=x')).toBe(true);
    expect(isSlowRead('/mcp/providers/copilot/servers/one/tools')).toBe(true);
    expect(isSlowRead('/sessions/s/changes?untracked=all')).toBe(true);
    expect(isSlowRead('/sessions/s/changes/preview')).toBe(true);
    expect(isSlowRead('/repos/r/insights?refresh=true')).toBe(true);
    expect(isSlowRead('/sessions/s/changes/diff?path=a')).toBe(false);
    expect(isSlowRead('/providers')).toBe(false);
    expect(isSlowRead('/features/f/groups')).toBe(false);
  });  it('reads live job status with cancellation, sends only explicit actions, and encodes review console feature IDs', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ measuredAt: 1, jobs: [] }));
    const api = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    await api.getBackgroundJobs(signal);
    await api.backgroundJobAction('system/maintenance', 'pause');
    await api.getReviewConsoleContext('feature/one');
    expect(calls[0]).toEqual(['/api/background-jobs', expect.objectContaining({ signal })]);
    expect(calls[1][0]).toBe('/api/background-jobs/system%2Fmaintenance');
    expect(calls[1][1]).toMatchObject({ method: 'POST', body: '{"action":"pause"}' });
    expect(calls[2][0]).toBe('/api/features/feature%2Fone/review-board/console-context');
  });
  it('encodes day-session paging without fetching unbounded workspace events', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ items: [], nextCursor: null }));
    const api = createApiClient({ fetchImpl });
    await api.listUsageSessions({ day: '2026-01-01', after: 'one/two', limit: '100' });
    expect(calls[0][0]).toBe('/api/usage/sessions?day=2026-01-01&after=one%2Ftwo&limit=100');
    expect(calls[0][1]?.method).toBeUndefined();
  });
  it('encodes prompt attribution filters and preserves cancellation on read-only usage requests', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ events: [], limited: false, maxEvents: 100 }));
    const api = createApiClient({ fetchImpl });
    const controller = new AbortController();
    await api.getPromptUsage({ from: 'start', to: 'end', promptRef: 'one/two' }, controller.signal);
    await api.getPromptUsage({ from: 'start', to: 'end' });
    expect(calls[0][0]).toBe('/api/prompt-usage?from=start&to=end&promptRef=one%2Ftwo');
    expect(calls[0][1]?.method).toBeUndefined();
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
    expect(calls[1][0]).toBe('/api/prompt-usage?from=start&to=end');
  });
  it('loads tracking status and task evidence and persists pause without triggering analysis', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ enabled: true }));
    const client = createApiClient({ fetchImpl });
    await client.plannerTrackingStatus();
    await client.setPlannerTracking(false);
    await client.plannerTaskEvidence('task');
    expect(calls[0][0]).toBe('/api/planner/tracking');
    expect(calls[1][1]).toMatchObject({ method: 'PUT', body: '{"enabled":false}' });
    expect(calls[2][0]).toBe('/api/planner/tasks/task/evidence');
  });
  it('reads meeting status, lists and stats, and opts in or syncs explicitly', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ enabled: true }));
    const client = createApiClient({ fetchImpl });
    await client.meetingsStatus();
    await client.setMeetingsEnabled(true);
    await client.syncMeetings();
    await client.listMeetings('2026-12-01', '2026-12-08');
    await client.meetingStats('2026-12-01', '2027-01-01', 'week');
    expect(calls.map((call) => [call[0], call[1]?.method])).toEqual([
      ['/api/meetings/status', undefined], ['/api/meetings/status', 'PUT'], ['/api/meetings/sync', 'POST'],
      ['/api/meetings?from=2026-12-01&to=2026-12-08', undefined],
      ['/api/meetings/stats?from=2026-12-01&to=2027-01-01&granularity=week', undefined],
    ]);
  });
  it('explicitly loads business context through an encoded cancellable POST', async () => {
    const result = { featureId: 'one/two' };
    const { fetchImpl, calls } = mockFetch(jsonResponse(result));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    expect(await client.loadReviewBoardContext('one/two', controller.signal)).toBe(result);
    expect(calls[0][0]).toBe('/api/features/one%2Ftwo/review-board/context');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe('{}');
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
  });
  it('reads repository skill inventory without starting analysis and preserves request cancellation', async () => {
    const result = { repoId: 'repo', repository: null, targetBranch: 'main', skills: [], warnings: [] };
    const { fetchImpl, calls } = mockFetch(jsonResponse(result));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    expect(await client.getReviewBoardSkills('one/two', controller.signal)).toBe(result);
    expect(calls[0][0]).toBe('/api/features/one%2Ftwo/review-board/skills');
    expect(calls[0][1]?.signal?.aborted).toBe(false);
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
    expect(calls[0][1]?.method).toBeUndefined();
  });
  it('encodes bounded UTC usage windows and provider-scoped observed tool history', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ items: [], limited: false }));
    const client = createApiClient({ fetchImpl });
    const window = { from: '2026-01-01', to: '2026-02-01' };
    await client.getUsageRollup('day', window);
    await client.getIdeUsageRollup('day', window);
    await client.getMcpHistory({ provider: 'copilot', server: 'a/b', scope: 'feature',
      from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z', featureId: 'one/two' });
    expect(calls[0][0]).toBe('/api/usage/rollup?granularity=day&from=2026-01-01&to=2026-02-01');
    expect(calls[1][0]).toBe('/api/usage/ide/rollup?granularity=day&from=2026-01-01&to=2026-02-01');
    expect(calls[2][0]).toContain('/api/mcp-usage/history?provider=copilot&server=a%2Fb&scope=feature');
    expect(calls[2][0]).toContain('featureId=one%2Ftwo');
  });
  it('refreshes checking native readiness instead of caching an initial false-negative as unsupported', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(jsonResponse({ providers: [{ automation: { state: 'checking' } }] }))
        .mockResolvedValue(jsonResponse({ providers: [{ automation: { state: 'ready', supported: true } }] }));
      const pending = createApiClient({ fetchImpl }).getProviderBootstrap();
      await vi.advanceTimersByTimeAsync(250);
      expect((await pending).providers[0].automation?.supported).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      fetchImpl.mockResolvedValue(jsonResponse({ providers: [{ automation: { state: 'checking' } }] }));
      const bounded = createApiClient({ fetchImpl }).getProviderBootstrap();
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await bounded).providers[0].automation?.state).toBe('checking');
      expect(fetchImpl).toHaveBeenCalledTimes(22);
      const slow = createApiClient({ fetchImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        return jsonResponse({ providers: [{ automation: { state: 'checking' } }] });
      } }).getProviderBootstrap();
      await vi.advanceTimersByTimeAsync(5_250);
      expect((await slow).providers[0].automation?.state).toBe('checking');
    } finally { vi.useRealTimers(); }
  });
  it('does not delay a ready active CLI while another CLI is still checking', async () => {
    const info = { defaultProvider: 'agency', selectionRequired: false, providers: [
      { id: 'agency', installed: true, automation: { state: 'ready', supported: true } },
      { id: 'copilot', installed: true, automation: { state: 'checking', supported: false } },
    ] };
    const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse(info))
      .mockRejectedValue(new Error('Unrelated readiness refresh must not run'));
    expect(await createApiClient({ fetchImpl }).getProviderBootstrap()).toBe(info);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])('still refreshes the selected CLI or an unresolved selection: %s', async (selectionRequired) => {
    vi.useFakeTimers();
    try {
      const info = { defaultProvider: 'agency', selectionRequired, providers: [
        { id: 'agency', automation: { state: selectionRequired ? 'ready' : 'checking' } },
        { id: 'copilot', automation: { state: selectionRequired ? 'checking' : 'ready' } },
      ] };
      const ready = { ...info, providers: info.providers.map((provider) =>
        ({ ...provider, automation: { state: 'ready' } })) };
      const fetchImpl = vi.fn().mockResolvedValueOnce(jsonResponse(info)).mockResolvedValue(jsonResponse(ready));
      const result = createApiClient({ fetchImpl }).getProviderBootstrap();
      await vi.advanceTimersByTimeAsync(250);
      expect(await result).toBe(ready);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it('uploads pasted UTF-8 text without JSON expansion and preserves cancellation and session identity', async () => {
    const saved = { sessionId: 'session/one', path: '/owned/paste.txt', attachmentId: 'a1', bytes: 5 };
    const { fetchImpl, calls } = mockFetch(jsonResponse(saved, 201));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    const body = new Blob(['hello'], { type: 'text/plain;charset=utf-8' });
    await expect(client.createSessionTextAttachment('session/one', body, controller.signal)).resolves.toBe(saved);
    expect(calls[0]).toEqual(['/api/sessions/session%2Fone/text-attachments', {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, signal: controller.signal,
    }]);
  });

  it('lists retained text files and bounds explicit per-file cleanup with safely encoded identities', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ attachmentId: 'one/two' }));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    await client.listTextAttachments(controller.signal);
    await client.deleteTextAttachment('one/two', controller.signal);
    expect(calls.map(([path]) => path)).toEqual(['/api/text-attachments', '/api/text-attachments/one%2Ftwo']);
    expect(calls[1][1]?.method).toBe('DELETE');
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
    expect(calls[1][1]?.signal?.aborted).toBe(true);
  });

  it('reads source-aware skill telemetry in workspace, IDE and safely encoded feature scopes', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ rows: [], limited: false, maxEvents: 5000 }));
    const client = createApiClient({ fetchImpl });
    await client.getSkillUsage('feature');
    await client.getSkillUsage('internal');
    await client.getFeatureSkillUsage('one/two');
    const window = { from: '2026-11-01', to: '2026-12-01' };
    await client.getSkillUsage('internal', window);
    await client.getFeatureSkillUsage('one/two', window);
    expect(calls.map(([path]) => path)).toEqual([
      '/api/usage/skills?scope=feature', '/api/usage/skills?scope=internal', '/api/features/one%2Ftwo/skill-usage',
      '/api/usage/skills?scope=internal&from=2026-11-01&to=2026-12-01',
      '/api/features/one%2Ftwo/skill-usage?from=2026-11-01&to=2026-12-01',
    ]);
  });
  it('supports cancellation and safely encodes active-session debug identities', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    await client.getActiveSessions({ signal: controller.signal });
    await client.getActiveSessionDebug('meta:one/two');
    expect(calls[0][0]).toBe('/api/active-sessions');
    expect(calls[0][1]?.signal?.aborted).toBe(false);
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
    expect(calls[1][0]).toBe('/api/active-sessions/meta%3Aone%2Ftwo/debug');
  });
  it('uses cached resource reads and explicit storage refresh and cleanup requests', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    await client.getAppResources();
    await client.refreshResourceStorage();
    await client.cleanResourceStorage('logs');
    expect(calls.map(([path]) => path)).toEqual(['/api/resources', '/api/resources/storage/refresh', '/api/resources/cleanup']);
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[1][1]?.method).toBe('POST');
    expect(calls[2][1]?.body).toBe('{"category":"logs"}');
  });
  it('turns a non-JSON 200 into an honest, retryable backend error', async () => {
    // Mid-upgrade a proxy can answer 200 with an HTML page. Before, this threw
    // a raw SyntaxError that read as a UI crash.
    const html = {
      ok: true, status: 200,
      json: async () => { throw new SyntaxError('Unexpected token <'); },
    } as unknown as Response;
    const client = createApiClient({ fetchImpl: async () => html });
    const error = await client.getMetaPools().catch((e: unknown) => e) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toContain('did not return JSON');
    expect(error.message).toContain('/meta/pools');
  });

  it('rejects a structurally unusable pool payload instead of rendering it', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse({ enabled: true, pool: { sessions: {} } }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(client.getMetaPools()).rejects.toThrow('instead of a list');
  });

  it('validates pool mutations too, not just the initial read', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({ enabled: true, pool: 'nope' }));
    const client = createApiClient({ fetchImpl });
    await expect(client.resizeMetaPool(2)).rejects.toThrow('for the pool');
  });

  it('rejects an operation page whose cursor could never terminate paging', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({ items: [], nextCursor: 3 }));
    const client = createApiClient({ fetchImpl });
    await expect(client.listMetaOperations()).rejects.toThrow('cursor');
  });

  it('still returns validated payloads unchanged', async () => {
    const status = { enabled: true, pools: [{ purpose: 'review', sessions: [] }] };
    const { fetchImpl } = mockFetch(jsonResponse(status));
    const client = createApiClient({ fetchImpl });
    await expect(client.getMetaPools()).resolves.toEqual(status);
  });

  it('lists features against the default base url', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ id: 'f1' }]));
    const client = createApiClient({ fetchImpl });
    const result = await client.listFeatures();
    expect(result).toEqual([{ id: 'f1' }]);
    expect(calls[0][0]).toBe('/api/features');
  });

  it('checks backend health via GET /health', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ status: 'ok', uptimeMs: 1234 }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.checkHealth();
    expect(result).toEqual({ status: 'ok', uptimeMs: 1234 });
    expect(calls[0][0]).toBe('/api/health');
  });

  it('honours a custom base url', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1' }));
    const client = createApiClient({ baseUrl: 'http://host/api', fetchImpl });
    await client.getFeature('f1');
    expect(calls[0][0]).toBe('http://host/api/features/f1');
  });

  it('creates a feature with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.createFeature({ name: 'n', description: 'd' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ name: 'n', description: 'd' }));
  });

  it('renames a feature with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1', name: 'x' }));
    const client = createApiClient({ fetchImpl });
    await client.renameFeature('f1', 'x');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1');
    expect(init?.method).toBe('PUT');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ name: 'x' }));
  });

  it('deletes a feature with a DELETE request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.deleteFeature('f1');
    expect(result).toEqual({ id: 'f1' });
    expect(calls[0][0]).toBe('/api/features/f1');
    expect(calls[0][1]?.method).toBe('DELETE');
  });

  it('fetches the worktrees a feature deletion would remove', async () => {
    const worktrees = [
      { featureId: 'f1', sessionId: 's1', path: '/wt/s1', branch: 'main' },
    ];
    const { fetchImpl, calls } = mockFetch(jsonResponse({ worktrees }));
    const client = createApiClient({ fetchImpl });
    const result = await client.previewFeatureDeletion('f1');
    expect(result).toEqual({ worktrees });
    expect(calls[0][0]).toBe('/api/features/f1/deletion-preview');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });

  it('moves a feature with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.moveFeature({ id: 'f1', targetRepoId: 'r2', targetIndex: 2 });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/move');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ targetRepoId: 'r2', targetIndex: 2, targetParentFeatureId: null, targetParentGroupId: null }),
    );
  });

  it('places a feature inside a subcategory group when moving', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.moveFeature({ id: 'f1', targetRepoId: null, targetIndex: 0, targetParentGroupId: 'g9' });
    expect(calls[0][1]?.body).toBe(
      JSON.stringify({ targetRepoId: null, targetIndex: 0, targetParentFeatureId: null, targetParentGroupId: 'g9' }),
    );
  });

  it('deletes a session with a DELETE request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.deleteSession('s1');
    expect(result).toEqual({ id: 's1' });
    expect(calls[0][0]).toBe('/api/sessions/s1');
    expect(calls[0][1]?.method).toBe('DELETE');
  });

  it('gets repository insights', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ repositoryId: 'r1', agentReady: true }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getRepoInsights('r1');
    expect(calls[0][0]).toBe('/api/repos/r1/insights');
    expect(calls[0][1]?.method).toBeUndefined();
    await client.getRepoInsights('r1', true);
    expect(calls[1][0]).toBe('/api/repos/r1/insights?refresh=true');
  });

  it('gets a repository definition file', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ path: 'docs/tsg/a b.md', branch: 'main', content: '# hi' }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getRepoDefinition('r1', 'docs/tsg/a b.md');
    expect(calls[0][0]).toBe(
      '/api/repos/r1/insights/file?path=docs%2Ftsg%2Fa%20b.md',
    );
    expect(calls[0][1]?.method).toBeUndefined();
  });

  it('reads and refreshes repository context', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ repositoryId: 'r1', status: 'ready' }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getRepositoryContext('r1');
    await client.refreshRepositoryContext('r1');
    expect(calls[0][0]).toBe('/api/repos/r1/context');
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[1][0]).toBe('/api/repos/r1/context/refresh');
    expect(calls[1][1]?.method).toBe('POST');
    expect(calls[1][1]?.body).toBe(JSON.stringify({}));
  });

  it('renames a session with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1', name: 'x' }));
    const client = createApiClient({ fetchImpl });
    await client.renameSession('s1', 'x');
    const [url, init] = calls[0];
    expect(url).toBe('/api/sessions/s1');
    expect(init?.method).toBe('PUT');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ name: 'x' }));
  });

  it('lists sessions for a feature', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.listSessions('f1');
    expect(calls[0][0]).toBe('/api/features/f1/sessions');
  });

  it('can include internal sessions for analytics labels', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.listSessions('f1', { includeInternal: true });
    expect(calls[0][0]).toBe(
      '/api/features/f1/sessions?includeInternal=true',
    );
  });

  it('lists a feature tree groups', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.listGroups('f1');
    expect(calls[0][0]).toBe('/api/features/f1/groups');
  });

  it('creates a group with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'g1' }));
    const client = createApiClient({ fetchImpl });
    await client.createGroup('f1', { kind: 'subcategory', name: 'Docs' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/groups');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ kind: 'subcategory', name: 'Docs' }),
    );
  });

  it('renames a group with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'g1' }));
    const client = createApiClient({ fetchImpl });
    await client.renameGroup('g1', 'Renamed');
    const [url, init] = calls[0];
    expect(url).toBe('/api/groups/g1');
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe(JSON.stringify({ name: 'Renamed' }));
  });

  it('deletes a group with a DELETE request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'g1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.deleteGroup('g1');
    expect(result).toEqual({ id: 'g1' });
    expect(calls[0][0]).toBe('/api/groups/g1');
    expect(calls[0][1]?.method).toBe('DELETE');
  });

  it('moves a tree node with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ moved: true }));
    const client = createApiClient({ fetchImpl });
    const input = {
      type: 'session' as const,
      id: 's1',
      targetFeatureId: 'f1',
      targetParentGroupId: null,
      targetIndex: 0,
    };
    const result = await client.moveNode(input);
    expect(result).toEqual({ moved: true });
    expect(calls[0][0]).toBe('/api/tree/move');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify(input));
  });

  it('starts a session', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1' }));
    const client = createApiClient({ fetchImpl });
    await client.startSession('f1', { prompt: 'hi' });
    expect(calls[0][0]).toBe('/api/features/f1/sessions');
    expect(calls[0][1]?.method).toBe('POST');
  });

  it('reads a session by id', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.getSession('s1');
    expect(result).toEqual({ id: 's1' });
    expect(calls[0][0]).toBe('/api/sessions/s1');
  });

  it('reads a feature environment (cwd + branch)', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ cwd: 'C:/wt/pr-42', branch: 'pr-42' }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.getFeatureEnvironment('f9');
    expect(result).toEqual({ cwd: 'C:/wt/pr-42', branch: 'pr-42' });
    expect(calls[0][0]).toBe('/api/features/f9/environment');
  });

  it('reads permissions and requires an explicit confirmed session permission change', async () => {
    const state = { mode: 'standard', supported: true, reason: null, switching: false, needsConsent: false };
    const { fetchImpl, calls } = mockFetch(jsonResponse(state));
    const client = createApiClient({ fetchImpl });
    expect(await client.getTerminalPermission('s/1')).toEqual(state);
    await client.setTerminalPermission('s/1', 'administrator');
    expect(calls.map(([url]) => url)).toEqual([
      '/api/sessions/s%2F1/terminal-permission', '/api/sessions/s%2F1/terminal-permission',
    ]);
    expect(calls[1][1]?.body).toBe(JSON.stringify({ mode: 'administrator', confirmed: true }));
    expect(calls[1][1]?.method).toBe('POST');
  });

  it('relaunches a session terminal with a POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.relaunchSession('s1');
    expect(result).toEqual({ id: 's1' });
    expect(calls[0][0]).toBe('/api/sessions/s1/relaunch');
    expect(calls[0][1]?.method).toBe('POST');
  });
  it('includes the selected destination worktree ID when relaunching', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1' }));
    await createApiClient({ fetchImpl }).relaunchSession('s1', 't2');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ taskCheckoutId: 't2' }));
  });

  it('creates an interactive terminal session', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 's1' }));
    const client = createApiClient({ fetchImpl });
    await client.createTerminalSession('f1', { model: 'gpt-5.4' });
    expect(calls[0][0]).toBe('/api/features/f1/terminal-sessions');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ model: 'gpt-5.4' }));
  });

  it('reads feature usage', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    await client.getFeatureUsage('f1');
    expect(calls[0][0]).toBe('/api/features/f1/usage');
  });

  it('reads per-turn session usage events', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.getSessionUsageEvents('s1');
    expect(calls[0][0]).toBe('/api/sessions/s1/usage');
  });

  it('lists a session prompt history', async () => {
    const prompts = [{ index: 0, text: 'first ask', at: '2025-01-01T00:00:00.000Z', response: 'a reply', status: 'answered' as const, answeredAt: '2025-01-01T00:00:20.000Z', durationMs: 20000 }];
    const { fetchImpl, calls } = mockFetch(jsonResponse(prompts));
    const client = createApiClient({ fetchImpl });
    const result = await client.listSessionPrompts('s1');
    expect(result).toEqual(prompts);
    expect(calls[0][0]).toBe('/api/sessions/s1/prompts');
  });

  it('cancels, encodes and validates a session prompt history request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    await client.listSessionPrompts('a/b', { signal: controller.signal });
    expect(calls[0][0]).toBe('/api/sessions/a%2Fb/prompts');
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
    const bad = createApiClient({ fetchImpl: mockFetch(jsonResponse({ error: 'x' })).fetchImpl });
    await expect(bad.listSessionPrompts('s1')).rejects.toThrow('unexpected response');
  });

  it('reads per-turn feature usage events', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.getFeatureUsageEvents('f1');
    expect(calls[0][0]).toBe('/api/features/f1/usage/events?limit=1000');
  });

  it('reads per-turn repository usage events', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.getRepoUsageEvents('r1');
    expect(calls[0][0]).toBe('/api/repos/r1/usage/events?limit=1000');
  });

  it('follows usage-event cursors until a short page', async () => {
    const row = (turnIndex: number) => ({ sessionId: 's1', turnIndex, startedAt: 't' });
    const pages = [Array.from({ length: USAGE_EVENTS_PAGE_SIZE }, (_, i) => row(i)), [row(USAGE_EVENTS_PAGE_SIZE)]];
    const calls: string[] = [];
    const client = createApiClient({ fetchImpl: async (input) => { calls.push(input); return jsonResponse(pages[calls.length - 1]); } });
    const events = await client.getFeatureUsageEvents('f1');
    expect(events).toHaveLength(USAGE_EVENTS_PAGE_SIZE + 1);
    expect(calls).toEqual([
      '/api/features/f1/usage/events?limit=1000',
      `/api/features/f1/usage/events?limit=1000&cursor=${encodeURIComponent(JSON.stringify(['t', 's1', USAGE_EVENTS_PAGE_SIZE - 1]))}`,
    ]);
  });

  it('reads workspace totals', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    await client.getWorkspaceTotals();
    expect(calls[0][0]).toBe('/api/usage/totals');
  });

  it('reads the workspace hierarchy summary and forwards cancellation', async () => {
    const snapshot = { features: {}, unattributed: null };
    const { fetchImpl, calls } = mockFetch(jsonResponse(snapshot));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    expect(await client.getUsageSummary({ signal: controller.signal })).toEqual(snapshot);
    expect(calls[0][0]).toBe('/api/usage/summary');
    expect(calls[0][1]?.signal?.aborted).toBe(false);
    controller.abort();
    expect(calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('reads workspace stats', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    await client.getWorkspaceStats();
    expect(calls[0][0]).toBe('/api/usage/workspace');
  });

  it('generates and reads a summary', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    await client.generateSummary('f1');
    await client.getSummary('f1');
    expect(calls[0][0]).toBe('/api/features/f1/summary');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[1][0]).toBe('/api/features/f1/summary');
    expect(calls[1][1]?.method).toBeUndefined();
  });

  it('reads the feature work summary', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ featureId: 'f1', sessions: [] }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getFeatureWorkSummary('f1');
    expect(calls[0][0]).toBe('/api/features/f1/work-summary');
    expect(calls[0][1]?.method).toBeUndefined();
  });

  it('lists providers and models', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.listProviders();
    await client.listModels('copilot');
    expect(calls[0][0]).toBe('/api/providers');
    expect(calls[1][0]).toBe('/api/providers/copilot/models');
  });

  it('lists MCP providers', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ id: 'agency' }]));
    const client = createApiClient({ fetchImpl });
    const result = await client.listMcpProviders();
    expect(result).toEqual([{ id: 'agency' }]);
    expect(calls[0][0]).toBe('/api/mcp/providers');
  });

  it('gets MCP servers for a provider, encoding the id', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        providerId: 'a/b',
        configPath: '/x',
        exists: true,
        servers: [],
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getMcpServers('a/b');
    expect(calls[0][0]).toBe('/api/mcp/providers/a%2Fb/servers');
  });

  it('inspects a single MCP server, encoding path params', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        name: 'Azure MCP',
        spec: {},
        tools: [],
        toolDiscovery: { status: 'ok', message: null, output: [] },
      }),
    );
    const configFetch = vi.fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ inspectionTimeoutMs: 65_000 }))
      .mockImplementation(fetchImpl);
    const budgetedClient = createApiClient({ fetchImpl: configFetch });
    await budgetedClient.inspectMcpServer('a/b', 'Azure MCP');
    expect(configFetch.mock.calls[0][0]).toBe('/api/mcp/providers/a%2Fb/servers');
    expect(calls[0][0]).toBe(
      '/api/mcp/providers/a%2Fb/servers/Azure%20MCP/tools',
    );
  });

  it('uses the advertised MCP budget without relaxing ordinary reads', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn<FetchLike>()
        .mockResolvedValueOnce(jsonResponse({ inspectionTimeoutMs: 65_000 }))
        .mockImplementation((_input, init) => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }));
      const client = createApiClient({ fetchImpl });
      await client.getMcpServers('copilot');
      const inspection = client.inspectMcpServer('copilot', 'slow');
      const rejected = expect(inspection).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(40_000);
      expect(fetchImpl.mock.calls[1][1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(25_000);
      await rejected;
      const ordinary = expect(client.listSkills()).rejects.toThrow('timed out');
      // Ordinary reads retry once after a timeout, so two budgets elapse.
      await vi.advanceTimersByTimeAsync(20_000);
      await vi.advanceTimersByTimeAsync(20_000);
      await ordinary;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([undefined, null, 0, -1, Infinity, '45000'])('does not guess a missing or invalid MCP budget: %s', async (inspectionTimeoutMs) => {
    const fetchImpl = vi.fn<FetchLike>().mockResolvedValue(jsonResponse({ inspectionTimeoutMs }));
    const client = createApiClient({ fetchImpl });
    await client.getMcpServers('copilot');
    await expect(client.inspectMcpServer('copilot', 'slow')).rejects.toThrow('inspection budget is unavailable');
    expect(fetchImpl.mock.calls.every(([url]) => !url.endsWith('/tools'))).toBe(true);
  });

  it('reads a single MCP server status, encoding path params', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        name: 'Azure MCP',
        status: 'connected',
        toolCount: 3,
        authRequired: false,
        authUrl: null,
        message: null,
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getMcpServerStatus('a/b', 'Azure MCP');
    expect(calls[0][0]).toBe(
      '/api/mcp/providers/a%2Fb/servers/Azure%20MCP/status',
    );
  });

  it('adds/updates an MCP server with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        providerId: 'agency',
        configPath: '/x',
        exists: true,
        servers: [],
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.putMcpServer('agency', {
      name: 'fs',
      spec: { command: 'npx' },
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/mcp/providers/agency/servers');
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe(
      JSON.stringify({ name: 'fs', spec: { command: 'npx' } }),
    );
  });

  it('toggles an MCP tool with a JSON PUT body and encoded path params', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        config: { providerId: 'a/b', configPath: '/x', exists: true, servers: [] },
        server: { name: 'Azure MCP', spec: {} },
        liveReloadedSessions: 1,
        liveReloadCommand: '/restart',
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.setMcpToolEnabled('a/b', 'Azure MCP', 'tool/read', false);
    const [url, init] = calls[0];
    expect(url).toBe(
      '/api/mcp/providers/a%2Fb/servers/Azure%20MCP/tools/tool%2Fread',
    );
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe(JSON.stringify({ enabled: false }));
  });

  it('removes an MCP server from the selected category with encoded identity', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ providerId: 'a/b', servers: [] }));
    const client = createApiClient({ fetchImpl });
    await client.removeMcpServer('a/b', 'user:Azure MCP');
    expect(calls[0][0]).toBe('/api/mcp/providers/a%2Fb/servers/user%3AAzure%20MCP');
    expect(calls[0][1]?.method).toBe('DELETE');
  });

  it('configures a catalog builtin via the native setup endpoint', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ providerId: 'agency', servers: [] }));
    const client = createApiClient({ fetchImpl });
    await client.configureMcpBuiltin('agency', 'catalog:ado', { arguments: '--organization example' });
    expect(calls[0][0]).toBe('/api/mcp/providers/agency/servers/catalog%3Aado/configure');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ arguments: '--organization example' }));
  });

  it('restarts running provider sessions through the explicit apply route', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ restartedSessions: 2, failedSessions: 0 }));
    const client = createApiClient({ fetchImpl });
    await expect(client.applyMcpToRunningSessions('agency')).resolves.toEqual({ restartedSessions: 2, failedSessions: 0 });
    expect(calls[0][0]).toBe('/api/mcp/providers/agency/apply-to-sessions');
    expect(calls[0][1]?.method).toBe('POST');
  });

  it('loads cached native command options using encoded server identity', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ options: [], examples: [] }));
    const client = createApiClient({ fetchImpl });
    await client.getMcpCommandOptions('a/b', 'catalog:ado');
    expect(calls[0][0]).toBe('/api/mcp/providers/a%2Fb/servers/catalog%3Aado/options');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });

  it('updates server enablement without treating it as a tool toggle', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ providerId: 'a/b', servers: [] }));
    const client = createApiClient({ fetchImpl });
    await client.setMcpServerEnabled('a/b', 'user:Azure MCP', false);
    expect(calls[0][0]).toBe('/api/mcp/providers/a%2Fb/servers/user%3AAzure%20MCP/enabled');
    expect(calls[0][1]?.method).toBe('PUT');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ enabled: false }));
  });

  it('starts, polls and cancels an MCP authentication job with encoded identities', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'job/1', status: 'pending' }));
    const client = createApiClient({ fetchImpl });
    await client.startMcpAuthentication('a/b', 'global:ado');
    await client.getMcpAuthentication('a/b', 'global:ado', 'job/1');
    await client.cancelMcpAuthentication('a/b', 'global:ado', 'job/1');
    const base = '/api/mcp/providers/a%2Fb/servers/global%3Aado/authentication';
    expect(calls[0][0]).toBe(base);
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBeUndefined();
    expect(calls[1][0]).toBe(`${base}/job%2F1`);
    expect(calls[1][1]?.method ?? 'GET').toBe('GET');
    expect(calls[2][0]).toBe(`${base}/job%2F1`);
    expect(calls[2][1]?.method).toBe('DELETE');
  });

  it('restarts an MCP server with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        config: { providerId: 'agency', configPath: '/x', exists: true, servers: [] },
        server: { name: 'Azure', spec: {} },
        liveReloadedSessions: 1,
        liveReloadCommand: '/restart',
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.restartMcpServer('agency', 'Azure');
    const [url, init] = calls[0];
    expect(url).toBe('/api/mcp/providers/agency/servers/Azure/restart');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('reads the effective config', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ namespaces: [], defaults: {}, current: {}, overrides: {} }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getConfig();
    expect(calls[0][0]).toBe('/api/config');
  });

  it('reads the warm metasession pool status, full or as a slim summary', async () => {
    const calls: string[] = [];
    const client = createApiClient({ fetchImpl: async (url) => { calls.push(url); return jsonResponse({ enabled: true }); } });
    await client.getMetaPools();
    await client.getMetaPoolsSummary();
    expect(calls).toEqual(['/api/meta/pools', '/api/meta/pools?view=summary']);
  });

  it('reads tool metadata without invoking probes or authentication endpoints', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    expect(await client.getCommandCatalog()).toEqual([]);
    expect(calls.map(([url]) => url)).toEqual(['/api/tools/commands']);
  });

  it('resizes the warm metasession pool with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ enabled: true }),
    );
    const client = createApiClient({ fetchImpl });
    await client.resizeMetaPool(4);
    expect(calls[0][0]).toBe('/api/meta/pools/resize');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ size: 4 });
  });

  it('reads the runtime meta AI settings', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ providerId: 'agency', model: 'auto', warmPoolEnabled: true }),
    );
    const client = createApiClient({ fetchImpl });
    await client.getMetaSettings();
    expect(calls[0][0]).toBe('/api/meta/settings');
  });

  it('fetches the metasession model catalog', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.getMetaModels();
    expect(calls[0][0]).toBe('/api/meta/models');
  });

  it('asks the settings assistant with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ answer: 'ok' }));
    const client = createApiClient({ fetchImpl });
    await client.askSettingsAssistant({
      namespace: 'meta',
      key: 'model',
      question: 'Which model?',
    });

    expect(calls[0][0]).toBe('/api/config/assistant');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({
      namespace: 'meta',
      key: 'model',
      question: 'Which model?',
    });
  });

  it('improves a console prompt with a bounded JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ prompt: 'Better' }));
    const client = createApiClient({ fetchImpl });
    expect(await client.improvePrompt('fix it')).toEqual({ prompt: 'Better' });
    expect(calls[0][0]).toBe('/api/prompts/improve');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ draft: 'fix it' });
  });

  it('searches settings using only the supplied query, scope and UI metadata', async () => {
    const response = { suggestions: [], limited: false };
    const { fetchImpl, calls } = mockFetch(jsonResponse(response));
    const client = createApiClient({ fetchImpl });
    const input = { query: 'less memory', namespaces: ['meta'], ui: [] };
    expect(await client.searchSettings(input)).toEqual(response);
    expect(calls[0][0]).toBe('/api/config/search');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual(input);
  });

  it('updates the runtime meta AI settings with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ providerId: 'copilot', model: 'gpt-5', warmPoolEnabled: true }),
    );
    const client = createApiClient({ fetchImpl });
    await client.updateMetaSettings({ providerId: 'copilot', model: 'gpt-5' });
    expect(calls[0][0]).toBe('/api/meta/settings');
    expect(calls[0][1]?.method).toBe('PUT');
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({
      providerId: 'copilot',
      model: 'gpt-5',
    });
  });

  it('updates a namespace override with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        namespace: 'logging',
        effective: {},
        override: { level: 'debug' },
        requiresRestart: true,
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.updateConfig('logging', { level: 'debug' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/config/logging');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({
      values: { level: 'debug' },
    });
  });

  it('resets a namespace override with a DELETE request', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        namespace: 'logging',
        effective: {},
        override: {},
        requiresRestart: true,
      }),
    );
    const client = createApiClient({ fetchImpl });
    await client.resetConfig('logging');
    expect(calls[0][0]).toBe('/api/config/logging');
    expect(calls[0][1]?.method).toBe('DELETE');
  });

  it('gets the agency install status', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ installed: true }));
    const client = createApiClient({ fetchImpl });
    const result = await client.getAgencyStatus();
    expect(result).toEqual({ installed: true });
    expect(calls[0][0]).toBe('/api/agency/status');
  });

  it('gets the system-health report', async () => {
    const report = {
      generatedAt: '2024-01-01T00:00:00.000Z',
      overall: 'ok',
      checks: [{ id: 'api', title: 'Backend API', state: 'ok', latencyMs: 1 }],
      providers: [{ id: 'copilot', title: 'GitHub Copilot CLI', installed: true }],
    };
    const { fetchImpl, calls } = mockFetch(jsonResponse(report));
    const client = createApiClient({ fetchImpl });
    const result = await client.getSystemHealth();
    expect(result).toEqual(report);
    expect(calls[0][0]).toBe('/api/system-health');
  });

  it('gets the provider bootstrap info', async () => {
    const info = {
      defaultProvider: 'copilot',
      providers: [
        { id: 'copilot', installed: true, automation: { supported: true, reason: null } },
        { id: 'agency', installed: true, automation: { supported: false, reason: 'Interactive only: automation policy cannot be verified.' } },
      ],
    };
    const { fetchImpl, calls } = mockFetch(jsonResponse(info));
    const client = createApiClient({ fetchImpl });
    const result = await client.getProviderBootstrap();
    expect(result).toEqual(info);
    expect(calls[0][0]).toBe('/api/providers/bootstrap');
  });

  it('persists explicit CLI selection without installing', async () => {
    const info = { defaultProvider: 'claude', selectionRequired: false, providers: [{ id: 'claude', installed: false }] };
    const { fetchImpl, calls } = mockFetch(jsonResponse(info));
    const client = createApiClient({ fetchImpl });
    expect(await client.selectProvider('claude')).toEqual(info);
    expect(calls[0][0]).toBe('/api/providers/selection');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual({ providerId: 'claude' });
    expect(calls).toHaveLength(1);
  });

  it('surfaces blocked CLI selection instead of treating it as success', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({ error: { message: 'Stop running work first.' } }, 409));
    const client = createApiClient({ fetchImpl });
    await expect(client.selectProvider('claude')).rejects.toMatchObject({ status: 409, message: 'Stop running work first.' });
  });

  it('sends explicit remember preference without changing legacy selection requests', async () => {
    const info = { defaultProvider: 'claude', selectionRequired: false, remember: false, revision: 1, providers: [] };
    const { fetchImpl, calls } = mockFetch(jsonResponse(info));
    const client = createApiClient({ fetchImpl });
    expect(await client.selectProvider('claude', { remember: false })).toEqual(info);
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual({ providerId: 'claude', remember: false });
  });

  it('persists internal-only Agency opt-in as an explicit preference, not authentication or selection', async () => {
    const info = { defaultProvider: 'copilot', internalAgencyEnabled: true, providers: [] };
    const { fetchImpl, calls } = mockFetch(jsonResponse(info));
    expect(await createApiClient({ fetchImpl }).updateProviderPreferences({ allowInternalAgency: true })).toEqual(info);
    expect(calls[0][0]).toBe('/api/providers/preferences');
    expect(calls[0][1]?.method).toBe('PUT');
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual({ allowInternalAgency: true });
  });

  it('switches with confirmed consent, revision and persistence choice through the bounded API', async () => {
    const info = { defaultProvider: 'claude', selectionRequired: false, remember: true, revision: 4, providers: [] };
    const { fetchImpl, calls } = mockFetch(jsonResponse(info));
    const input = { providerId: 'claude', remember: true, expectedRevision: 3 };
    expect(await createApiClient({ fetchImpl }).switchProvider(input)).toEqual(info);
    expect(calls[0][0]).toBe('/api/providers/switch');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual(input);
    expect(calls).toHaveLength(1);
  });

  it('refuses timed-out switches without automatically retrying a destructive consent', async () => {
    let calls = 0;
    const client = createApiClient({
      getTimeoutMs: 5,
      fetchImpl: (_url, init) => {
        calls++;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      },
    });
    await expect(client.switchProvider({ providerId: 'claude', remember: false, expectedRevision: 0 })).rejects.toThrow(/timed out/);
    expect(calls).toBe(1);
  });

  it('stops idle workers only through the explicit mutation API', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ stopped: true }));
    await createApiClient({ fetchImpl }).stopIdleProviderWorkers();
    expect(calls[0][0]).toBe('/api/providers/background/stop');
    expect(calls[0][1]?.method).toBe('POST');
  });

  it('bounds an unresponsive explicit CLI selection without retrying the mutation', async () => {
    let calls = 0;
    const client = createApiClient({
      getTimeoutMs: 5,
      fetchImpl: (_url, init) => {
        calls++;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      },
    });
    await expect(client.selectProvider('copilot')).rejects.toThrow(/timed out/);
    expect(calls).toBe(1);
  });

  it('gets the GitHub auth status', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ authenticated: true, login: 'octocat' }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.getGithubStatus();
    expect(result).toEqual({ authenticated: true, login: 'octocat' });
    expect(calls[0][0]).toBe('/api/github/status');
  });

  it('gets the Azure DevOps status with and without an org url', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ authenticated: true, account: 'alice' }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.getAzureStatus('dev.azure.com/contoso');
    await client.getAzureStatus();
    expect(result).toEqual({ authenticated: true, account: 'alice' });
    expect(calls[0][0]).toBe(
      '/api/azure-devops/status?url=dev.azure.com%2Fcontoso',
    );
    expect(calls[1][0]).toBe('/api/azure-devops/status');
  });

  it('gets the Azure DevOps profile picture with and without an org url', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ dataUrl: 'data:image/png;base64,iVBORw0KGgo', autoGenerated: false }));
    const client = createApiClient({ fetchImpl });
    await expect(client.getAzureAvatar('contoso')).resolves.toEqual({ dataUrl: 'data:image/png;base64,iVBORw0KGgo', autoGenerated: false });
    await client.getAzureAvatar();
    expect(calls.map(([url]) => url)).toEqual(['/api/azure-devops/avatar?url=contoso', '/api/azure-devops/avatar']);
  });

  it('triggers an Azure DevOps interactive sign-in', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ authenticated: true, account: 'bob' }),
    );
    const client = createApiClient({ fetchImpl });
    await client.azureSignIn('contoso');
    await client.azureSignIn();
    expect(calls[0][0]).toBe('/api/azure-devops/signin');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ url: 'contoso' }));
    expect(calls[1][1]?.body).toBe(JSON.stringify({}));
  });

  it('triggers an Azure DevOps sign-out', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ authenticated: false, account: null, message: null }),
    );
    const client = createApiClient({ fetchImpl });
    await client.azureSignOut('contoso');
    await client.azureSignOut();
    expect(calls[0][0]).toBe('/api/azure-devops/signout');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ url: 'contoso' }));
    expect(calls[1][1]?.body).toBe(JSON.stringify({}));
  });

  it('lists importable sessions and imports one', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.listImportableSessions();
    await client.importSession('f1', { provider: 'agency', externalId: 's9' });
    expect(calls[0][0]).toBe('/api/importable-sessions');
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[1][0]).toBe('/api/features/f1/import-session');
    expect(calls[1][1]?.method).toBe('POST');
    expect(calls[1][1]?.body).toBe(
      JSON.stringify({ provider: 'agency', externalId: 's9' }),
    );
  });

  it('performs the full skills lifecycle over HTTP', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'k1' }));
    const client = createApiClient({ fetchImpl });

    await client.listSkills();
    await client.getSkill('k1');
    await client.createSkill({ name: 'A', kind: 'instruction', instructions: 'x' });
    await client.updateSkill('k1', { name: 'B', instructions: 'y' });
    await client.deleteSkill('k1');
    await client.tagSkill('k1', 'feature', 'f1');
    await client.untagSkill('a1');
    await client.listFeatureSkills('f1');
    await client.listSessionSkills('s1');
    await client.exportSkill('k1');
    await client.exportSkills();
    await client.importSkill({
      schemaVersion: 1,
      name: 'A',
      kind: 'instruction',
      instructions: 'x',
      removalInstructions: '',
      recommendedScope: 'feature',
    });

    expect(calls[0][0]).toBe('/api/skills');
    expect(calls[1][0]).toBe('/api/skills/k1');
    expect(calls[2][1]?.method).toBe('POST');
    expect(calls[3][0]).toBe('/api/skills/k1');
    expect(calls[3][1]?.method).toBe('PUT');
    expect(calls[4][1]?.method).toBe('DELETE');
    expect(calls[5][0]).toBe('/api/skills/k1/attachments');
    expect(calls[5][1]?.body).toBe(
      JSON.stringify({ scope: 'feature', targetId: 'f1' }),
    );
    expect(calls[6][0]).toBe('/api/skills/attachments/a1');
    expect(calls[6][1]?.method).toBe('DELETE');
    expect(calls[7][0]).toBe('/api/features/f1/skills');
    expect(calls[8][0]).toBe('/api/sessions/s1/skills');
    expect(calls[9][0]).toBe('/api/skills/k1/export');
    expect(calls[10][0]).toBe('/api/skills/export');
    expect(calls[11][0]).toBe('/api/skills/import');
    expect(calls[11][1]?.method).toBe('POST');
  });

  it('requests the files a session touched', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });

    await client.listSessionFiles('s1');

    expect(calls[0][0]).toBe('/api/sessions/s1/files');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });

  it('reads and acts on a session\'s working changes', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({}));
    const client = createApiClient({ fetchImpl });
    await client.getWorkingChanges('s 1');
    await client.getWorkingChanges('s1', { scanUntracked: true });
    await client.getWorkingFileDiff('s1', 'docs/a b.md');
    await client.applyWorkingHunk('s1', { path: 'a', hunkId: 'h', token: 't', action: 'stage' });
    await client.applyWorkingFile('s1', { path: 'a', action: 'revert' });
    await client.applyWorkingFiles('s1', { paths: ['a'], action: 'stage' });
    await client.undoWorkingChange('s1', 'u1');
    await client.commitWorkingChanges('s1', 'msg');
    await client.getPullRequestPreview('s1');
    await client.getPreviewFileDiff('s1', 'a b.ts');
    await client.getPreviewFileContent('s1', 'docs/a b.md');
    await client.getSessionFileList('s1');
    await client.getSessionFileContent('s1', 'C:/x/deck.html');
    await client.getIdeCapabilities();
    await client.getStartupAnswers();
    await client.saveStartupAnswers([]);
    await client.updateIdeCapabilities({ commands: { navigate: false } });
    await client.acknowledgeIdeCommand('c 1');
    await client.completeIdeCommand('c1', { status: 'done', message: 'ok' });
    await client.getSessionChangeGraph('s1');
    await client.explainSessionChange('s1', 'a.cs');
    await client.getSessionCodeGraph('s1');
    await client.explainSessionImpact('s1', 'p.csproj');
    expect(calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
      'GET /api/sessions/s%201/changes',
      'GET /api/sessions/s1/changes?untracked=all',
      'GET /api/sessions/s1/changes/diff?path=docs%2Fa%20b.md',
      'POST /api/sessions/s1/changes/hunk',
      'POST /api/sessions/s1/changes/file',
      'POST /api/sessions/s1/changes/files',
      'POST /api/sessions/s1/changes/undo',
      'POST /api/sessions/s1/changes/commit',
      'GET /api/sessions/s1/changes/preview',
      'GET /api/sessions/s1/changes/preview/diff?path=a%20b.ts',
      'GET /api/sessions/s1/changes/preview/content?path=docs%2Fa%20b.md',
      'GET /api/sessions/s1/changes/session-files',
      'GET /api/sessions/s1/changes/session-files/content?path=C%3A%2Fx%2Fdeck.html',
      'GET /api/ide/capabilities',
      'GET /api/terminal/startup-answers',
      'PUT /api/terminal/startup-answers',
      'PUT /api/ide/capabilities',
      'POST /api/ide/commands/c%201/ack',
      'POST /api/ide/commands/c1/result',
      'GET /api/sessions/s1/graphs/change',
      'POST /api/sessions/s1/graphs/change/explain',
      'GET /api/sessions/s1/graphs/code',
      'POST /api/sessions/s1/graphs/code/explain',
    ]);
    expect(calls[3][1]?.body).toBe(JSON.stringify({ path: 'a', hunkId: 'h', token: 't', action: 'stage' }));
    expect(calls[6][1]?.body).toBe(JSON.stringify({ undoId: 'u1' }));
    expect(calls[7][1]?.body).toBe(JSON.stringify({ message: 'msg' }));
  });

  it('reads workspace shared context without a scopeId query', async () => {
    const doc = {
      scope: 'workspace',
      scopeId: '',
      content: '- rule',
      updatedAt: 't',
      updatedBy: 'manual',
    };
    const { fetchImpl, calls } = mockFetch(jsonResponse(doc));
    const client = createApiClient({ fetchImpl });

    const result = await client.getSharedContext('workspace', '');

    expect(result).toEqual(doc);
    expect(calls[0][0]).toBe('/api/context/workspace');
  });

  it('reads scoped shared context with an encoded scopeId query', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ scope: 'feature' }));
    const client = createApiClient({ fetchImpl });

    await client.getSharedContext('feature', 'f 1');

    expect(calls[0][0]).toBe('/api/context/feature?scopeId=f%201');
  });

  it('returns null when shared context is absent', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({}, 404));
    const client = createApiClient({ fetchImpl });

    expect(await client.getSharedContext('repo', 'r1')).toBeNull();
  });

  it('propagates non-404 errors when reading shared context', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({}, 500));
    const client = createApiClient({ fetchImpl });

    await expect(client.getSharedContext('repo', 'r1')).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it('saves shared context with a JSON PUT body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ scope: 'repo' }));
    const client = createApiClient({ fetchImpl });

    await client.saveSharedContext('repo', 'r1', 'new content');

    const [url, init] = calls[0];
    expect(url).toBe('/api/context/repo');
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe(
      JSON.stringify({ scopeId: 'r1', content: 'new content' }),
    );
  });

  it('appends a shared-context fact with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ scope: 'feature' }));
    const client = createApiClient({ fetchImpl });

    await client.rememberSharedContext('feature', 'f1', 'be nice');

    const [url, init] = calls[0];
    expect(url).toBe('/api/context/feature/remember');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ scopeId: 'f1', text: 'be nice' }));
  });

  it('performs the full feature-tasks lifecycle over HTTP', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 't1' }));
    const client = createApiClient({ fetchImpl });

    await client.listFeatureTasks('f1');
    await client.generateFeatureTasks('f1');
    await client.addFeatureTask('f1', { title: 'New', detail: 'd' });
    await client.toggleFeatureTask('t1');
    await client.removeFeatureTask('t1');

    expect(calls[0][0]).toBe('/api/features/f1/tasks');
    expect(calls[1][0]).toBe('/api/features/f1/tasks/generate');
    expect(calls[1][1]?.method).toBe('POST');
    expect(calls[2][0]).toBe('/api/features/f1/tasks');
    expect(calls[2][1]?.method).toBe('POST');
    expect(calls[2][1]?.body).toBe(JSON.stringify({ title: 'New', detail: 'd' }));
    expect(calls[3][0]).toBe('/api/tasks/t1');
    expect(calls[3][1]?.method).toBe('PUT');
    expect(calls[4][0]).toBe('/api/tasks/t1');
    expect(calls[4][1]?.method).toBe('DELETE');
  });

  it('performs the full planner lifecycle over HTTP', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 't1' }));
    const client = createApiClient({ fetchImpl });

    await client.listPlannerTasks();
    await client.createPlannerTask({ title: 'New', date: '2025-01-01', repoId: 'r1' });
    await client.updatePlannerTask('t1', { launchKind: 'session', sessionId: 's1' });
    await client.removePlannerTask('t1');

    expect(calls[0][0]).toBe('/api/planner/tasks');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
    expect(calls[1][0]).toBe('/api/planner/tasks');
    expect(calls[1][1]?.method).toBe('POST');
    expect(calls[1][1]?.body).toBe(
      JSON.stringify({ title: 'New', date: '2025-01-01', repoId: 'r1' }),
    );
    expect(calls[2][0]).toBe('/api/planner/tasks/t1');
    expect(calls[2][1]?.method).toBe('PUT');
    expect(calls[2][1]?.body).toBe(
      JSON.stringify({ launchKind: 'session', sessionId: 's1' }),
    );
    expect(calls[3][0]).toBe('/api/planner/tasks/t1');
    expect(calls[3][1]?.method).toBe('DELETE');
  });

  it('generates a planner summary over HTTP, optionally with a signal', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ content: 'ok' }));
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();

    await client.generatePlannerSummary({
      scope: 'month',
      date: '2025-01-01',
      prompt: 'focus',
    });
    await client.generatePlannerSummary(
      { scope: 'day', date: '2025-01-02', prompt: '' },
      controller.signal,
    );

    expect(calls[0][0]).toBe('/api/planner/summary');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(
      JSON.stringify({ scope: 'month', date: '2025-01-01', prompt: 'focus' }),
    );
    expect(calls[0][1]?.signal).toBeUndefined();
    expect(calls[1][1]?.signal).toBe(controller.signal);
  });

  it('reads the default planner summary guidance', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ day: 'd', month: 'm', year: 'y' }));
    const client = createApiClient({ fetchImpl });
    await expect(client.getPlannerSummaryGuidance()).resolves.toEqual({ day: 'd', month: 'm', year: 'y' });
    expect(calls[0][0]).toBe('/api/planner/summary/guidance');
  });

  it('reads IDE AI usage', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ totals: {} }));
    const client = createApiClient({ fetchImpl });
    await client.getIdeUsage();
    expect(calls[0][0]).toBe('/api/usage/ide');
  });

  it('reads the workspace usage rollup at a granularity', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ periods: [] }));
    const client = createApiClient({ fetchImpl });
    await client.getUsageRollup('week');
    expect(calls[0][0]).toBe('/api/usage/rollup?granularity=week');
  });

  it('reads the IDE metasession usage rollup at a granularity', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ periods: [] }));
    const client = createApiClient({ fetchImpl });
    await client.getIdeUsageRollup('month');
    expect(calls[0][0]).toBe('/api/usage/ide/rollup?granularity=month');
  });

  it('reads the recent IDE metasession activity feed', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ records: [] }));
    const client = createApiClient({ fetchImpl });
    await client.getIdeActivity();
    expect(calls[0][0]).toBe('/api/usage/ide/activity');
  });

  it('reads background AIC by activity for a window', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ activities: [] }));
    const client = createApiClient({ fetchImpl });
    await client.getIdeOperationUsage({ from: '2026-01-01', to: '2026-02-01' });
    expect(calls[0][0]).toBe('/api/usage/ide/operations?from=2026-01-01&to=2026-02-01');
  });

  it('reads a feature usage rollup at a granularity', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ periods: [] }));
    const client = createApiClient({ fetchImpl });
    await client.getFeatureUsageRollup('f1', 'year');
    expect(calls[0][0]).toBe('/api/features/f1/usage/rollup?granularity=year');
  });

  it('reads the plan AI-credit budget', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ usedAic: 25000 }));
    const client = createApiClient({ fetchImpl });
    await client.getPlanUsage();
    expect(calls[0][0]).toBe('/api/usage/plan');
  });

  it('throws ApiError on a non-ok response', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({}, 500));
    const client = createApiClient({ fetchImpl });
    await expect(client.listFeatures()).rejects.toBeInstanceOf(ApiError);
  });

  it('carries the status code on ApiError', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({}, 404));
    const client = createApiClient({ fetchImpl });
    await expect(client.getFeature('x')).rejects.toMatchObject({
      status: 404,
      name: 'ApiError',
    });
  });

  it('falls back to global fetch when no impl is provided', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse([{ id: 'f1' }]));
    const client = createApiClient();
    const result = await client.listFeatures();
    expect(result).toEqual([{ id: 'f1' }]);
    expect(spy).toHaveBeenCalledWith('/api/features', {
      signal: expect.any(AbortSignal),
    });
    spy.mockRestore();
  });

  it('times out a hung GET read with a clear error', async () => {
    const client = createApiClient({
      getTimeoutMs: 5,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    });
    await expect(client.listFeatures()).rejects.toThrow(/timed out/);
  });

  it('retries a timed-out read once and returns the second answer', async () => {
    let calls = 0;
    const client = createApiClient({
      getTimeoutMs: 5,
      fetchImpl: (_url, init) => {
        calls += 1;
        if (calls === 1) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        }
        return Promise.resolve(jsonResponse([]));
      },
    });
    await expect(client.listFeatures()).resolves.toEqual([]);
    expect(calls).toBe(2);
  });

  it('does not retry a cancelled read or a non-timeout failure', async () => {
    const cancelled = new AbortController();
    let calls = 0;
    const read = createApiClient({ getTimeoutMs: 5, fetchImpl: (_url, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        // The caller gives up while the read is timing out: never retry it.
        init?.signal?.addEventListener('abort', () => { cancelled.abort(); reject(new DOMException('aborted', 'AbortError')); });
      });
    } });
    await expect(read.getNewTaskConsole('f', 'a', 's', cancelled.signal)).rejects.toThrow(/timed out/);
    expect(calls).toBe(1);
    calls = 0;
    const failing = createApiClient({ fetchImpl: async () => { calls += 1; return jsonResponse({ error: 'nope' }, 500); } });
    await expect(failing.listFeatures()).rejects.toBeInstanceOf(ApiError);
    expect(calls).toBe(1);
  });
});

describe('long request lane', () => {
  it('runs long AI requests through a bounded lane, leaving reads free', async () => {
    const pending: Array<() => void> = [];
    let reads = 0;
    const client = createApiClient({
      fetchImpl: (url) => {
        if (url.includes('/review-board/chat')) {
          return new Promise((resolve) => { pending.push(() => resolve(jsonResponse({ reply: 'ok' }))); });
        }
        reads += 1;
        return Promise.resolve(jsonResponse([]));
      },
    });
    const chats = Array.from({ length: MAX_PARALLEL_META_TURNS + 2 }, () => client.chatReviewBoard('f', null, []));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pending).toHaveLength(MAX_PARALLEL_META_TURNS);
    await expect(client.listFeatures()).resolves.toEqual([]);
    expect(reads).toBe(1);
    while (pending.length > 0) {
      pending.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await expect(Promise.all(chats)).resolves.toHaveLength(MAX_PARALLEL_META_TURNS + 2);
  });

  it('wraps only the named methods and passes an AbortSignal argument to the lane', async () => {
    const run = vi.fn((task: () => Promise<unknown>) => task()) as unknown as RequestLane['run'] & ReturnType<typeof vi.fn>;
    const lane: RequestLane = { run, stats: () => ({ active: 0, waiting: 0, limit: 1 }) };
    const signal = new AbortController().signal;
    const wrapped = inLongRequestLane({ slow: async (x: number, s?: AbortSignal) => [x, s], quick: async () => 1 }, ['slow'], lane);
    await expect(wrapped.slow(2, signal)).resolves.toEqual([2, signal]);
    expect(run).toHaveBeenCalledWith(expect.any(Function), signal);
    await wrapped.slow(3);
    expect(run).toHaveBeenLastCalledWith(expect.any(Function), undefined);
    await expect(wrapped.quick()).resolves.toBe(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(LONG_REQUEST_METHODS).toContain('analyzeReviewBoardPerspectives');
  });

  it('times out a GET whose body never arrives', async () => {
    const client = createApiClient({
      getTimeoutMs: 5,
      fetchImpl: (_url, init) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              );
            }),
        } as unknown as Response),
    });
    await expect(client.listFeatures()).rejects.toThrow(/timed out/);
  });

  it('propagates a non-timeout fetch error unchanged', async () => {    const client = createApiClient({
      fetchImpl: () => Promise.reject(new Error('network down')),
    });
    await expect(client.listFeatures()).rejects.toThrow('network down');
  });

  it('lists workspace repositories', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ id: 'r1' }]));
    const client = createApiClient({ fetchImpl });
    const result = await client.listRepos();
    expect(result).toEqual([{ id: 'r1' }]);
    expect(calls[0][0]).toBe('/api/repos');
  });

  it('adds a repository with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'r1' }));
    const client = createApiClient({ fetchImpl });
    const input = {
      provider: 'github' as const,
      remoteUrl: 'https://x/y.git',
      name: 'x/y',
      localPath: 'C:\\repos\\y',
      mode: 'clone' as const,
    };
    await client.addRepo(input);
    const [url, init] = calls[0];
    expect(url).toBe('/api/repos');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify(input));
  });

  it('drives metasession recovery, per-session controls, the credential source and usage', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ enabled: true }));
    const client = createApiClient({ fetchImpl });
    await client.recoverMetaPool();
    await client.restartMetaPool();
    await client.recycleMetaSession('s 1');
    await client.stopMetaSession('s2');
    await client.setMetaCredentialSource('provider-default');
    await client.getMetaUsage();
    await client.getMetaUsage(168);
    await client.promptMetaSession('s2', 'ping');
    expect(calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
      'POST /api/meta/pools/recover', 'POST /api/meta/pools/restart', 'POST /api/meta/pools/sessions/s%201/recycle',
      'POST /api/meta/pools/sessions/s2/stop', 'PUT /api/meta/pools/credential-source',
      'GET /api/meta/pools/usage?hours=24', 'GET /api/meta/pools/usage?hours=168',
      'POST /api/meta/pools/sessions/s2/prompt',
    ]);
    expect(calls[4][1]?.body).toBe(JSON.stringify({ source: 'provider-default' }));
    expect(calls[7][1]?.body).toBe(JSON.stringify({ prompt: 'ping' }));
  });
  it('starts and polls background repository clones', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'job 1' }));
    const client = createApiClient({ fetchImpl });
    const input = { provider: 'github' as const, remoteUrl: 'https://x/y.git', name: 'x/y', localPath: 'C:\\repos\\y' };
    await client.startRepoClone(input);
    await client.getRepoCloneJob('job 1');
    expect(calls[0][0]).toBe('/api/repos/clone-jobs');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify(input));
    expect(calls[1][0]).toBe('/api/repos/clone-jobs/job%201');
  });

  it('deletes a repository with a DELETE request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'r1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.deleteRepo('r1');
    expect(result).toEqual({ id: 'r1' });
    expect(calls[0][0]).toBe('/api/repos/r1');
    expect(calls[0][1]?.method).toBe('DELETE');
  });

  it('lists GitHub repositories to pick from', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ name: 'o/r' }]));
    const client = createApiClient({ fetchImpl });
    await client.listGithubRepos();
    expect(calls[0][0]).toBe('/api/providers/github/repos');
  });

  it('lists Azure DevOps repositories for an org, url-encoding it', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ name: 'p/r' }]));
    const client = createApiClient({ fetchImpl });
    await client.listAzureRepos('my org');
    expect(calls[0][0]).toBe('/api/providers/azure-devops/repos?org=my%20org');
  });

  it("lists a repository's open pull requests", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ number: 7 }]));
    const client = createApiClient({ fetchImpl });
    const result = await client.listRepoPulls('r1');
    expect(result).toEqual([{ number: 7 }]);
    expect(calls[0][0]).toBe('/api/repos/r1/pulls?filter=all');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });

  it('passes a filter through to the pull-request list endpoint', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    await client.listRepoPulls('r1', 'mine');
    expect(calls[0][0]).toBe('/api/repos/r1/pulls?filter=mine');
  });

  it("lists a repository's work items with no filter", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ id: 5 }]));
    const client = createApiClient({ fetchImpl });
    const result = await client.listRepoWorkItems('r1');
    expect(result).toEqual([{ id: 5 }]);
    expect(calls[0][0]).toBe('/api/repos/r1/work-items');
  });

  it("lists a repository's work items with a filter, dropping blanks", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ id: 5 }]));
    const client = createApiClient({ fetchImpl });
    await client.listRepoWorkItems('r1', {
      assignedTo: 'all',
      state: 'Active',
      area: ' Proj\\Team ',
      iteration: '',
      tag: 'GSI',
    });
    expect(calls[0][0]).toBe(
      '/api/repos/r1/work-items?assignedTo=all&state=Active&area=Proj%5CTeam&tag=GSI',
    );
  });

  it("lists a repository work item's comments", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse(['one', 'two']));
    const client = createApiClient({ fetchImpl });
    const result = await client.listRepoWorkItemComments('r1', 5);
    expect(result).toEqual(['one', 'two']);
    expect(calls[0][0]).toBe('/api/repos/r1/work-items/5/comments');
  });

  it("lists a repository's issues with the default and an explicit filter", async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ number: 3 }]));
    const client = createApiClient({ fetchImpl });
    await client.listRepoIssues('r1');
    expect(calls[0][0]).toBe('/api/repos/r1/issues?filter=all');
    await client.listRepoIssues('r1', 'mine');
    expect(calls[1][0]).toBe('/api/repos/r1/issues?filter=mine');
  });

  it('creates a review feature from a pull request via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.createPrFeature('r1', 42);
    const [url, init] = calls[0];
    expect(url).toBe('/api/repos/r1/pulls');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(
      JSON.stringify({ number: 42, parentFeatureId: null, parentGroupId: null }),
    );
  });
  it('passes import-only and saved review setup through both PR import transports', async () => {
    const options = { autoReview: false, reviewOptions: { model: 'named', perspectiveIds: ['business'], skillIds: ['s1'], businessContext: 'Keep existing entitlements.' } };
    const plain = mockFetch(jsonResponse({ id: 'f1' }));
    await createApiClient({ fetchImpl: plain.fetchImpl }).createPrFeature('r1', 42, null, null, options);
    expect(JSON.parse(plain.calls[0][1]?.body as string)).toEqual({
      number: 42, parentFeatureId: null, parentGroupId: null, ...options,
    });
    const streamed = mockFetch(streamResponse(['{"type":"done","feature":{"id":"f2"}}\n']));
    await createApiClient({ fetchImpl: streamed.fetchImpl }).createPrFeatureStreamed('r1', 43, () => {}, 'parent', 'group', options);
    expect(JSON.parse(streamed.calls[0][1]?.body as string)).toEqual({
      number: 43, parentFeatureId: 'parent', parentGroupId: 'group', ...options,
    });
  });

  it('nests a review feature under a parent feature when given one', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f2' }));
    const client = createApiClient({ fetchImpl });
    await client.createPrFeature('r1', 42, 'parent-1');
    expect(calls[0][1]?.body).toBe(
      JSON.stringify({ number: 42, parentFeatureId: 'parent-1', parentGroupId: null }),
    );
  });

  it('places a review feature inside a subcategory group when given one', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'f3' }));
    const client = createApiClient({ fetchImpl });
    await client.createPrFeature('r1', 42, null, 'grp-9');
    expect(calls[0][1]?.body).toBe(
      JSON.stringify({ number: 42, parentFeatureId: null, parentGroupId: 'grp-9' }),
    );
  });

  it('streams checkout status and resolves with the feature on done', async () => {
    const chunks = [
      '{"type":"status","phase":"favouriting","message":"Marking as favourite…"}\n',
      '\n',
      '{"type":"status","phase":"fetching","message":"Fetching…"}\n',
      '{"type":"done","feature":{"id":"f9"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const statuses: Array<{ phase: string; message: string }> = [];
    const feature = await client.createPrFeatureStreamed(
      'r1',
      42,
      (s) => statuses.push(s),
      'parent-1',
    );
    expect(calls[0][0]).toBe('/api/repos/r1/pulls/stream');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(
      JSON.stringify({ number: 42, parentFeatureId: 'parent-1', parentGroupId: null }),
    );
    expect(statuses).toEqual([
      { phase: 'favouriting', message: 'Marking as favourite…' },
      { phase: 'fetching', message: 'Fetching…' },
    ]);
    expect(feature).toEqual({ feature: { id: 'f9' }, alreadyImported: false });
  });

  it('reports alreadyImported when the streamed done event flags a reused review', async () => {
    const chunks = [
      '{"type":"done","feature":{"id":"f9"},"alreadyImported":true}',
    ];
    const fetchImpl: FetchLike = async () => streamResponse(chunks);
    const client = createApiClient({ fetchImpl });
    const result = await client.createPrFeatureStreamed('r1', 42, () => {});
    expect(result).toEqual({ feature: { id: 'f9' }, alreadyImported: true });
  });

  it('rejects with the streamed error message when checkout fails', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse([
        '{"type":"error","status":422,"error":{"error":{"message":"branch gone"}}}\n',
      ]);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.createPrFeatureStreamed('r1', 42, () => {}),
    ).rejects.toThrow('branch gone');
  });

  it('rejects with a fallback message when the error carries a blank message', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse([
        '{"type":"error","status":500,"error":{"error":{"message":"   "}}}\n',
      ]);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.createPrFeatureStreamed('r1', 42, () => {}),
    ).rejects.toThrow('Failed to check out the pull request.');
  });

  it('rejects with a fallback message when the error carries no body', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse(['{"type":"error","status":500}']);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.createPrFeatureStreamed('r1', 42, () => {}),
    ).rejects.toThrow('Failed to check out the pull request.');
  });

  it('rejects when the stream ends without a done event', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse([
        '{"type":"status","phase":"fetching","message":"Fetching…"}\n   ',
      ]);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.createPrFeatureStreamed('r1', 42, () => {}),
    ).rejects.toThrow('did not complete');
  });

  it('propagates a non-OK streamed checkout response as an ApiError', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ error: { message: 'nope' } }, 500);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.createPrFeatureStreamed('r1', 42, () => {}),
    ).rejects.toThrow('nope');
  });

  it('raises an ApiError when the streamed checkout has no body', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({});
    const client = createApiClient({ fetchImpl });
    await expect(
      client.createPrFeatureStreamed('r1', 42, () => {}),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('reads a PR review for a feature', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.getPrReview('f1');
    expect(result).toEqual({ featureId: 'f1' });
    expect(calls[0][0]).toBe('/api/features/f1/pr-review');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });

  it('reads a review board for a feature', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.getReviewBoard('f1');
    expect(result).toEqual({ featureId: 'f1' });
    expect(calls[0][0]).toBe('/api/features/f1/review-board');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });
  it('starts deferred evidence preparation only on explicit request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1', analysisDeferred: false }));
    expect(await createApiClient({ fetchImpl }).preparePrReview('f1')).toEqual({ featureId: 'f1', analysisDeferred: false });
    expect(calls[0][0]).toBe('/api/features/f1/pr-review/prepare');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe('{}');
  });
  it('pins durable grouping and disposition decisions to the exact run assessment', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const decision = { expectedRunId: 'run', expectedAssessmentRevision: 4, action: 'merge' as const,
      groupIds: ['g1', 'g2'], reason: 'Same changed cause and correction.' };
    expect(await createApiClient({ fetchImpl }).manageReviewBoardFindings('f1', decision)).toEqual({ featureId: 'f1' });
    expect(calls[0][0]).toBe('/api/features/f1/review-board/findings');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual(decision);
  });
  it('reads live discussion and durable publication records and reconciles without resending a comment', async () => {
    const discussion = mockFetch(jsonResponse({ matches: {}, warnings: ['Partial thread access'] }));
    expect(await createApiClient({ fetchImpl: discussion.fetchImpl }).getReviewBoardDiscussion('f1')).toEqual({
      matches: {}, warnings: ['Partial thread access'],
    });
    expect(discussion.calls[0][0]).toBe('/api/features/f1/review-board/discussion');
    const records = mockFetch(jsonResponse([{ key: 'operation', status: 'uncertain' }]));
    expect(await createApiClient({ fetchImpl: records.fetchImpl }).getReviewBoardPublications('f1')).toEqual([{ key: 'operation', status: 'uncertain' }]);
    expect(records.calls[0][0]).toBe('/api/features/f1/review-board/publications');
    const reconciled = mockFetch(jsonResponse({ key: 'operation', status: 'posted' }));
    expect(await createApiClient({ fetchImpl: reconciled.fetchImpl }).reconcileReviewBoardPublication('f1', 'operation')).toEqual({
      key: 'operation', status: 'posted',
    });
    expect(reconciled.calls[0][0]).toBe('/api/features/f1/review-board/publications/reconcile');
    expect(reconciled.calls[0][1]?.method).toBe('POST');
    expect(reconciled.calls[0][1]?.body).toBe('{"key":"operation"}');
  });
  it('prepares immutable per-review options and explicitly cancels a review run', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    const options = { model: 'named-model', perspectiveIds: ['business'], skillIds: ['s1'], businessContext: 'Keep existing entitlements.' };
    expect(await client.configureReviewBoard('f1', options)).toEqual({ featureId: 'f1' });
    expect(calls[0][0]).toBe('/api/features/f1/review-board/options');
    expect(calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(calls[0][1]?.body as string)).toEqual(options);
    await client.cancelReviewBoard('f1');
    expect(calls[1][0]).toBe('/api/features/f1/review-board/cancel');
    expect(calls[1][1]?.method).toBe('POST');
    expect(calls[1][1]?.body).toBe('{}');
  });
  it('restores and settles durable import review queue entries', async () => {
    const pending = mockFetch(jsonResponse(['f1']));
    expect(await createApiClient({ fetchImpl: pending.fetchImpl }).getPendingReviewBoards()).toEqual(['f1']);
    expect(pending.calls[0][0]).toBe('/api/review-board/queue');
    const settled = mockFetch(jsonResponse({ settled: true }));
    await createApiClient({ fetchImpl: settled.fetchImpl }).settleReviewBoardQueue('f1');
    expect(settled.calls[0][0]).toBe('/api/features/f1/review-board/queue/settle');
    expect(settled.calls[0][1]?.method).toBe('POST');
  });

  it('analyzes a review board via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.analyzeReviewBoard('f1');
    expect(result).toEqual({ featureId: 'f1' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/review-board/analyze');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('analyzes a single review perspective via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        perspectiveId: 'security',
        perspective: { id: 'security' },
        skipped: false,
        skipReason: null,
        summary: null,
        rationale: [],
        checks: [],
      }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.analyzeReviewBoardPerspective('f1', 'security');
    expect(result.perspectiveId).toBe('security');
    const [url, init] = calls[0];
    expect(url).toBe(
      '/api/features/f1/review-board/perspectives/security/analyze',
    );
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('chats with the review agent via a JSON POST with perspective and messages', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ answer: 'Because.' }));
    const client = createApiClient({ fetchImpl });
    const messages = [{ role: 'user' as const, content: 'Why?' }];
    const reply = await client.chatReviewBoard('f1', 'security', messages);
    expect(reply).toEqual({ answer: 'Because.' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/review-board/chat');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ perspectiveId: 'security', messages, context: null }),
    );
  });

  it('forwards the analysed-perspective context to the chat endpoint', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ answer: 'Line 42.' }));
    const client = createApiClient({ fetchImpl });
    const messages = [{ role: 'user' as const, content: 'Where?' }];
    const context = { status: 'warning' as const, risk: 'high' as const, findings: [] };
    await client.chatReviewBoard('f1', 'security', messages, context);
    const [, init] = calls[0];
    expect(init?.body).toBe(
      JSON.stringify({ perspectiveId: 'security', messages, context }),
    );
  });

  it('refreshes a PR review via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.refreshPrReview('f1');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/refresh');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('takes the latest for a PR review via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.pullLatestPrReview('f1');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/pull-latest');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('retries a single PR review step via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.retryPrReviewStep('f1', 'changeGraph');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/steps/changeGraph/retry');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('explains a PR review file via a JSON POST with the path', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ featureId: 'f1' }));
    const client = createApiClient({ fetchImpl });
    await client.explainPrReviewFile('f1', 'src/a.ts');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/files/explain');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ path: 'src/a.ts' }));
  });

  it('gets a PR review file content via a GET with the encoded path', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ path: 'src/a b.ts', content: 'line1\nline2' }),
    );
    const client = createApiClient({ fetchImpl });
    const res = await client.getPrReviewFileContent('f1', 'src/a b.ts');
    expect(res).toEqual({ path: 'src/a b.ts', content: 'line1\nline2' });
    const [url, init] = calls[0];
    expect(url).toBe(
      '/api/features/f1/pr-review/files/content?path=src%2Fa%20b.ts',
    );
    expect(init?.method).toBeUndefined();
  });

  it('chats about a change graph via a JSON POST with category and messages', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ answer: 'Two files.' }));
    const client = createApiClient({ fetchImpl });
    const messages = [{ role: 'user' as const, content: 'What changed?' }];
    const reply = await client.chatPrReviewGraph('f1', 'code', messages);
    expect(reply).toEqual({ answer: 'Two files.' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/graph-chat');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ category: 'code', messages }));
  });

  it('lists PR review comments for a feature', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([]));
    const client = createApiClient({ fetchImpl });
    const threads = await client.listPrReviewComments('f1');
    expect(threads).toEqual([]);
    expect(calls[0][0]).toBe('/api/features/f1/pr-review/comments');
    expect(calls[0][1]?.method ?? 'GET').toBe('GET');
  });

  it('adds a PR review comment via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 't1' }));
    const client = createApiClient({ fetchImpl });
    await client.addPrReviewComment('f1', {
      path: 'src/a.ts',
      line: 4,
      body: 'nit',
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/comments');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ path: 'src/a.ts', line: 4, body: 'nit' }),
    );
  });

  it('sets a PR review comment status via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 't1' }));
    const client = createApiClient({ fetchImpl });
    await client.setPrReviewCommentStatus('f1', 't1', 'resolved');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/comments/t1/status');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ status: 'resolved' }));
  });

  it('toggles a PR review comment reaction via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        id: 'c1', author: null, authorAvatarUrl: null, body: '', createdAt: null,
        reactions: [{ content: 'THUMBS_UP', count: 1, viewerReacted: true }],
      }),
    );
    const client = createApiClient({ fetchImpl });
    const updated = await client.reactPrReviewComment('f1', 't1', 'c1', 'THUMBS_UP', true);
    expect(updated.reactions).toEqual([
      { content: 'THUMBS_UP', count: 1, viewerReacted: true },
    ]);
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/comments/t1/comments/c1/reactions');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ content: 'THUMBS_UP', on: true }));
  });

  it('approves a PR review via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ approved: true, state: 'approved' }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.approvePrReview('f1', { expectedHeadSha: 'sha-a' });
    expect(result).toEqual({ approved: true, state: 'approved' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/approve');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ expectedHeadSha: 'sha-a' }));
  });

  it('exports a PR review into the description via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ updated: true, url: 'https://example/pr/7' }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.exportPrReviewDescription('f1');
    expect(result).toEqual({ updated: true, url: 'https://example/pr/7' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/pr-review/export-description');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('pins approval to the commit the user reviewed', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ approved: true, state: 'approved' }));
    await createApiClient({ fetchImpl }).approvePrReview('f1', { expectedHeadSha: 'reviewed-sha' });
    expect(calls[0][1]?.body).toBe(JSON.stringify({ expectedHeadSha: 'reviewed-sha' }));
  });

  it('lists managed worktrees via GET', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse([
        { path: '/w/app-pr-7', branch: 'pr-7', repoId: 'r1', repoName: 'app', pullNumber: 7 },
      ]),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.listWorktrees();
    expect(result).toHaveLength(1);
    expect(calls[0][0]).toBe('/api/worktrees');
  });

  it('removes a worktree via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ removed: true }));
    const client = createApiClient({ fetchImpl });
    const result = await client.removeWorktree('/w/app-pr-7');
    expect(result).toEqual({ removed: true });
    const [url, init] = calls[0];
    expect(url).toBe('/api/worktrees/remove');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ path: '/w/app-pr-7' }));
  });

  it('starts a GitHub device-flow sign-in via a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ userCode: 'ABCD-1234' }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.githubSignInStart();
    expect(result).toEqual({ userCode: 'ABCD-1234' });
    expect(calls[0][0]).toBe('/api/github/signin/start');
    expect(calls[0][1]?.method).toBe('POST');
  });

  it('polls a GitHub device-flow sign-in with the device code', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ status: 'success' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.githubSignInPoll('dev-code');
    expect(result).toEqual({ status: 'success' });
    expect(calls[0][0]).toBe('/api/github/signin/poll');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ deviceCode: 'dev-code' }));
  });

  it('signs out of GitHub', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ authenticated: false, login: null }),
    );
    const client = createApiClient({ fetchImpl });
    const result = await client.githubSignOut();
    expect(result).toEqual({ authenticated: false, login: null });
    expect(calls[0][0]).toBe('/api/github/signout');
    expect(calls[0][1]?.method).toBe('POST');
  });

  it('lists saved GitHub accounts and targets sign-out without replacing the other account', async () => {
    const accounts = [{ login: 'personal', active: true }, { login: 'work_company', active: false }];
    const { fetchImpl, calls } = mockFetch(jsonResponse(accounts));
    const client = createApiClient({ fetchImpl });
    expect(await client.listGithubAccounts()).toEqual(accounts);
    expect(calls[0][0]).toBe('/api/github/accounts');
    await client.githubSignOut('work_company');
    expect(calls[1][1]?.body).toBe(JSON.stringify({ login: 'work_company' }));
  });

  it('reports an invalid account-list response instead of crashing the account picker', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({}));
    await expect(createApiClient({ fetchImpl }).listGithubAccounts()).rejects.toThrow('unexpected response');
  });

  it('surfaces the server error message on ApiError', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse({ error: { message: 'no access to org' } }, 403),
    );
    const client = createApiClient({ fetchImpl });
    await expect(client.listRepoPulls('r1')).rejects.toMatchObject({
      status: 403,
      message: 'no access to org',
    });
  });

  it('falls back to a generic message when the error body has no message', async () => {
    const response = {
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('not json');
      },
    } as unknown as Response;
    const client = createApiClient({ fetchImpl: async () => response });
    await expect(client.listFeatures()).rejects.toMatchObject({
      status: 500,
      message: 'Request failed: /features',
    });
  });

  it('sends an operation key header on keyed creates only', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'x' }));
    const client = createApiClient({ fetchImpl });
    await client.createFeature({ name: 'n', description: 'd' }, { operationKey: 'op-feature-1' });
    await client.createTerminalSession('f1', { prompt: 'p' }, { operationKey: 'op-session-1' });
    await client.attachAgent('f1', 'a1', { operationKey: 'op-attach-1' });
    await client.attachAgent('f1', 'a1');
    expect(calls[0][1]?.headers).toEqual({
      'Content-Type': 'application/json',
      'Idempotency-Key': 'op-feature-1',
    });
    expect(calls[1][1]?.headers).toMatchObject({ 'Idempotency-Key': 'op-session-1' });
    expect(calls[2][1]?.headers).toMatchObject({ 'Idempotency-Key': 'op-attach-1' });
    expect(calls[3][1]?.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('exposes the backend error code on ApiError', async () => {
    const withCode = jsonResponse({ error: { message: 'busy', code: 'operation_pending' } }, 409);
    const client = createApiClient({ fetchImpl: async () => withCode });
    await expect(client.listFeatures()).rejects.toMatchObject({
      status: 409,
      message: 'busy',
      code: 'operation_pending',
    });
    const noCode = jsonResponse({ error: { message: 'bad' } }, 400);
    const plain = createApiClient({ fetchImpl: async () => noCode });
    const error = await plain.listFeatures().catch((e: unknown) => e);
    expect((error as ApiError).code).toBeUndefined();
  });
  it('lists automations and reads one', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ automations: [], subagents: [] }),
    );
    const client = createApiClient({ fetchImpl });
    await client.listAutomations();
    await client.getAutomation('a1');
    expect(calls[0][0]).toBe('/api/automations');
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[1][0]).toBe('/api/automations/a1');
  });

  it('creates an automation with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'a1' }));
    const client = createApiClient({ fetchImpl });
    await client.createAutomation({
      name: 'Watch',
      mode: 'long',
      check: { type: 'shell', command: 'echo' },
      condition: { type: 'always' },
      action: { type: 'report', prompt: 'go' },
    });
    expect(calls[0][0]).toBe('/api/automations');
    expect(calls[0][1]?.method).toBe('POST');
  });

  it('drives automation lifecycle routes', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'a1' }));
    const client = createApiClient({ fetchImpl });
    await client.pauseAutomation('a1');
    await client.resumeAutomation('a1');
    await client.cancelAutomation('a1');
    await client.runAutomation('a1', {
      uncertaintyAcknowledgement: {
        snapshotRunIds: ['r1', 'r2'],
        targetRunIds: ['r1'],
      },
    });
    await client.updateAutomationInterval('a1', 300_000);
    await client.deleteAutomation('a1');
    expect(calls.map((c) => `${c[1]?.method ?? 'GET'} ${c[0]}`)).toEqual([
      'POST /api/automations/a1/pause',
      'POST /api/automations/a1/resume',
      'POST /api/automations/a1/cancel',
      'POST /api/automations/a1/run',
      'POST /api/automations/a1/interval',
      'DELETE /api/automations/a1',
    ]);
    expect(calls[3][1]?.body).toBe(
      JSON.stringify({
        uncertaintyAcknowledgement: {
          snapshotRunIds: ['r1', 'r2'],
          targetRunIds: ['r1'],
        },
      }),
    );
    expect(calls[4][1]?.body).toBe(JSON.stringify({ intervalMs: 300_000 }));
  });

  it('posts an empty body for a default run-now request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'a1' }));
    const client = createApiClient({ fetchImpl });

    await client.runAutomation('a1');

    expect(calls[0][0]).toBe('/api/automations/a1/run');
    expect(calls[0][1]?.body).toBe(JSON.stringify({}));
  });
});

/** Build a streaming Response whose body yields the given text chunks. */
function streamResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
    body: {
      getReader() {
        return {
          read: async () =>
            i < chunks.length
              ? { done: false, value: encoder.encode(chunks[i++]) }
              : { done: true, value: undefined },
        };
      },
    },
  } as unknown as Response;
}

describe('analyzeReviewBoardPerspectives (NDJSON stream)', () => {
  it('delivers each newline-delimited event and ignores blank lines', async () => {
    const chunks = [
      '{"type":"analyzing","perspectiveId":"security"}\n',
      '\n',
      '{"type":"analyzed","analysis":{"perspectiveId":"security"}}\n',
      '{"type":"failed","perspectiveId":"perf","error":"boom"}\n',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.analyzeReviewBoardPerspectives('f1', (e) => events.push(e));
    expect(calls[0][0]).toBe(
      '/api/features/f1/review-board/analyze-perspectives',
    );
    expect(calls[0][1]?.method).toBe('POST');
    expect(events).toEqual([
      { type: 'analyzing', perspectiveId: 'security' },
      { type: 'analyzed', analysis: { perspectiveId: 'security' } },
      { type: 'failed', perspectiveId: 'perf', error: 'boom' },
    ]);
  });

  it('handles events split across chunk boundaries and a newline-less tail', async () => {
    const chunks = [
      '{"type":"analyzing","perspec',
      'tiveId":"a"}\n{"type":"analyzing","perspectiveId":"b"}',
    ];
    const fetchImpl: FetchLike = async () => streamResponse(chunks);
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.analyzeReviewBoardPerspectives(
      'f1',
      (e) => events.push(e),
      new AbortController().signal,
    );
    expect(events).toEqual([
      { type: 'analyzing', perspectiveId: 'a' },
      { type: 'analyzing', perspectiveId: 'b' },
    ]);
  });

  it('ignores a blank tail after the final newline', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse(['{"type":"analyzing","perspectiveId":"a"}\n   ']);
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.analyzeReviewBoardPerspectives('f1', (e) => events.push(e));
    expect(events).toEqual([{ type: 'analyzing', perspectiveId: 'a' }]);
  });

  it('throws an ApiError when the stream request is not ok', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ error: { message: 'nope' } }, 500);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.analyzeReviewBoardPerspectives('f1', () => {}),
    ).rejects.toThrow('nope');
    const hooks = { onSent: vi.fn(), onResponse: vi.fn() };
    await expect(
      client.streamReviewBoardRun('f1', () => {}, undefined, hooks),
    ).rejects.toThrow('nope');
    expect(hooks.onSent).toHaveBeenCalledOnce();
    expect(hooks.onResponse).not.toHaveBeenCalled();
  });

  it('reports when a stream request is sent and when the server answered', async () => {
    const order: string[] = [];
    const fetchImpl: FetchLike = async () => {
      order.push('fetch');
      return streamResponse(['{"type":"heartbeat","at":"t"}\n']);
    };
    const client = createApiClient({ fetchImpl });
    const hooks = { onSent: () => order.push('sent'), onResponse: () => order.push('response') };
    await client.analyzeReviewBoardPerspectives('f1', () => order.push('event'), undefined, hooks);
    await client.streamReviewBoardRun('f1', () => order.push('event'), undefined, hooks);
    expect(order).toEqual(['sent', 'fetch', 'response', 'event', 'sent', 'fetch', 'response', 'event']);
  });

  it('throws an ApiError when the response has no stream body', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({});
    const client = createApiClient({ fetchImpl });
    await expect(
      client.analyzeReviewBoardPerspectives('f1', () => {}),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('reattaches to the running review with a GET that starts no work', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(['{"type":"heartbeat","at":"t"}\n{"type":"done","status":"completed"}\n']);
    };
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    const controller = new AbortController();
    await client.streamReviewBoardRun('f1', (e) => events.push(e), controller.signal);
    await client.streamReviewBoardRun('f1', () => {});
    expect(calls[0][0]).toBe('/api/features/f1/review-board/run/stream');
    expect(calls[0][1]).toEqual({ signal: controller.signal });
    expect(calls[1][1]).toEqual({});
    expect(events).toEqual([{ type: 'heartbeat', at: 't' }, { type: 'done', status: 'completed' }]);
    expect(LONG_REQUEST_METHODS).toContain('streamReviewBoardRun');
  });
});

describe('analyzeRepoInsights (NDJSON stream)', () => {
  it('forwards the abort signal to fetch and propagates cancellation', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<FetchLike>((_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      }),
    );
    const client = createApiClient({ fetchImpl });
    const onEvent = vi.fn();
    const scan = client.analyzeRepoInsights('r1', onEvent, controller.signal);
    const rejection = expect(scan).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    expect(fetchImpl.mock.calls[0][1]?.signal).toBe(controller.signal);
    controller.abort();
    await rejection;
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('delivers each newline-delimited event and ignores blank lines', async () => {
    const chunks = [
      '{"type":"section-analyzing","section":"agents"}\n',
      '\n',
      '{"type":"section-analyzed","section":"agents"}\n',
      '{"type":"section-failed","section":"docs","error":"boom"}\n',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.analyzeRepoInsights('r1', (e) => events.push(e));
    expect(calls[0][0]).toBe('/api/repos/r1/insights/analyze');
    expect(calls[0][1]?.method).toBe('POST');
    expect(events).toEqual([
      { type: 'section-analyzing', section: 'agents' },
      { type: 'section-analyzed', section: 'agents' },
      { type: 'section-failed', section: 'docs', error: 'boom' },
    ]);
  });

  it('handles events split across chunk boundaries and a newline-less tail', async () => {
    const chunks = [
      '{"type":"section-analyzing","sec',
      'tion":"a"}\n{"type":"section-analyzing","section":"b"}',
    ];
    const fetchImpl: FetchLike = async () => streamResponse(chunks);
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.analyzeRepoInsights(
      'r1',
      (e) => events.push(e),
      new AbortController().signal,
    );
    expect(events).toEqual([
      { type: 'section-analyzing', section: 'a' },
      { type: 'section-analyzing', section: 'b' },
    ]);
  });

  it('ignores a blank tail after the final newline', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse(['{"type":"section-analyzing","section":"a"}\n   ']);
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.analyzeRepoInsights('r1', (e) => events.push(e));
    expect(events).toEqual([{ type: 'section-analyzing', section: 'a' }]);
  });

  it('throws an ApiError when the stream request is not ok', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ error: { message: 'nope' } }, 500);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.analyzeRepoInsights('r1', () => {}),
    ).rejects.toThrow('nope');
  });

  it('throws an ApiError when the response has no stream body', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({});
    const client = createApiClient({ fetchImpl });
    await expect(
      client.analyzeRepoInsights('r1', () => {}),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('agent client', () => {
  it('lists the agent catalog via GET /agents', async () => {
    const catalog = [
      { manifest: { id: 'review-board' }, usage: { runs: 0 }, attachmentCount: 0 },
    ];
    const { fetchImpl, calls } = mockFetch(jsonResponse(catalog));
    const client = createApiClient({ fetchImpl });
    await expect(client.listAgents()).resolves.toEqual(catalog);
    expect(calls[0][0]).toBe('/api/agents');
  });

  it('reads one agent and encodes its id', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ manifest: { id: 'a/b' } }));
    const client = createApiClient({ fetchImpl });
    await client.getAgent('a/b');
    expect(calls[0][0]).toBe('/api/agents/a%2Fb');
  });

  it('lists a feature’s attached agents', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ id: 'att1' }]));
    const client = createApiClient({ fetchImpl });
    const result = await client.listFeatureAgents('f1');
    expect(result).toEqual([{ id: 'att1' }]);
    expect(calls[0][0]).toBe('/api/features/f1/agents');
  });

  it('lists the agents still available to attach', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse([{ manifest: { id: 'x' } }]));
    const client = createApiClient({ fetchImpl });
    await client.listAvailableAgents('f1');
    expect(calls[0][0]).toBe('/api/features/f1/agents/available');
  });

  it('attaches an agent with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'att1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.attachAgent('f1', 'review-board');
    expect(result).toEqual({ id: 'att1' });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/agents');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ agentId: 'review-board' }));
  });

  it('detaches an agent with a DELETE request', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'att1' }));
    const client = createApiClient({ fetchImpl });
    const result = await client.detachAgent('att1');
    expect(result).toEqual({ id: 'att1' });
    expect(calls[0][0]).toBe('/api/agents/attachments/att1');
    expect(calls[0][1]?.method).toBe('DELETE');
  });
});

describe('new task client', () => {
  it('reads the current run via GET', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ run: null }));
    const client = createApiClient({ fetchImpl });
    await expect(client.getNewTask('f1', 'att1')).resolves.toEqual({
      run: null,
    });
    expect(calls[0][0]).toBe('/api/features/f1/new-task/att1');
  });

  it('reads a file diff via GET with an encoded path query', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ path: 'src/a b.ts', diff: 'D', content: 'C' }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(
      client.getNewTaskFileDiff('f1', 'att1', 'src/a b.ts'),
    ).resolves.toEqual({ path: 'src/a b.ts', diff: 'D', content: 'C' });
    expect(calls[0][0]).toBe(
      '/api/features/f1/new-task/att1/file-diff?path=src%2Fa%20b.ts',
    );
  });

  it('saves inputs with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'att1' }));
    const client = createApiClient({ fetchImpl });
    await client.saveNewTaskInputs('f1', 'att1', {
      problem: 'P',
      context: 'C',
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/new-task/att1/inputs');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ problem: 'P', context: 'C' }));
  });

  it('streams plan events, forwards options and the abort signal', async () => {
    const chunks = [
      '{"type":"activity","phase":"planning","line":"reading code"}\n',
      '{"type":"done","run":{"id":"att1","status":"planned"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    const events: unknown[] = [];
    await client.planNewTask('f1', 'att1', (e) => events.push(e), signal, {
      baseBranch: 'main',
      suggestion: 'be specific',
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/new-task/att1/plan');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(init?.body).toBe(
      JSON.stringify({ baseBranch: 'main', suggestion: 'be specific' }),
    );
    expect(events).toEqual([
      { type: 'activity', phase: 'planning', line: 'reading code' },
      { type: 'done', run: { id: 'att1', status: 'planned' } },
    ]);
  });

  it('plans without a signal or options', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(['{"type":"done","run":{"id":"att1"}}']);
    };
    const client = createApiClient({ fetchImpl });
    await client.planNewTask('f1', 'att1', () => {});
    expect(calls[0][1]?.signal).toBeUndefined();
    expect(calls[0][1]?.body).toBe(JSON.stringify({}));
  });

  it('streams implement events line by line', async () => {
    const chunks = [
      '{"type":"activity","phase":"implementing","line":"edit"}\n',
      '\n',
      '{"type":"done","run":{"id":"att1","status":"pr-created"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.implementNewTask('f1', 'att1', (e) => events.push(e));
    expect(calls[0][0]).toBe('/api/features/f1/new-task/att1/implement');
    expect(calls[0][1]?.method).toBe('POST');
    expect(events).toEqual([
      { type: 'activity', phase: 'implementing', line: 'edit' },
      { type: 'done', run: { id: 'att1', status: 'pr-created' } },
    ]);
  });

  it('forwards the abort signal and reads a newline-less tail', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse(['{"type":"failed","error":"boom"}']);
    const client = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    const events: unknown[] = [];
    await client.implementNewTask('f1', 'att1', (e) => events.push(e), signal);
    expect(events).toEqual([{ type: 'failed', error: 'boom' }]);
  });

  it('throws an ApiError when the implement request is not ok', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ error: { message: 'nope' } }, 500);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.implementNewTask('f1', 'att1', () => {}),
    ).rejects.toThrow('nope');
  });

  it('throws an ApiError when the implement response has no stream body', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({});
    const client = createApiClient({ fetchImpl });
    await expect(
      client.implementNewTask('f1', 'att1', () => {}),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('reconnects to a live run over GET and streams its events', async () => {
    const chunks = [
      '{"type":"activity","phase":"implementing","line":"resuming"}\n',
      '{"type":"done","run":{"id":"att1","status":"pr-created"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    const events: unknown[] = [];
    await client.streamNewTask('f1', 'att1', (e) => events.push(e), signal);
    expect(calls[0][0]).toBe('/api/features/f1/new-task/att1/stream');
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[0][1]?.body).toBeUndefined();
    expect(calls[0][1]?.signal).toBe(signal);
    expect(events).toEqual([
      { type: 'activity', phase: 'implementing', line: 'resuming' },
      { type: 'done', run: { id: 'att1', status: 'pr-created' } },
    ]);
  });

  it('reconnects without a signal', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse([]);
    };
    const client = createApiClient({ fetchImpl });
    await client.streamNewTask('f1', 'att1', () => {});
    expect(calls[0][1]?.signal).toBeUndefined();
  });

  it('cancels a run with a JSON POST and returns the reset run', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ cancelled: true, run: { id: 'att1', status: 'draft' } }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(client.cancelNewTask('f1', 'att1')).resolves.toEqual({
      cancelled: true,
      run: { id: 'att1', status: 'draft' },
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/new-task/att1/cancel');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('refines the plan with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ reply: 'ok', run: { id: 'att1', plan: 'NEW' } }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(
      client.refineNewTask(
        'f1',
        'att1',
        [{ role: 'user', content: 'why?' }],
        'rewrite it',
      ),
    ).resolves.toEqual({ reply: 'ok', run: { id: 'att1', plan: 'NEW' } });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/new-task/att1/refine');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({
        history: [{ role: 'user', content: 'why?' }],
        message: 'rewrite it',
      }),
    );
  });

  it('applies a refined plan with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ run: { id: 'att1', plan: 'APPLIED' } }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(
      client.applyRefinedNewTaskPlan('f1', 'att1', 'APPLIED'),
    ).resolves.toEqual({ run: { id: 'att1', plan: 'APPLIED' } });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/new-task/att1/apply-plan');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ plan: 'APPLIED' }));
  });

  it('clarifies the problem statement with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ improvedProblem: 'Clear ask', missingInfo: ['files'] }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(
      client.clarifyNewTask('f1', 'att1', 'make it faster', 'the list'),
    ).resolves.toEqual({ improvedProblem: 'Clear ask', missingInfo: ['files'] });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/new-task/att1/clarify');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ problem: 'make it faster', context: 'the list' }),
    );
  });

  it('reads the planning console tail, with and without a cancel signal', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => { calls.push([input, init]); return jsonResponse({ text: '> hi' }); };
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    await expect(client.getNewTaskConsole('f1', 'att1', 's 1', controller.signal)).resolves.toEqual({ text: '> hi' });
    expect(calls[0][0]).toBe('/api/features/f1/new-task/att1/console?sessionId=s%201');
    expect(calls[0][1]?.signal).toBeDefined();
    await client.getNewTaskConsole('f1', 'att1', 's1');
    expect(calls[1][0]).toBe('/api/features/f1/new-task/att1/console?sessionId=s1');
  });

  it('runs a live-plan turn and adopts the agreed plan', async () => {
    const live = { title: 'T', summary: null, problem: null, plan: '## Goal', suggestions: [] };
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return jsonResponse(input.endsWith('adopt-plan') ? { run: { id: 'att1' } } : live);
    };
    const client = createApiClient({ fetchImpl });
    const controller = new AbortController();
    await expect(client.livePlanNewTask('f1', 'att1', { sessionId: 's1', previousPlan: 'old' }, controller.signal)).resolves.toEqual(live);
    expect(calls[0][0]).toBe('/api/features/f1/new-task/att1/live-plan');
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][1]?.body).toBe(JSON.stringify({ sessionId: 's1', previousPlan: 'old' }));
    await client.livePlanNewTask('f1', 'att1', { notes: 'n' });
    expect(calls[1][1]?.body).toBe(JSON.stringify({ notes: 'n' }));
    await expect(client.adoptNewTaskPlan('f1', 'att1', { problem: 'P', plan: '## Goal' })).resolves.toEqual({ run: { id: 'att1' } });
    expect(calls[2][0]).toBe('/api/features/f1/new-task/att1/adopt-plan');
    expect(calls[2][1]?.body).toBe(JSON.stringify({ problem: 'P', plan: '## Goal' }));
  });
});

describe('bug bash client', () => {
  it('reads the current run via GET', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ run: null }));
    const client = createApiClient({ fetchImpl });
    await expect(client.getBugBash('f1', 'att1')).resolves.toEqual({
      run: null,
    });
    expect(calls[0][0]).toBe('/api/features/f1/bug-bash/att1');
  });

  it('saves inputs with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'att1' }));
    const client = createApiClient({ fetchImpl });
    await client.saveBugBashInputs('f1', 'att1', {
      featureInfo: 'F',
      setupInfo: 'S',
      otherInfo: 'O',
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/bug-bash/att1/inputs');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ featureInfo: 'F', setupInfo: 'S', otherInfo: 'O' }),
    );
  });

  it('generates prerequisite questions with a JSON POST', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'att1' }));
    const client = createApiClient({ fetchImpl });
    await client.generateBugBashPrerequisites('f1', 'att1');
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/bug-bash/att1/prerequisites');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('saves prerequisite answers with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ id: 'att1' }));
    const client = createApiClient({ fetchImpl });
    await client.saveBugBashPrerequisiteAnswers('f1', 'att1', [
      { id: 'prereq-1', answer: 'yes' },
    ]);
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/bug-bash/att1/prerequisites/answers');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ answers: [{ id: 'prereq-1', answer: 'yes' }] }),
    );
  });

  it('streams generate events and forwards the abort signal', async () => {
    const chunks = [
      '{"type":"activity","phase":"generating","line":"reading code"}\n',
      '{"type":"done","run":{"id":"att1","status":"generated"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    const events: unknown[] = [];
    await client.generateBugBash('f1', 'att1', (e) => events.push(e), signal);
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/bug-bash/att1/generate');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(init?.body).toBe(JSON.stringify({}));
    expect(events).toEqual([
      { type: 'activity', phase: 'generating', line: 'reading code' },
      { type: 'done', run: { id: 'att1', status: 'generated' } },
    ]);
  });

  it('generates without a signal', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(['{"type":"done","run":{"id":"att1"}}']);
    };
    const client = createApiClient({ fetchImpl });
    await client.generateBugBash('f1', 'att1', () => {});
    expect(calls[0][1]?.signal).toBeUndefined();
    expect(calls[0][1]?.body).toBe(JSON.stringify({}));
  });

  it('streams run events line by line, skipping blanks', async () => {
    const chunks = [
      '{"type":"agent","agent":{"id":"tester-1"}}\n',
      '\n',
      '{"type":"done","run":{"id":"att1","status":"reported"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const events: unknown[] = [];
    await client.runBugBash('f1', 'att1', (e) => events.push(e));
    expect(calls[0][0]).toBe('/api/features/f1/bug-bash/att1/run');
    expect(calls[0][1]?.method).toBe('POST');
    expect(events).toEqual([
      { type: 'agent', agent: { id: 'tester-1' } },
      { type: 'done', run: { id: 'att1', status: 'reported' } },
    ]);
  });

  it('forwards the abort signal and reads a newline-less tail', async () => {
    const fetchImpl: FetchLike = async () =>
      streamResponse(['{"type":"failed","error":"boom"}']);
    const client = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    const events: unknown[] = [];
    await client.runBugBash('f1', 'att1', (e) => events.push(e), signal);
    expect(events).toEqual([{ type: 'failed', error: 'boom' }]);
  });

  it('throws an ApiError when the run request is not ok', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse({ error: { message: 'nope' } }, 500);
    const client = createApiClient({ fetchImpl });
    await expect(
      client.runBugBash('f1', 'att1', () => {}),
    ).rejects.toThrow('nope');
  });

  it('throws an ApiError when the response has no stream body', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({});
    const client = createApiClient({ fetchImpl });
    await expect(
      client.runBugBash('f1', 'att1', () => {}),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('reconnects to a live pass over GET and streams its events', async () => {
    const chunks = [
      '{"type":"activity","phase":"running","line":"resuming"}\n',
      '{"type":"done","run":{"id":"att1","status":"reported"}}',
    ];
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse(chunks);
    };
    const client = createApiClient({ fetchImpl });
    const signal = new AbortController().signal;
    const events: unknown[] = [];
    await client.streamBugBash('f1', 'att1', (e) => events.push(e), signal);
    expect(calls[0][0]).toBe('/api/features/f1/bug-bash/att1/stream');
    expect(calls[0][1]?.method).toBeUndefined();
    expect(calls[0][1]?.body).toBeUndefined();
    expect(calls[0][1]?.signal).toBe(signal);
    expect(events).toEqual([
      { type: 'activity', phase: 'running', line: 'resuming' },
      { type: 'done', run: { id: 'att1', status: 'reported' } },
    ]);
  });

  it('reconnects without a signal', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push([input, init]);
      return streamResponse([]);
    };
    const client = createApiClient({ fetchImpl });
    await client.streamBugBash('f1', 'att1', () => {});
    expect(calls[0][1]?.signal).toBeUndefined();
  });

  it('cancels a pass with a JSON POST and returns the reset run', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({
        cancelled: true,
        run: { id: 'att1', status: 'generated' },
      }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(client.cancelBugBash('f1', 'att1')).resolves.toEqual({
      cancelled: true,
      run: { id: 'att1', status: 'generated' },
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/bug-bash/att1/cancel');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
  });

  it('refines the scenarios with a JSON POST body', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ reply: 'done', run: { id: 'att1', status: 'generated' } }),
    );
    const client = createApiClient({ fetchImpl });
    await expect(
      client.refineBugBash('f1', 'att1', [], 'add a scenario'),
    ).resolves.toEqual({
      reply: 'done',
      run: { id: 'att1', status: 'generated' },
    });
    const [url, init] = calls[0];
    expect(url).toBe('/api/features/f1/bug-bash/att1/refine');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({ history: [], message: 'add a scenario' }),
    );
  });
});
