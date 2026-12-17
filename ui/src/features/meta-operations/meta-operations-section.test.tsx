import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { createApiClient, type FetchLike } from '../../lib/api.js';
import { MetaOperationsSection } from './meta-operations-section.js';
import type { MetaOperation, MetaOperationPage, MetaOperationSummary } from './meta-operation-types.js';

function operation(operationId: string, overrides: Partial<MetaOperation> = {}): MetaOperation {
  return {
    operationId, featureId: 'feature', automationId: null, originSessionId: null, providerId: 'copilot',
    requestedModel: 'auto', resolvedModel: null, sessionId: 'app', providerSessionId: 'provider',
    sessionIds: ['app'], transport: 'warm-acp', state: 'completed', outcome: 'returned',
    purpose: null, label: null, resultText: 'full text', errorMessage: null, usageState: 'unknown',
    usage: null, createdAt: 't', updatedAt: 't', startedAt: 't', finishedAt: 't', ...overrides,
  };
}
function summary(op: MetaOperation): MetaOperationSummary {
  const { resultText, ...metadata } = op;
  return { ...metadata, hasResult: resultText !== null };
}
function page(...operations: MetaOperation[]): MetaOperationPage {
  return { items: operations.map(summary), nextCursor: null };
}
function response(body: unknown, status = 200): Response {
  return { ok: status === 200, status, json: async () => body } as Response;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup(fetchImpl: FetchLike) {
  const api = createApiClient({ fetchImpl });
  const view = render(<ApiProvider value={api}><MetaOperationsSection /></ApiProvider>);
  return { ...view, api };
}

describe('saved AI operation result viewer', () => {
  it('loads metadata only, pages with scope filters, and renders all escaped durable text on demand', async () => {
    const fullText = '<script>not executable</script>\n' + 'x'.repeat(1200);
    const first = operation('first', { label: 'Review', resultText: fullText });
    const second = operation('second', { purpose: 'Implementation', usage: { inputTokens: null, outputTokens: null, nanoAiu: null, credits: 0 } });
    const fetch = vi.fn<FetchLike>(async (url) => {
      if (url.endsWith('/first')) return response(first);
      return response(url.includes('after=first') ? page(second) : { ...page(first), nextCursor: 'first' });
    });
    const api = createApiClient({ fetchImpl: fetch });
    render(<ApiProvider value={api}><MetaOperationsSection featureId="f" sessionId="s" automationId="a" /></ApiProvider>);
    await screen.findByRole('button', { name: 'Review' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/api/meta/operations?featureId=f&sessionId=s&automationId=a');
    expect(screen.queryByText(fullText)).toBeNull();
    expect(screen.getByText(/Credits unknown.*copilot/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Load more operations' }));
    await screen.findByRole('button', { name: 'Implementation' });
    expect(fetch.mock.calls[1][0]).toContain('after=first');
    expect(screen.getByText(/0 credits/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('pre')?.textContent).toBe(fullText));
    expect(dialog.querySelector('script')).toBeNull();
    expect(within(dialog).getByText(/Application session: app · Provider session: provider/)).toBeDefined();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close saved operation' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh operations' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Implementation' })).toBeNull());
  });

  it('filters by state and opens details from the View details button in a dialog titled by the operation', async () => {
    const done = operation('done', { label: 'Planner summary', resultText: 'Summary text' });
    const broken = operation('broken', { label: 'Review board', state: 'failed', resultText: null });
    const fetch = vi.fn<FetchLike>(async (url) => (url.endsWith('/done') ? response(done) : response(page(done, broken))));
    setup(fetch);
    await screen.findByRole('button', { name: 'Planner summary' });
    const filters = screen.getByRole('group', { name: 'Filter operations by state' });
    fireEvent.click(within(filters).getByRole('button', { name: /1 failed/ }));
    expect(within(filters).getByRole('button', { name: /1 failed/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Planner summary' })).toBeNull();
    fireEvent.click(within(filters).getByRole('button', { name: 'Show all' }));
    expect(screen.getByRole('button', { name: 'Planner summary' })).toBeDefined();
    fireEvent.click(within(filters).getByRole('button', { name: /1 completed/ }));
    fireEvent.click(within(filters).getByRole('button', { name: /1 completed/ }));
    expect(screen.getByRole('button', { name: 'Review board' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'View details of Planner summary' }));
    const dialog = await screen.findByRole('dialog', { name: 'Planner summary' });
    expect(await within(dialog).findByText('Summary text')).toBeDefined();
    expect(within(dialog).getByText('Saved result')).toBeDefined();
  });

  it('keeps interrupted/unsupported metadata honest and distinguishes absent output from a saved empty result', async () => {
    const missing = operation('missing', { state: 'interrupted', outcome: 'unknown', resultText: null, sessionId: null,
      providerSessionId: null, providerId: null, requestedModel: null, usageState: 'unsupported', errorMessage: 'Termination unconfirmed' });
    const empty = operation('empty', { resultText: '' });
    setup(async (url) => response(url.endsWith('/missing') ? missing : url.endsWith('/empty') ? empty : page(missing, empty)));
    await screen.findByRole('button', { name: 'missing' });
    expect(screen.getByText(/Usage unsupported.*Provider unknown \/ Model unknown.*No durable result yet/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'missing' }));
    await screen.findByText('No result was durably captured. This does not prove that no effects occurred.');
    expect(screen.getByText('Termination unconfirmed')).toBeDefined();
    expect(screen.getByText(/Application session: Unknown · Provider session: Unknown/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'empty' }));
    await screen.findByText('The saved result is empty.');
  });

  it('retries list and full-result failures without inventing empty success', async () => {
    const op = operation('operation');
    let listCalls = 0; let resultCalls = 0;
    setup(async (url) => {
      if (url.endsWith('/operation')) return ++resultCalls === 1 ? response({ error: 'gone' }, 500) : response(op);
      return ++listCalls === 1 ? response({ error: 'unavailable' }, 503) : response(page(op));
    });
    await screen.findByText(/Unable to load saved operations/);
    expect(screen.queryByText('No saved operations.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh operations' }));
    fireEvent.click(await screen.findByRole('button', { name: 'operation' }));
    await screen.findByText('Unable to load the saved result.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry saved result' }));
    await screen.findByText('full text');
  });

  it('shows loading and genuine empty history states', async () => {
    const pending = deferred<Response>();
    setup(() => pending.promise);
    expect(screen.getByText('Loading operations…')).toBeDefined();
    await act(async () => pending.resolve(response(page())));
    expect(screen.getByText('No saved operations.')).toBeDefined();
  });

  it.each(['resolve', 'reject'] as const)('ignores stale %s list responses when scope changes', async (settle) => {
    const old = deferred<Response>();
    const fresh = operation('fresh');
    const { api, rerender } = setup((url) => url.includes('featureId=new') ? Promise.resolve(response(page(fresh))) : old.promise);
    rerender(<ApiProvider value={api}><MetaOperationsSection featureId="new" /></ApiProvider>);
    await screen.findByRole('button', { name: 'fresh' });
    await act(async () => { if (settle === 'resolve') old.resolve(response(page(operation('stale')))); else old.reject(new Error('stale')); });
    expect(screen.queryByRole('button', { name: 'stale' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'fresh' })).toBeDefined();
  });

  it.each(['resolve', 'reject'] as const)('ignores a stale %s full result after close and after unmount', async (settle) => {
    const pending = deferred<Response>();
    const op = operation('operation');
    const { unmount } = setup((url) => url.endsWith('/operation') ? pending.promise : Promise.resolve(response(page(op))));
    fireEvent.click(await screen.findByRole('button', { name: 'operation' }));
    expect(screen.getByText('Loading saved result…')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Close saved operation' }));
    unmount();
    await act(async () => { if (settle === 'resolve') pending.resolve(response(op)); else pending.reject(new Error('stale')); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders saved operations body without the section heading when embedded', async () => {
    const op = operation('embedded-operation', { state: 'running' });
    const fetch = vi.fn<FetchLike>(async () => response(page(op)));
    const api = createApiClient({ fetchImpl: fetch });
    render(<ApiProvider value={api}><MetaOperationsSection embedded /></ApiProvider>);
    expect(screen.queryByRole('heading', { name: 'Saved AI operations' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'embedded-operation' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Refresh operations' })).toBeDefined();
    expect(screen.getByRole('group', { name: 'Filter operations by state' })).toHaveTextContent('1 running');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh operations' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });
});

describe('operation card metadata', () => {
  it('summarizes age, duration, session, model and tokens in plain language', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
    try {
      const at = (offsetMs: number) => new Date(Date.parse('2026-06-01T12:00:00.000Z') - offsetMs).toISOString();
      const span = (seconds: number) => ({ startedAt: '2026-06-01T00:00:00.000Z', finishedAt: new Date(Date.parse('2026-06-01T00:00:00.000Z') + seconds * 1000).toISOString() });
      const ops = [
        operation('now', { label: 'Now', finishedAt: at(1_000), startedAt: at(1_200), providerSessionId: 'abcdefghijklmnop',
          resolvedModel: 'gpt-5', usage: { inputTokens: 12, outputTokens: null, nanoAiu: null, credits: null } }),
        operation('mins', { label: 'Minutes', startedAt: at(330_000), finishedAt: at(300_000), updatedAt: 'x', transport: 'cold' as never,
          providerSessionId: null, sessionId: 'short', usage: { inputTokens: null, outputTokens: 4, nanoAiu: null, credits: null } }),
        operation('hours', { label: 'Hours', ...span(90), finishedAt: null, updatedAt: at(3 * 3_600_000), state: 'failed', errorMessage: 'Boom' }),
        operation('days', { label: 'Days', ...span(120), finishedAt: null, updatedAt: null as never, createdAt: at(4 * 86_400_000), providerSessionId: null, sessionId: null, sessionIds: [] }),
        operation('old', { label: 'Old', finishedAt: at(90 * 86_400_000), startedAt: null }),
        operation('hour-span', { label: 'Hour span', ...span(3600) }),
        operation('two-mins', { label: 'Two minutes', ...span(120) }),
        operation('undated', { label: 'Undated', finishedAt: null, updatedAt: null as never, createdAt: '' }),
        operation('long-span', { label: 'Long span', ...span(3660) }),
        operation('backwards', { label: 'Backwards', startedAt: '2026-06-01T00:00:10.000Z', finishedAt: '2026-06-01T00:00:00.000Z' }),
        operation('bad', { label: 'Bad', startedAt: 'nope', finishedAt: '2026-06-01T00:00:00.000Z' }),
        operation('state-pending', { label: null, purpose: null, state: 'pending', errorMessage: 'Waiting', ...span(0.2) }),
      ];
      setup(async (url) => url.endsWith('/hours')
        ? response({ ...ops[2], ...span(90), resultText: 'r', usage: { inputTokens: 1, outputTokens: 1, nanoAiu: 1, credits: 2 } })
        : url.endsWith('/undated') ? response(ops.find((op) => op.operationId === 'undated'))
        : response(page(...ops)));
      const card = async (name: string) => (await screen.findByRole('button', { name })).closest('li')!;
      expect(within(await card('Now')).getByText('just now')).toBeDefined();
      expect(within(await card('Now')).getByText('abcdefgh…')).toHaveAttribute('title', 'abcdefghijklmnop');
      expect(within(await card('Now')).getByText('gpt-5')).toBeDefined();
      expect(within(await card('Now')).getByText('12 in / 0 out')).toBeDefined();
      expect(within(await card('Minutes')).getByText('5m ago')).toBeDefined();
      expect(within(await card('Minutes')).getByText('Session')).toBeDefined();
      expect(within(await card('Minutes')).getByText('30s')).toBeDefined();
      expect(within(await card('Minutes')).getByText('0 in / 4 out')).toBeDefined();
      expect(within(await card('Hours')).getByText('3h ago')).toBeDefined();
      expect(within(await card('Hours')).getByText('Error: Boom')).toBeDefined();
      expect(within(await card('Days')).getByText('4d ago')).toBeDefined();
      expect(within(await card('Days')).queryByText('Metasession')).toBeNull();
      expect(within(await card('Old')).getByText(new Date(Date.parse(at(90 * 86_400_000))).toLocaleDateString())).toBeDefined();
      expect(within(await card('Hour span')).getByText('1h')).toBeDefined();
      expect(within(await card('Two minutes')).getByText('2m')).toBeDefined();
      expect((await card('Undated')).querySelector('time')).toBeNull();
      expect(within(await card('Long span')).getByText('1h 1m')).toBeDefined();
      expect(within(await card('Backwards')).queryByText('Time taken')).toBeNull();
      expect(within(await card('Bad')).queryByText('Time taken')).toBeNull();
      const pending = await card('state-pending');
      expect(within(pending).getByText('<1s')).toBeDefined();
      expect(within(pending).getByText('Interrupted: Waiting')).toBeDefined();
      fireEvent.click(screen.getByRole('button', { name: 'Hours' }));
      const dialog = await screen.findByRole('dialog', { name: 'Hours' });
      expect(await within(dialog).findByText('2 credits')).toBeDefined();
      expect(within(dialog).getByText('1m 30s')).toBeDefined();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close saved operation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Undated' }));
      const undated = await screen.findByRole('dialog', { name: 'Undated' });
      await within(undated).findByText('Saved result');
      expect(within(undated).queryByText('Time taken')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('meta operation client routes', () => {
  it('uses default empty query, encodes filters/cursor/ID, and omits null and undefined values', async () => {
    const fetch = vi.fn<FetchLike>(async () => response({ items: [], nextCursor: null }));
    const api = createApiClient({ fetchImpl: fetch });
    await api.listMetaOperations();
    await api.listMetaOperations({ featureId: 'f &', sessionId: 's/', automationId: 'a?', after: 'next/', limit: 2 });
    await api.listMetaOperations({ after: null, featureId: undefined });
    await api.getMetaOperation('operation /?');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/meta/operations',
      '/api/meta/operations?featureId=f+%26&sessionId=s%2F&automationId=a%3F&after=next%2F&limit=2',
      '/api/meta/operations',
      '/api/meta/operations/operation%20%2F%3F',
    ]);
  });
});
