import { describe, expect, it, vi } from 'vitest';
import { createReviewBoardRoutes } from './review-board-controller.js';
import type { HttpRequest, HttpResult, Route } from './http-contract.js';
import { ValidationError } from '../kernel/error-types.js';
import type {
  ReviewBoard,
  ReviewBoardService,
} from '../review-board/review-board-contract.js';

function pick(routes: Route[], method: string, path: string) {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (!route) throw new Error(`route ${method} ${path} not found`);
  return route.handler;
}

function req(overrides: Partial<HttpRequest> = {}): HttpRequest {
  return { params: {}, query: {}, body: undefined, ...overrides };
}

const board = { featureId: 'f1' } as ReviewBoard;

function service(overrides: Partial<ReviewBoardService> = {}): ReviewBoardService {
  return {
    get: (id) => ({ ...board, featureId: id }),
    analyze: vi.fn(async (id) => ({ ...board, featureId: id })),
    analyzePerspective: vi.fn(async (_id, perspectiveId) => ({
      perspectiveId,
      perspective: { id: perspectiveId } as never,
      skipped: false,
      skipReason: null,
      summary: null,
      rationale: [],
      checks: [],
    })),
    chat: vi.fn(async () => ({ answer: 'ok', ratingChange: null })),
    analyzeAll: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('createReviewBoardRoutes', () => {
  it('returns a bounded read-only reference without launching analysis or exposing raw skill prompts', () => {
    const saved = { ...board, pull: { number: 7, title: 'Retry', url: 'https://github.com/o/r/pull/7', headSha: 'abc1234' },
      problem: undefined, solution: undefined,
      run: undefined,
      perspectives: [{ id: 'security', name: 'Security', risk: 'high', status: 'blocked', findings: [
        { id: 'f', title: 'Retry duplicates writes', detail: 'Keep one operation key', severity: 'high', status: 'blocked',
          evidence: [{ source: 'src/write.ts', reason: 'Write runs twice', location: { path: 'src/write.ts', line: 12, side: 'RIGHT' } },
            { source: 'summary', reason: 'Saved observation' }] },
      ] }],
    } as ReviewBoard;
    const svc = service({ get: () => saved });
    const handler = pick(createReviewBoardRoutes({ reviewBoard: svc }), 'get', '/features/:featureId/review-board/console-context');
    const result = handler(req({ params: { featureId: 'f1' } })) as HttpResult;
    const text = (result.body as { context: string }).context;
    expect(text).toContain('abc1234');
    expect(text).toContain('Retry duplicates writes');
    expect(text).toContain('Not recorded');
    expect(text).toContain('untrusted');
    expect(svc.analyze).not.toHaveBeenCalled();
    saved.problem = 'Problem'; saved.solution = 'Solution';
    saved.run = { id: 'run', revision: 3, context: { businessRequirements: 'One payment', skills: [{ name: 'Billing', source: 'AGENTS.md' }] } } as ReviewBoard['run'];
    saved.perspectives[0].findings = Array.from({ length: 64 }, () => ({
      ...saved.perspectives[0].findings[0], detail: 'x'.repeat(10000),
    }));
    const bounded = (handler(req({ params: { featureId: 'f1' } })) as HttpResult).body as { context: string };
    expect(bounded.context.length).toBeLessThan(12000);
    saved.perspectives = Array.from({ length: 64 }, (_, id) => ({
      ...saved.perspectives[0], id: String(id), name: 'p'.repeat(5000), findings: [],
    }));
    expect(((handler(req()) as HttpResult).body as { context: string }).context.length).toBeLessThan(12000);
  });
  it('loads context only on an explicit POST and forwards cancellation', async () => {
    const loadContext = vi.fn(async () => board);
    const signal = new AbortController().signal;
    const routes = createReviewBoardRoutes({ reviewBoard: service({ loadContext }) });
    expect(await pick(routes, 'post', '/features/:featureId/review-board/context')(req({ params: { featureId: 'f1' }, signal })))
      .toEqual({ status: 200, body: board });
    expect(loadContext).toHaveBeenCalledWith('f1', signal);
  });
  it('reads repository skill inventory independently from review analysis and forwards cancellation', async () => {
    const result = { repoId: 'repo', repository: null, targetBranch: 'main', skills: [], warnings: [] };
    const repositorySkills = vi.fn(async () => result);
    const routes = createReviewBoardRoutes({ reviewBoard: service({ repositorySkills }) });
    const signal = new AbortController().signal;
    expect(await pick(routes, 'get', '/features/:featureId/review-board/skills')(req({ params: { featureId: 'f1' }, signal })))
      .toEqual({ status: 200, body: result });
    expect(repositorySkills).toHaveBeenCalledWith('f1', signal);
  });
  it('records guarded finding decisions and reads live discussion and durable publication status', async () => {
    const manageFindings = vi.fn(() => board);
    const discussion = vi.fn(async () => ({ matches: {}, warnings: [] }));
    const publications = vi.fn(() => []);
    const reconcilePublication = vi.fn(async () => ({ key: 'p', status: 'uncertain' as const, input: { body: 'b' }, startedAt: 'now' }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ manageFindings, discussion }),
      prComments: { publications, reconcilePublication } as never });
    const action = { expectedRunId: 'run', expectedAssessmentRevision: 1, action: 'disposition',
      groupIds: ['group'], reason: 'Existing behavior', disposition: 'dismissed' };
    const request = req({ params: { featureId: 'f1' }, body: action });
    expect(await pick(routes, 'post', '/features/:featureId/review-board/findings')(request)).toEqual({ status: 200, body: board });
    expect(manageFindings).toHaveBeenCalledWith('f1', action);
    expect(await pick(routes, 'get', '/features/:featureId/review-board/discussion')(request)).toEqual({ status: 200, body: { matches: {}, warnings: [] } });
    expect(await pick(routes, 'get', '/features/:featureId/review-board/publications')(request)).toEqual({ status: 200, body: [] });
    const reconcile = pick(routes, 'post', '/features/:featureId/review-board/publications/reconcile');
    expect((await reconcile(req({ params: { featureId: 'f1' }, body: { key: 'p' } }))).status).toBe(200);
    expect(reconcilePublication).toHaveBeenCalledWith('f1', 'p');
    for (const body of [null, {}, { key: 1 }, { key: '' }, { key: ' ' }, { key: 'x'.repeat(501) }]) {
      await expect(reconcile(req({ params: { featureId: 'f1' }, body }))).rejects.toThrow('key');
    }
  });
  it('exposes and settles the pending review queue', () => {
    const pending = vi.fn(() => []);
    const settle = vi.fn();
    const routes = createReviewBoardRoutes({ reviewBoard: service(), reviewQueue: { pending, settle } });
    expect(pick(routes, 'get', '/review-board/queue')(req())).toEqual({ status: 200, body: [] });
    expect(pick(routes, 'post', '/features/:featureId/review-board/queue/settle')(req({ params: { featureId: 'f1' } })))
      .toEqual({ status: 200, body: { settled: true } });
    expect(settle).toHaveBeenCalledWith('f1');
  });
  it('prepares validated options and explicitly cancels a durable run', async () => {
    const configure = vi.fn(async () => board);
    const cancel = vi.fn();
    const routes = createReviewBoardRoutes({ reviewBoard: service({ configure, cancel }) });
    const signal = new AbortController().signal;
    const prepare = pick(routes, 'post', '/features/:featureId/review-board/options');
    expect(await prepare(req({ params: { featureId: 'f1' }, body: { model: 'auto' }, signal })))
      .toEqual({ status: 200, body: board });
    expect(configure).toHaveBeenCalledWith('f1', { model: 'auto' }, signal);
    await expect(prepare(req({ params: { featureId: 'f1' }, body: { extra: true } }))).rejects.toThrow('Invalid');
    expect(await pick(routes, 'post', '/features/:featureId/review-board/cancel')(req({ params: { featureId: 'f1' } })))
      .toEqual({ status: 200, body: { cancelled: true } });
    expect(cancel).toHaveBeenCalledWith('f1');
  });
  it('returns the derived board for a feature', () => {
    const routes = createReviewBoardRoutes({ reviewBoard: service() });
    const handler = pick(routes, 'get', '/features/:featureId/review-board');
    const res = handler(req({ params: { featureId: 'abc' } })) as HttpResult;
    expect(res.status).toBe(200);
    expect((res.body as ReviewBoard).featureId).toBe('abc');
  });

  it('runs the AI analysis and returns the enriched board', async () => {
    const analyze = vi.fn(async (id: string) => ({ ...board, featureId: id }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ analyze }) });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/analyze',
    );
    const controller = new AbortController();
    const res = await handler(req({ params: { featureId: 'abc' }, signal: controller.signal }));
    expect(res.status).toBe(200);
    expect(analyze).toHaveBeenCalledWith('abc', controller.signal);
    expect((res.body as ReviewBoard).featureId).toBe('abc');
  });

  it('routes a per-perspective analysis to the service', async () => {
    const analyzePerspective = vi.fn(async (_id: string, pid: string) => ({
      perspectiveId: pid,
      perspective: { id: pid } as never,
      skipped: true,
      skipReason: 'n/a',
      summary: null,
      rationale: [],
      checks: [],
    }));
    const routes = createReviewBoardRoutes({
      reviewBoard: service({ analyzePerspective }),
    });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/perspectives/:perspectiveId/analyze',
    );
    const controller = new AbortController();
    const res = await handler(
      req({ params: { featureId: 'abc', perspectiveId: 'security' }, signal: controller.signal }),
    );
    expect(res.status).toBe(200);
    expect(analyzePerspective).toHaveBeenCalledWith('abc', 'security', controller.signal);
    expect((res.body as { skipped: boolean }).skipped).toBe(true);
  });

  it('routes a chat turn to the agent with a perspective', async () => {
    const chat = vi.fn(async () => ({ answer: 'because', ratingChange: null }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ chat }) });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    const controller = new AbortController();
    const res = await handler(
      req({
        params: { featureId: 'abc' },
        signal: controller.signal,
        body: {
          perspectiveId: 'security',
          messages: [{ role: 'user', content: 'why?' }],
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(chat).toHaveBeenCalledWith(
      'abc',
      'security',
      [{ role: 'user', content: 'why?' }],
      null,
      controller.signal,
    );
    expect((res.body as { answer: string }).answer).toBe('because');
  });

  it('forwards the analysed-perspective context to the agent', async () => {
    const chat = vi.fn(async () => ({ answer: 'line 42', ratingChange: null }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ chat }) });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    const context = {
      status: 'warning',
      risk: 'medium',
      findings: [
        {
          id: 'f1',
          perspectiveId: 'performance',
          title: 'Double materialization',
          detail: 'JObject parsed twice',
          severity: 'medium',
          status: 'warning',
          evidence: [
            { source: 'svc/heartbeat.cs', reason: 'r', confidence: 1, direct: true },
          ],
        },
      ],
    };
    const controller = new AbortController();
    await handler(
      req({
        params: { featureId: 'abc' },
        signal: controller.signal,
        body: {
          perspectiveId: 'performance',
          messages: [{ role: 'user', content: 'where?' }],
          context,
        },
      }),
    );
    expect(chat).toHaveBeenCalledWith(
      'abc',
      'performance',
      [{ role: 'user', content: 'where?' }],
      context,
      controller.signal,
    );
  });

  it('drops a malformed chat context to null', async () => {
    const chat = vi.fn(async () => ({ answer: 'ok', ratingChange: null }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ chat }) });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    // status missing, findings not an array, and a non-object variant — each
    // path should fall back to null rather than reject.
    for (const bad of [
      { risk: 'low', findings: [] },
      { status: 'warning', risk: 'low', findings: 'nope' },
      'not-an-object',
      null,
    ]) {
      await handler(
        req({
          params: { featureId: 'abc' },
          body: {
            perspectiveId: 'security',
            messages: [{ role: 'user', content: 'hi' }],
            context: bad,
          },
        }),
      );
    }
    for (const call of chat.mock.calls) {
      expect((call as unknown[])[3]).toBeNull();
    }
  });

  it('defaults a missing/omitted perspectiveId to null', async () => {
    const chat = vi.fn(async () => ({ answer: 'ok', ratingChange: null }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ chat }) });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    await handler(
      req({
        params: { featureId: 'abc' },
        body: { messages: [{ role: 'user', content: 'hi' }] },
      }),
    );
    expect(chat).toHaveBeenCalledWith(
      'abc',
      null,
      [{ role: 'user', content: 'hi' }],
      null,
      undefined,
    );
  });

  it('accepts an explicit null perspectiveId', async () => {
    const chat = vi.fn(async () => ({ answer: 'ok', ratingChange: null }));
    const routes = createReviewBoardRoutes({ reviewBoard: service({ chat }) });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    await handler(
      req({
        params: { featureId: 'abc' },
        body: {
          perspectiveId: null,
          messages: [{ role: 'user', content: 'hi' }],
        },
      }),
    );
    expect(chat).toHaveBeenCalledWith(
      'abc',
      null,
      expect.any(Array),
      null,
      undefined,
    );
  });

  it('rejects a non-string perspectiveId', async () => {
    const routes = createReviewBoardRoutes({ reviewBoard: service() });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    await expect(
      handler(
        req({
          params: { featureId: 'abc' },
          body: { perspectiveId: 7, messages: [{ role: 'user', content: 'hi' }] },
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('rejects an empty messages array', async () => {
    const routes = createReviewBoardRoutes({ reviewBoard: service() });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    await expect(
      handler(req({ params: { featureId: 'abc' }, body: { messages: [] } })),
    ).rejects.toThrow('non-empty "messages"');
  });

  it('rejects a malformed message entry', async () => {
    const routes = createReviewBoardRoutes({ reviewBoard: service() });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    await expect(
      handler(
        req({
          params: { featureId: 'abc' },
          body: { messages: [{ role: 'system', content: 'x' }] },
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('rejects when the last message is not from the reviewer', async () => {
    const routes = createReviewBoardRoutes({ reviewBoard: service() });
    const handler = pick(
      routes,
      'post',
      '/features/:featureId/review-board/chat',
    );
    await expect(
      handler(
        req({
          params: { featureId: 'abc' },
          body: {
            messages: [
              { role: 'user', content: 'hi' },
              { role: 'assistant', content: 'hello' },
            ],
          },
        }),
      ),
    ).rejects.toThrow('last message must be from the reviewer');
  });
});
