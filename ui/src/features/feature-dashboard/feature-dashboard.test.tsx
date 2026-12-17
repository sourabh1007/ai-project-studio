import type { ReactElement, ReactNode } from 'react';
import { cloneElement } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { createApiClient } from '../../lib/api.js';
import type { FeatureUsage, Session, SessionBreakdown } from '../../lib/types.js';
import type { LiveState } from '../../lib/stream.js';
import { FeatureDashboard } from './feature-dashboard.js';
vi.mock('../../components/usage-breakdown.js', () => ({
  UsageBreakdownModal: ({ onClose }: { onClose: () => void }) => (
    <button type="button" onClick={onClose}>Close usage breakdown</button>
  ),
}));
vi.mock('../skills/skill-tagger.js', () => ({
  SkillTagger: () => <div>Feature skills</div>,
}));
vi.mock('../shared-context/shared-context-panel.js', () => ({
  SharedContextPanel: () => <div>Shared context</div>,
}));
vi.mock('./work-summary.js', () => ({
  FeatureWorkSummaryPanel: () => <div>Work summary</div>,
}));
vi.mock('recharts', () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Svg = ({ children }: { children?: ReactNode }) => <svg>{children}</svg>;
  const Group = ({ children }: { children?: ReactNode }) => <g>{children}</g>;
  return {
    ResponsiveContainer: Container,
    AreaChart: Svg,
    Area: () => null,
    BarChart: Svg,
    Bar: () => null,
    Cell: () => null,
    PieChart: Svg,
    Pie: Group,
    Tooltip: ({ content }: { content: ReactElement<Record<string, unknown>> }) => (
      <>
        {cloneElement(content, {
          active: true,
          label: 'tooltip-day',
          payload: [{ name: 'tooltip-series', value: 1234, color: '#fff' }],
        })}
        {cloneElement(content, {
          active: true,
          payload: [{ name: 'tooltip-unlabelled', value: 1, color: '#fff' }],
        })}
        {cloneElement(content, { active: true })}
        {cloneElement(content, { active: true, payload: [] })}
        {cloneElement(content, { active: false })}
      </>
    ),
    XAxis: () => null,
    YAxis: () => null,
  };
});

function usage(sessions: number): FeatureUsage {
  return {
    totals: {
      sessions,
      inputTokens: sessions * 10,
      outputTokens: sessions * 5,
      reasoningOutputTokens: 0,
      cost: 0,
      credits: 0,
      nanoAiu: sessions * 1_000_000_000,
    },
    groups: [],
    byModel: sessions > 0 ? [{
      model: 'gpt-5.5',
      sessions,
      inputTokens: 10,
      outputTokens: 5,
      reasoningOutputTokens: 0,
      cost: 0,
      credits: 0,
      nanoAiu: 1_000_000_000,
    }] : [],
    byProvider: [],
    byDay: sessions > 0 ? [{
      day: '2026-01-01',
      sessions,
      inputTokens: 10,
      outputTokens: 5,
      reasoningOutputTokens: 0,
      cost: 0,
      credits: 0,
      nanoAiu: 1_000_000_000,
    }] : [],
    bySession: sessions > 0 ? [{
      sessionId: 's1',
      groupId: null,
      origin: 'user',
      provider: 'copilot',
      kind: 'dev',
      status: 'completed',
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:05:00.000Z',
      activeMs: 300000,
      sessions,
      inputTokens: 10,
      outputTokens: 5,
      reasoningOutputTokens: 0,
      cost: 0,
      credits: 0,
      nanoAiu: 1_000_000_000,
    }] : [],
    byMcpServer: sessions > 0 ? [{
      server: 'filesystem',
      calls: 4,
      inputBytes: 2048,
      outputBytes: 8192,
      durationMs: 120,
    }] : [],
    timing: { totalActiveMs: sessions * 300000 },
  };
}

function renderDashboard(client: ApiClient) {
  return render(
    <ApiProvider value={{
      ...client,
      getFeatureSkillUsage: vi.fn().mockResolvedValue({ rows: [], limited: false, maxEvents: 5000 }),
    }}>
      <FeatureDashboard featureId="feature-1" featureName="Feature 1" />
    </ApiProvider>,
  );
}

describe('FeatureDashboard usage freshness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
  });

  it('keeps deleted-session usage in the feature tree and labels its retained contribution', async () => {
    const data = usage(1);
    data.retained = { ...data.totals, inputTokens: 20, outputTokens: 10, nanoAiu: 2e9 };
    data.totals = { ...data.totals, sessions: 2, inputTokens: 30, outputTokens: 15, nanoAiu: 3e9 };
    const client = createApiClient();
    vi.spyOn(client, 'getFeatureUsage').mockResolvedValue(data);
    vi.spyOn(client, 'listSessions').mockResolvedValue([]);
    renderDashboard(client);
    await act(async () => {});
    const table = screen.getByRole('table', { name: 'Nested usage activity' });
    const featureRow = within(table).getByText('Feature 1').closest<HTMLElement>('[role="row"]')!;
    const retainedRow = within(table).getByText('Retained usage from deleted sessions').closest<HTMLElement>('[role="row"]')!;
    expect(within(featureRow).getAllByRole('cell')[1]).toHaveTextContent('3.00');
    expect(within(retainedRow).getAllByRole('cell')[1]).toHaveTextContent('2.00');
    expect(within(retainedRow).getAllByRole('cell')[2]).toHaveTextContent('30');
  });

  it('shows snapshot freshness, refreshes on demand, and keeps prior data on refresh failure', async () => {
    const getFeatureUsage = vi.fn()
      .mockResolvedValueOnce(usage(1))
      .mockResolvedValueOnce(usage(2))
      .mockRejectedValueOnce(new Error('usage offline'));
    const listSessions = vi.fn().mockResolvedValue([]);
    const client = {
      getFeatureUsage,
      listSessions,
    } as unknown as ApiClient;

    renderDashboard(client);
    await act(async () => {});
    expect(
      screen.getByText(/Usage refreshes as work is recorded/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Overview')).toBeInTheDocument();
    expect(getFeatureUsage).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Snapshot captured/i)).toHaveAttribute(
      'dateTime',
      '2026-01-01T12:00:00.000Z',
    );

    vi.setSystemTime(new Date('2026-01-01T12:05:00.000Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }));
    await act(async () => {});
    expect(getFeatureUsage).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Snapshot captured/i)).toHaveAttribute(
      'dateTime',
      '2026-01-01T12:05:00.000Z',
    );

    vi.setSystemTime(new Date('2026-01-01T12:06:00.000Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh usage' }));
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing the last loaded usage snapshot for this feature. Refresh failed: usage offline',
    );
    expect(screen.getByText('Overview')).toBeInTheDocument();
    expect(screen.getByText(/Snapshot captured/i)).toHaveAttribute(
      'dateTime',
      '2026-01-01T12:05:00.000Z',
    );
  });

  it('refreshes itself when the live stream records work for this feature', async () => {
    const getFeatureUsage = vi.fn().mockResolvedValue(usage(1));
    const client = {
      getFeatureUsage,
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient;
    const liveAt = (endedAt: string) => ({
      usageByKey: { 'session-1:1': { featureId: 'feature-1', endedAt } },
      sessions: {},
      contextStatus: {},
    } as unknown as LiveState);
    const dashboard = (live: LiveState) => (
      <ApiProvider value={client}>
        <FeatureDashboard featureId="feature-1" featureName="Feature 1" live={live} />
      </ApiProvider>
    );

    const view = render(dashboard(liveAt('2026-01-01T12:00:00.000Z')));
    await act(async () => {});
    expect(getFeatureUsage).toHaveBeenCalledTimes(1);

    // A re-render that carries no new work must not cost a request.
    view.rerender(dashboard(liveAt('2026-01-01T12:00:00.000Z')));
    await act(async () => {});
    expect(getFeatureUsage).toHaveBeenCalledTimes(1);

    view.rerender(dashboard(liveAt('2026-01-01T12:01:00.000Z')));
    await act(async () => {});
    expect(getFeatureUsage).toHaveBeenCalledTimes(2);
    // Refreshing in place must not blank the charts mid-run.
    expect(screen.getByText('Overview')).toBeInTheDocument();
  });

  it('quarantines stale feature responses across rapid switches and retries initial failure honestly', async () => {    let resolveA!: (value: FeatureUsage) => void;
    let resolveB!: (value: FeatureUsage) => void;
    const getFeatureUsage = vi.fn((featureId: string) => {
      if (featureId === 'feature-1') {
        return new Promise<FeatureUsage>((resolve) => {
          resolveA = resolve;
        });
      }
      return new Promise<FeatureUsage>((resolve) => {
        resolveB = resolve;
      });
    });
    const client = {
      getFeatureUsage,
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient;

    const view = render(
      <ApiProvider value={client}>
        <FeatureDashboard featureId="feature-1" featureName="Feature 1" />
      </ApiProvider>,
    );

    view.rerender(
      <ApiProvider value={client}>
        <FeatureDashboard featureId="feature-2" featureName="Feature 2" />
      </ApiProvider>,
    );

    expect(getFeatureUsage).toHaveBeenNthCalledWith(2, 'feature-2');
    await act(async () => {
      resolveB(usage(0));
    });
    expect(screen.getByText(/No usage recorded/i)).toBeInTheDocument();

    await act(async () => {
      resolveA(usage(2));
    });
    expect(screen.queryByText(/Feature 1/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Feature 2' })).toBeInTheDocument();
    expect(screen.queryByText('2.00')).not.toBeInTheDocument();

    const failingClient = {
      getFeatureUsage: vi
        .fn()
        .mockRejectedValueOnce(new Error('usage offline'))
        .mockResolvedValueOnce(usage(1)),
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient;
    view.unmount();
    renderDashboard(failingClient);
    await act(async () => {});
    expect(screen.getByRole('alert')).toHaveTextContent('usage offline');
    expect(screen.queryByText(/No usage recorded/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {});
    expect(screen.getByText('Overview')).toBeInTheDocument();
  });

  it('renders per-server MCP tool-call I/O when metered', async () => {
    const client = {
      getFeatureUsage: vi.fn().mockResolvedValue(usage(1)),
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient;

    renderDashboard(client);
    await act(async () => {});

    expect(screen.getByRole('table', { name: 'MCP server I/O' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'filesystem' })).toBeInTheDocument();
    expect(screen.queryByText(/No MCP activity yet/i)).not.toBeInTheDocument();
  });

  it('shows an MCP empty state when no tool-call I/O has been recorded', async () => {
    const emptyClient = {
      getFeatureUsage: vi.fn().mockResolvedValue({ ...usage(1), byMcpServer: [] }),
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient;
    renderDashboard(emptyClient);
    await act(async () => {});

    expect(screen.getByText(/No MCP activity yet/i)).toBeInTheDocument();
    expect(screen.getByText('MCP servers')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'MCP server I/O' })).not.toBeInTheDocument();
  });

  it('renders a nested usage tree with groups, repeated runs, origins and unavailable charges', async () => {
    const base = usage(1);
    const row = (overrides: Partial<SessionBreakdown>): SessionBreakdown => ({
      ...base.bySession[0],
      ...overrides,
    });
    const data: FeatureUsage = {
      ...base,
      totals: { ...base.totals, sessions: 6, nanoAiu: null },
      groups: [
        { id: 'g-pr', name: 'PR 42', kind: 'pr', parentGroupId: null },
        { id: 'g-sub', name: 'Docs folder', kind: 'subcategory', parentGroupId: 'g-pr' },
      ],
      byModel: [
        { ...base.byModel[0], model: '', nanoAiu: null },
        { ...base.byModel[0], model: 'gpt-5.5', nanoAiu: 2e9 },
        { ...base.byModel[0], model: 'claude', nanoAiu: null },
      ],
      bySession: [
        row({ sessionId: 'named', groupId: 'g-pr', origin: 'ide' }),
        row({ sessionId: 'nested', groupId: 'g-sub', origin: 'user' }),
        row({ sessionId: 'agent-1', origin: 'agent', label: 'Reviewer', nanoAiu: 1e9 }),
        row({ sessionId: 'agent-2', origin: 'agent', label: 'Reviewer', nanoAiu: null }),
        row({ sessionId: 'agent-3', origin: 'agent', label: 'Reviewer', nanoAiu: 1e9 }),
      ],
    };
    const client = {
      getFeatureUsage: vi.fn().mockResolvedValue(data),
      listSessions: vi.fn().mockResolvedValue([
        { id: 'named', name: 'Named session', prompt: '', workTitle: null, kind: 'dev' } as unknown as Session,
      ]),
    } as unknown as ApiClient;
    renderDashboard(client);
    await act(async () => {});

    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getAllByText('tooltip-series').length).toBeGreaterThan(0);
    expect(screen.getAllByText('tooltip-day').length).toBeGreaterThan(0);
    expect(screen.getAllByText('tooltip-unlabelled').length).toBeGreaterThan(0);

    const table = screen.getByRole('table', { name: 'Nested usage activity' });
    const bucket = within(table).getByText('Reviewer').closest<HTMLElement>('[role="row"]')!;
    expect(bucket).toHaveTextContent('3 sessions');
    expect(bucket).toHaveTextContent('Agent');
    expect(within(bucket).getAllByRole('cell')[1]).toHaveTextContent('Unavailable');
    fireEvent.click(bucket);
    expect(within(table).getByText('Run 3')).toBeInTheDocument();
    fireEvent.click(within(bucket).getByRole('button', { name: 'Collapse' }));
    expect(within(table).queryByText('Run 3')).not.toBeInTheDocument();

    const prRow = within(table).getByText('PR 42').closest<HTMLElement>('[role="row"]')!;
    expect(within(prRow).getByText('PR')).toBeInTheDocument();
    expect(within(table).queryByText('Named session')).not.toBeInTheDocument();
    fireEvent.click(within(prRow).getByRole('button', { name: 'Expand' }));
    expect(within(table).getByText('Named session')).toBeInTheDocument();
    expect(within(table).getByText('IDE metasession')).toBeInTheDocument();
    fireEvent.click(within(table).getByText('Docs folder'));
    expect(within(table).getByText('User session')).toBeInTheDocument();
  });

  it('opens and closes the usage breakdown from the KPI cards', async () => {
    renderDashboard({
      getFeatureUsage: vi.fn().mockResolvedValue(usage(1)),
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Total tokens/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Close usage breakdown' }));
    fireEvent.click(screen.getByRole('button', { name: /AIC used/ }));
    expect(screen.getByRole('button', { name: 'Close usage breakdown' })).toBeInTheDocument();
  });

  it('shows the feature description or a PR summary in the header', async () => {
    const client = {
      getFeatureUsage: vi.fn().mockResolvedValue(usage(0)),
      listSessions: vi.fn().mockResolvedValue([]),
      getPrReview: vi.fn(() => new Promise(() => {})),
    } as unknown as ApiClient;
    const view = render(
      <ApiProvider value={client}>
        <FeatureDashboard featureId="feature-1" featureName="Feature 1" featureDescription="  Adds login  " />
      </ApiProvider>,
    );
    await act(async () => {});
    expect(screen.getByText('Adds login')).toBeInTheDocument();
    view.rerender(
      <ApiProvider value={client}>
        <FeatureDashboard featureId="feature-1" featureName="Feature 1" featureDescription="https://github.com/o/r/pull/7" />
      </ApiProvider>,
    );
    expect(screen.getByRole('link', { name: 'https://github.com/o/r/pull/7' })).toBeInTheDocument();
    view.rerender(
      <ApiProvider value={client}>
        <FeatureDashboard featureId="feature-1" featureName="Feature 1" />
      </ApiProvider>,
    );
    expect(screen.getByText('No description')).toBeInTheDocument();
  });

  it('ignores superseded refresh outcomes and reports non-Error failures', async () => {
    let rejectFirst!: (reason: unknown) => void;
    let resolveFirst!: (value: FeatureUsage) => void;
    const getFeatureUsage = vi.fn()
      .mockResolvedValueOnce(usage(1))
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockRejectedValueOnce('plain failure');
    const client = { getFeatureUsage, listSessions: vi.fn().mockResolvedValue([]) } as unknown as ApiClient;
    const dashboard = (endedAt: string) => (
      <ApiProvider value={client}>
        <FeatureDashboard
          featureId="feature-1"
          featureName="Feature 1"
          live={{
            usageByKey: { 'session-1:1': { featureId: 'feature-1', endedAt } },
            sessions: {},
            contextStatus: {},
          } as unknown as LiveState}
        />
      </ApiProvider>
    );
    const view = render(dashboard('2026-01-01T12:00:00.000Z'));
    await act(async () => {});
    view.rerender(dashboard('2026-01-01T12:01:00.000Z'));
    view.rerender(dashboard('2026-01-01T12:02:00.000Z'));
    view.rerender(dashboard('2026-01-01T12:03:00.000Z'));
    await act(async () => {});
    expect(getFeatureUsage).toHaveBeenCalledTimes(4);
    expect(screen.getByText(/Refresh failed:/)).toHaveTextContent('plain failure');
    await act(async () => {
      rejectFirst(new Error('stale failure'));
      resolveFirst(usage(5));
    });
    expect(screen.getByText(/Refresh failed:/)).toHaveTextContent('plain failure');
    expect(screen.queryByText('stale failure')).not.toBeInTheDocument();
  });

  afterEach(() => {
    vi.useRealTimers();
  });
});
