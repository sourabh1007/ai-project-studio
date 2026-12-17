import { describe, expect, it, vi } from 'vitest';
import { createPromptImproverRoutes } from './prompt-improver-controller.js';

describe('prompt-improver-controller', () => {
  const [route] = createPromptImproverRoutes({ improver: { improve: vi.fn(async (draft: string) => `Better: ${draft}`) } });

  it('returns the improved prompt without submitting it anywhere', async () => {
    expect(route).toMatchObject({ method: 'post', path: '/prompts/improve' });
    await expect(route!.handler({ params: {}, query: {}, body: { draft: 'fix it' } }))
      .resolves.toEqual({ status: 200, body: { prompt: 'Better: fix it' } });
  });

  it('rejects missing or oversized drafts', async () => {
    await expect(route!.handler({ params: {}, query: {}, body: {} })).rejects.toThrow();
    await expect(route!.handler({ params: {}, query: {}, body: { draft: 'x'.repeat(40_001) } })).rejects.toThrow();
  });
});
