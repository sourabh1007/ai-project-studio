import { describe, expect, it, vi } from 'vitest';
import { createStartupAnswersRoutes } from './startup-answers-controller.js';
import type { HttpRequest } from './http-contract.js';

const answer = { id: 'trust', label: 'Trust', pattern: 'Do you trust', keys: '{enter}', enabled: true };

function routes() {
  const save = vi.fn((answers) => answers);
  const list = createStartupAnswersRoutes({ read: () => [answer], save });
  const call = (method: string, body?: unknown) =>
    list.find((route) => route.method === method)!.handler({ params: {}, query: {}, headers: {}, body } as HttpRequest);
  return { call, save };
}

describe('startup answers routes', () => {
  it('reads and saves the answers', async () => {
    const { call, save } = routes();
    expect(await call('get')).toEqual({ status: 200, body: { answers: [answer] } });
    expect(await call('put', { answers: [answer] })).toEqual({ status: 200, body: { answers: [answer] } });
    expect(save).toHaveBeenCalledWith([answer]);
  });

  it('rejects malformed lists, duplicate ids and invalid patterns', () => {
    const { call } = routes();
    expect(() => call('put', null)).toThrow('Invalid startup answers');
    expect(() => call('put', { answers: [{ ...answer, keys: 3 }] })).toThrow('Invalid startup answers');
    expect(() => call('put', { answers: [answer, answer] })).toThrow('Two answers share the id "trust".');
    expect(() => call('put', { answers: [{ ...answer, pattern: '(' }] })).toThrow('"Trust" has an invalid pattern');
    expect(() => call('put', { answers: [{ ...answer, label: '', pattern: '(' }] })).toThrow('"trust" has an invalid pattern');
  });
});
