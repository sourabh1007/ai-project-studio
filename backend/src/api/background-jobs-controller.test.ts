import { describe, expect, it, vi } from 'vitest';
import { createBackgroundJobsRoutes } from './background-jobs-controller.js';
import type { HttpRequest } from './http-contract.js';

describe('background job routes', () => {
  it('reads cached status and only accepts explicit supported actions on registered jobs', async () => {
    expect(createBackgroundJobsRoutes()).toEqual([]);
    const snapshot = vi.fn(() => ({ measuredAt: 1, jobs: [] }));
    const action = vi.fn();
    const routes = createBackgroundJobsRoutes({ snapshot, action });
    const request = (body: unknown): HttpRequest => ({ params: { jobId: 'known' }, query: {}, body });
    expect(await routes[0]!.handler(request(null))).toEqual({ status: 200, body: snapshot() });
    for (const body of [null, {}, { action: 'kill' }, { action: 'run', path: 'C:\\private' }]) {
      expect((await routes[1]!.handler(request(body))).status).toBe(400);
    }
    expect(action).not.toHaveBeenCalled();
    expect((await routes[1]!.handler(request({ action: 'run' }))).status).toBe(202);
    expect(action).toHaveBeenCalledWith('known', 'run');
    action.mockImplementation(() => { throw new Error('Job not found'); });
    expect(() => routes[1]!.handler(request({ action: 'resume' }))).toThrow('not found');
  });
});
