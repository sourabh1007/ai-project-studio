import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActiveSessionsStatus } from '../features/status-bar/active-sessions-status.js';
import type { ActiveSessionEntry, ActiveSessionsApi } from '../features/active-sessions/active-session-types.js';
import { SettingsSearch } from '../features/settings/settings-search.js';
import { ReviewFindingManagement } from '../features/review-board-page/review-finding-management.js';
import { initialLiveState } from '../lib/stream.js';
import type { FieldMeta, ReviewBoard } from '../lib/types.js';

// Budgets are deliberately generous so they catch order-of-magnitude
// regressions (accidental O(n²) work, unvirtualized re-renders) without
// flaking on shared CI runners; Intel macOS runners are several times slower.
const SLOWDOWN = process.env.CI ? 3 : 1;
const budget = (ms: number) => ms * SLOWDOWN;

async function timed(work: () => Promise<void> | void): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

afterEach(() => cleanup());

const labels = () => [...document.querySelectorAll('.active-session-label')];

function sessionEntry(index: number, kind: 'meta' | 'session', label = `Session ${index}`): ActiveSessionEntry {
  return {
    id: `${kind}-${index}`, sessionId: `${kind}-${index}`, kind, state: index % 3 ? 'running' : 'idle',
    transport: kind === 'meta' ? 'warm-acp' : 'session', label, purpose: 'Review board · security',
    featureId: `f-${index % 40}`, featureName: `Feature ${index % 40}`, projectName: `Project ${index % 7}`,
    operationId: null, provider: 'copilot', model: 'auto',
  };
}

function activeSessionsApi(entries: ActiveSessionEntry[], debugLines = 0): ActiveSessionsApi {
  return {
    getActiveSessions: vi.fn(async () => ({ sampledAt: Date.now(), pollMs: 60_000, entries })),
    getActiveSessionDebug: vi.fn(async () => ({
      sampledAt: Date.now(), entry: entries[0], state: 'running', error: null, truncated: true,
      activity: Array.from({ length: debugLines }, (_, line) => `[${line}] tool call · read_file src/module-${line}.ts`),
      output: Array.from({ length: debugLines }, (_, line) => `line ${line}: ${'output '.repeat(8)}`).join('\n'),
    })),
  } as unknown as ActiveSessionsApi;
}

describe('render performance budgets', () => {
  it('opens and refreshes a large active-session list', async () => {
    const entries = Array.from({ length: 1_000 }, (_, index) => sessionEntry(index, index % 2 ? 'session' : 'meta'));
    const api = activeSessionsApi(entries);
    const view = render(<ActiveSessionsStatus api={api} live={initialLiveState} onOpen={vi.fn()} />);
    await screen.findByText('1000 active');
    const open = await timed(async () => {
      fireEvent.click(screen.getByRole('button', { name: /1000 active/ }));
      await waitFor(() => expect(labels()).toHaveLength(1_000), { timeout: budget(10_000) });
    });
    expect(open).toBeLessThan(budget(8_000));

    vi.mocked(api.getActiveSessions).mockResolvedValue({
      sampledAt: Date.now(), pollMs: 60_000, entries: entries.map((entry) => ({ ...entry, label: `${entry.label} (updated)` })),
    });
    const update = await timed(async () => {
      view.rerender(<ActiveSessionsStatus api={api} live={{ ...initialLiveState, sessionRevision: 1 }} onOpen={vi.fn()} />);
      await waitFor(() => expect(labels()[999].textContent).toBe('Session 999 (updated)'), { timeout: budget(10_000) });
    });
    expect(update).toBeLessThan(budget(8_000));
  });

  it('renders a long live transcript for one session', async () => {
    const api = activeSessionsApi([sessionEntry(0, 'meta', 'Warm reviewer')], 5_000);
    render(<ActiveSessionsStatus api={api} live={initialLiveState} onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /1 active/ }));
    const open = await timed(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /Warm reviewer/ }));
      await screen.findByText('[4999] tool call · read_file src/module-4999.ts');
    });
    expect(open).toBeLessThan(budget(4_000));
  });

  it('filters every setting as the user types', async () => {
    const schema: Record<string, FieldMeta> = Object.fromEntries(Array.from({ length: 120 }, (_, namespace) => [
      `module${namespace}`,
      { fields: Object.fromEntries(Array.from({ length: 40 }, (_, field) => [
        `option${field}`, { description: `Controls behaviour ${field} of module ${namespace}, including memory and font size.` },
      ])) } as unknown as FieldMeta,
    ]));
    render(<SettingsSearch schema={schema} onOpen={vi.fn()} />);
    const input = screen.getByRole('searchbox', { name: 'Find a setting' });
    const typing = await timed(() => {
      let text = '';
      for (const character of 'memory font size module 119') {
        text += character;
        fireEvent.change(input, { target: { value: text } });
      }
    });
    expect(screen.getAllByRole('button', { name: /Module 119/i }).length).toBeGreaterThan(0);
    expect(typing).toBeLessThan(budget(3_000));
  });

  it('mounts and updates a review board with many findings', async () => {
    const groups = Array.from({ length: 400 }, (_, index) => ({
      id: `g${index}`, disposition: index % 5 ? 'open' : 'dismissed', observations: [{ id: `o${index}` }, { id: `p${index}` }],
      finding: { title: `Finding ${index}: unchecked input reaches the query builder`, severity: index % 2 ? 'high' : 'medium' },
    }));
    const history = Array.from({ length: 600 }, (_, index) => ({
      id: `e${index}`, action: 'disposition', disposition: 'dismissed', severity: null, at: '2026-01-01T00:00:00.000Z',
      reason: `Reviewed decision ${index}`, observationIds: [`o${index % 400}`], targetEventId: null,
    }));
    const board = { run: { id: 'run-1', revision: 3 }, uniqueFindings: groups, findingHistory: history, possibleDuplicates: [] } as unknown as ReviewBoard;
    let view!: ReturnType<typeof render>;
    const mount = await timed(() => {
      view = render(<ReviewFindingManagement board={board} running={false} onManage={vi.fn()} onInspect={vi.fn()} />);
    });
    expect(mount).toBeLessThan(budget(4_000));
    const comments = within(view.container).getAllByRole('checkbox');
    expect(comments).toHaveLength(400);
    const select = await timed(() => {
      for (const checkbox of comments.slice(0, 40)) act(() => { fireEvent.click(checkbox); });
    });
    await waitFor(() => expect(comments[39]).toBeChecked());
    expect(select).toBeLessThan(budget(8_000));
  });
});
