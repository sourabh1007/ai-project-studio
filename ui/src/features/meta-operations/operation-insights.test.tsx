import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveState } from '../../lib/stream.js';
import { MonitoringProvider } from '../monitoring/monitoring-host.js';
import { OperationInsights } from './operation-insights.js';
import type { MetaOperationSummary } from './meta-operation-types.js';

const api = vi.hoisted(() => ({ listMetaOperations: vi.fn(), getSession: vi.fn(), getFeature: vi.fn(), listFeatureAgents: vi.fn() }));
vi.mock('../../app/api-context.js', () => ({ useApi: () => api }));
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.restoreAllMocks());

const op = (id: string, values: Partial<MetaOperationSummary> = {}): MetaOperationSummary => ({
  operationId: id, featureId: 'f', automationId: null, originSessionId: null, providerId: 'copilot',
  requestedModel: 'auto', resolvedModel: 'model', sessionId: 's', providerSessionId: 'ps', sessionIds: ['s'],
  transport: 'warm-acp', state: 'completed', outcome: 'returned', purpose: null, label: id,
  errorMessage: null, usageState: 'unknown', usage: null, hasResult: true,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
  startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', ...values,
});
const at = (seconds: number) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + seconds * 1000).toISOString();

describe('operation insights', () => {
  it('summarizes model cohorts with medians, p95 and known billing', async () => {
    const timed = Array.from({ length: 21 }, (_, i) => op(`t${i}`, { label: 'Big', finishedAt: at(i + 1), usage: i === 0 ? { inputTokens: 1, outputTokens: 1, nanoAiu: 2e9, credits: null } : null }));
    api.listMetaOperations.mockResolvedValue({ nextCursor: null, items: [
      ...timed,
      op('even-a', { label: null, purpose: null, resolvedModel: null, providerId: null, correlation: { runId: 'r', contextFingerprint: 'ctx' }, finishedAt: at(2) }),
      op('even-b', { label: null, purpose: null, resolvedModel: null, providerId: null, correlation: { runId: 'r', contextFingerprint: 'ctx' }, finishedAt: at(4) }),
      op('untimed', { label: 'Untimed', startedAt: null }),
      op('backwards', { label: 'Untimed', startedAt: at(5), finishedAt: at(1) }),
      op('undated', { label: 'Undated', createdAt: 'unknown' }),
    ] });
    render(<OperationInsights scope={{ featureId: 'f' }} />);
    await screen.findByRole('region', { name: 'Attempts and outcomes' });
    fireEvent.change(screen.getByLabelText('Operation insight'), { target: { value: 'models' } });
    const cells = (label: RegExp) => within(screen.getByRole('rowheader', { name: label }).parentElement!).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells(/^model · copilot · warm-acp · completed\/returned · Big/)).toEqual(['21', '21', '11', '20', '2', '20']);
    expect(cells(/Unresolved model · Unknown provider .* Unlabelled · ctx/)).toEqual(['2', '2', '3', 'Unavailable', 'Unavailable', '2']);
    expect(cells(/Untimed/)).toEqual(['2', '0', 'Unavailable', 'Unavailable', 'Unavailable', '2']);
    fireEvent.change(screen.getByLabelText('Operation insight'), { target: { value: 'outcomes' } });
    expect(screen.getByRole('rowheader', { name: 'Unknown event time' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2026-01-01, Completed: 25' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear outcome filter' }));
    expect(screen.queryByText(/Timeline filtered/)).toBeNull();
  });

  it('opens owners, capacity and recorded attempt phases for a selected operation', async () => {
    api.listMetaOperations.mockResolvedValue({ nextCursor: null, items: [
      op('agent-op', { label: null, purpose: 'review', state: 'running', correlation: { runId: 'r', attachmentId: 'a', agentId: 'bug-bash' },
        originSessionId: 'origin', execution: { limited: true, attempts: [{ id: 'att', transport: 'warm-acp', createdAt: at(0), phases: [
          { phase: 'admission', at: at(0) }, { phase: 'dispatched', at: at(1) }] }] } }),
      op('failed-op', { state: 'failed', providerId: null, resolvedModel: null, startedAt: null, finishedAt: null,
        execution: { limited: false, attempts: [{ id: 'att2', transport: 'session', createdAt: at(0), phases: [{ phase: 'preparing', at: at(0) }] }] } }),
      op('plain-op'),
    ] });
    api.listFeatureAgents.mockRejectedValueOnce(new Error('Agent detached')).mockRejectedValueOnce('nope');
    api.getFeature.mockResolvedValue({ id: 'f', name: 'Feature' });
    api.getSession.mockRejectedValueOnce(new Error('Session gone')).mockRejectedValueOnce('nope');
    const onCapacity = vi.fn();
    render(<MonitoringProvider live={{} as LiveState} onOpen={vi.fn()} onCapacity={onCapacity}><OperationInsights scope={{ featureId: 'f' }} /></MonitoringProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'review, State: running' }));
    expect(screen.getByRole('heading', { name: 'agent-op' })).toBeInTheDocument();
    expect(screen.getByText('Only the first 16 attempts were retained.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open owning agent' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Agent detached');
    fireEvent.click(screen.getByRole('button', { name: 'Open owning agent' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not open owner.'));
    fireEvent.click(screen.getByRole('button', { name: 'Open originating session' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Session gone'));
    fireEvent.click(screen.getByRole('button', { name: 'Open originating session' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not open session.'));
    fireEvent.click(screen.getByRole('button', { name: 'Open capacity settings' }));
    expect(onCapacity).toHaveBeenCalledOnce();
    const phases = screen.getByRole('region', { name: 'App-owned attempt phases' });
    expect(within(phases).getAllByRole('row').map((row) => row.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('admissioncompleted'), expect.stringContaining('dispatchedrunning')]));
    fireEvent.click(screen.getByRole('button', { name: 'failed-op, State: failed' }));
    expect(screen.getByText(/Unknown provider \/ Unresolved model/)).toBeInTheDocument();
    expect(screen.getByText(/start: not recorded · finish: not recorded/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'App-owned attempt phases' })).getByText('failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'plain-op, State: completed' }));
    expect(screen.getByText('Attempt phases were not recorded for this operation.')).toBeInTheDocument();
  });

  it('explains detached owner navigation and keeps the previous page on refresh failure', async () => {
    api.listMetaOperations.mockResolvedValueOnce({ nextCursor: 'next', items: [op('one')] })
      .mockResolvedValueOnce({ nextCursor: null, items: [op('two')] })
      .mockResolvedValueOnce({ nextCursor: 'next', items: [op('one')] })
      .mockRejectedValueOnce(new Error('Store offline')).mockRejectedValueOnce('down');
    render(<OperationInsights scope={{ featureId: 'f' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'one, State: completed' }));
    expect(screen.getByText(/Owner navigation is unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next operation page' }));
    await screen.findByRole('button', { name: 'two, State: completed' });
    fireEvent.click(screen.getByRole('button', { name: 'First operation page' }));
    await screen.findByRole('button', { name: 'one, State: completed' });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh operations' }));
    expect(await screen.findByText('Showing previous snapshot. Store offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh operations' }));
    expect(await screen.findByText(/Could not load operations/)).toBeInTheDocument();
  });

  it('ignores pages that arrive after closing', async () => {
    let finish!: (value: unknown) => void;
    api.listMetaOperations.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<OperationInsights scope={{ featureId: 'late' }} />);
    await act(async () => { await Promise.resolve(); });
    view.unmount();
    await act(async () => { finish({ items: [], nextCursor: null }); });
    expect(api.listMetaOperations).toHaveBeenCalledOnce();
  });
});
