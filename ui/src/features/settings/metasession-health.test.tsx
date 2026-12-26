import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { MetaHealth, MetaPoolStat, MetaPoolsStatus } from '../../lib/types.js';
import { clearToasts, getToasts } from '../../lib/toasts.js';
import { getNotificationCenter } from '../../lib/notification-center.js';
import { OPEN_METASESSIONS_EVENT } from '../../lib/metasession-view.js';
import { resetMetasessionHealth, useMetasessionHealthAlerts } from '../../hooks/use-metasession-health.js';
import {
  CliLoginModal, MetasessionCapacityChart, MetasessionHealthBanner, MetasessionHealthPanel, MetasessionLane,
  MetasessionLaneLegend, MetasessionOtherCli, MetasessionUsagePanel,
} from './metasession-health.js';

afterEach(() => {
  resetMetasessionHealth();
  act(() => clearToasts());
});

const health = (overrides: Partial<MetaHealth> = {}): MetaHealth => ({
  state: 'needs-action', since: 0, message: 'Metasessions cannot sign in.', actions: ['sign-in-github', 'open-cli-login', 'retry'],
  activeSource: 'ide-token', pinnedSource: 'auto', rememberedSource: 'provider-default',
  lastFailure: { kind: 'auth', summary: '401 unauthorized', at: 0 },
  incidents: [{ id: 'i1', kind: 'auth', summary: '401 unauthorized', trigger: 'auto', openedAt: 0,
    attempts: [{ source: 'ide-token', at: 1, ok: false, kind: 'auth', summary: '401' }, { source: 'provider-default', at: 2, ok: true }],
    resolvedAt: 3, resolution: 'Recovered using the CLI’s own sign-in.' }],
  ...overrides,
});

const pools = (h?: MetaHealth): MetaPoolsStatus => ({ enabled: true, availability: { state: 'running', providerId: 'agency', message: '' }, ...(h ? { health: h } : {}) });

function api(overrides: Partial<ApiClient> = {}) {
  return {
    recoverMetaPool: vi.fn().mockResolvedValue(pools(health({ state: 'recovering' }))),
    restartMetaPool: vi.fn().mockResolvedValue(pools()),
    setMetaCredentialSource: vi.fn().mockResolvedValue(pools()),
    getMetaPoolsSummary: vi.fn().mockResolvedValue(pools(health())),
    getMetaUsage: vi.fn().mockResolvedValue({
      hours: 24, totals: { turns: 3, failed: 1, running: 0, warm: 2, cold: 1, inputTokens: 1500, outputTokens: 100, credits: 2.5 },
      services: [
        { service: 'Review board', turns: 2, failed: 1, running: 0, warm: 1, cold: 1, inputTokens: 1000, outputTokens: 50, credits: 2, avgDurationMs: 2500 },
        { service: 'PR review', turns: 1, failed: 0, running: 0, warm: 1, cold: 0, inputTokens: 500, outputTokens: 50, credits: 0.5, avgDurationMs: null },
      ],
    }),
    githubSignInStart: vi.fn().mockReturnValue(new Promise(() => {})),
    ...overrides,
  } as unknown as ApiClient & Record<string, ReturnType<typeof vi.fn>>;
}

describe('MetasessionHealthPanel', () => {
  it('explains what is wrong, what was tried, and runs the one-click fixes', async () => {
    const client = api();
    const onChanged = vi.fn();
    render(<ApiProvider value={client}><MetasessionHealthPanel health={health()} providerId="agency" onChanged={onChanged} /></ApiProvider>);
    expect(screen.getByRole('alert')).toHaveTextContent('Metasessions need your help');
    expect(screen.getByText(/Last error \(auth\): 401 unauthorized/)).toBeInTheDocument();
    expect(screen.getByText('IDE GitHub sign-in (gh token) failed: 401')).toBeInTheDocument();
    expect(screen.getByText(/Remembered: The CLI’s own sign-in/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    await waitFor(() => expect(client.recoverMetaPool).toHaveBeenCalledOnce());
    await waitFor(() => expect(onChanged).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Credential'), { target: { value: 'provider-default' } });
    await waitFor(() => expect(client.setMetaCredentialSource).toHaveBeenCalledWith('provider-default'));

    fireEvent.click(screen.getByRole('button', { name: 'Sign in to the CLI' }));
    expect(screen.getByText('agency copilot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I’ve signed in — retry' }));
    await waitFor(() => expect(client.recoverMetaPool).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Sign in to GitHub' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('shows failures of an action and offers verify/restart when healthy', async () => {
    const client = api({ restartMetaPool: vi.fn().mockRejectedValue(new Error('restart refused')) as never });
    render(<ApiProvider value={client}>
      <MetasessionHealthPanel health={health({ state: 'healthy', actions: [], incidents: [], rememberedSource: null, message: 'Metasessions are working.' })}
        providerId="copilot" onChanged={() => {}} />
    </ApiProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Metasessions are healthy');
    fireEvent.click(screen.getByRole('button', { name: /Restart sessions/ }));
    expect(await screen.findByText('restart refused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Verify now/ }));
    await waitFor(() => expect(client.recoverMetaPool).toHaveBeenCalledOnce());
  });

  it('restarts from a degraded state and hides settings in compact mode', async () => {
    const client = api();
    const { container } = render(<ApiProvider value={client}>
      <MetasessionHealthPanel compact health={health({ state: 'degraded', actions: ['restart', 'retry'] })} providerId={undefined} onChanged={() => {}} />
    </ApiProvider>);
    expect(container.querySelector('.mh-source')).toBeNull();
    expect(container.querySelector('.mh-incidents')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restart sessions' }));
    await waitFor(() => expect(client.restartMetaPool).toHaveBeenCalledOnce());
  });

  it('renders nothing without health', () => {
    const { container } = render(<ApiProvider value={api()}><MetasessionHealthPanel health={undefined} providerId={undefined} onChanged={() => {}} /></ApiProvider>);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('CliLoginModal', () => {
  it('names the copilot command and can be cancelled', () => {
    const onClose = vi.fn();
    render(<CliLoginModal providerId="copilot" onClose={onClose} onDone={() => {}} />);
    expect(screen.getByText('copilot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy copilot' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('metasession lanes', () => {
  const session = (id: string, extra: Partial<MetaPoolStat['sessions'][number]> = {}) => ({
    id, state: 'idle' as const, served: 0, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [], ...extra,
  });

  it('labels each lane with its tag, purpose and live counts', () => {
    const stats = { size: 3, live: 3, idle: 1, busy: 1, waiting: 2,
      sessions: [session('ide1'), session('ide2', { state: 'busy' }), session('ide3', { state: 'warming' }), session('ide4', { retiring: true })] };
    render(<MetasessionLane lane="ide" stats={stats}><span>chips</span></MetasessionLane>);
    const lane = screen.getByRole('region', { name: 'IDE pool' });
    expect(lane).toHaveTextContent('IDE');
    expect(lane).toHaveTextContent('1 busy1 idle1 starting3/3 reserved2 queued');
    expect(lane).toHaveTextContent('Reserved for IDE background jobs');
    expect(lane).toHaveTextContent('chips');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains when resources hold the agent pool below its maximum and what to do', () => {
    render(<MetasessionLane lane="agent" stats={{ size: 10, live: 4, idle: 4, busy: 0, sessions: [session('s1')],
      capacityLimit: { kind: 'memory', reason: 'Only 900 MB free.', actions: ['Close other apps.', 'Lower the limit.'], since: 0 } }}>
      {null}
    </MetasessionLane>);
    expect(screen.getByRole('region', { name: 'Agent pool' })).toHaveTextContent('1/10 max');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Running 1 of 10: not enough resources to add more.');
    expect(alert).toHaveTextContent('Only 900 MB free.');
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Close other apps.', 'Lower the limit.']);
  });

  it('counts other CLI processes and keys every colour', () => {
    const { rerender } = render(<MetasessionOtherCli otherCli={{ interactive: 1, headless: 2 }} />);
    expect(screen.getByRole('region', { name: 'Other CLI' })).toHaveTextContent('1 interactive terminal2 one-shot runs');
    rerender(<MetasessionOtherCli otherCli={{ interactive: 3, headless: 1 }} />);
    expect(screen.getByRole('region', { name: 'Other CLI' })).toHaveTextContent('3 interactive terminals1 one-shot run');
    rerender(<MetasessionLaneLegend reserved other />);
    expect(screen.getByRole('note', { name: 'Metasession colour key' })).toHaveTextContent('IDE poolAgent poolOther CLIidlebusystarting');
    rerender(<MetasessionLaneLegend reserved={false} other={false} />);
    expect(screen.getByRole('note', { name: 'Metasession colour key' })).not.toHaveTextContent('IDE pool');
  });
});
describe('usage and capacity', () => {
  it('draws usage per service, switching measure and window', async () => {
    const client = api();
    render(<ApiProvider value={client}><MetasessionUsagePanel /></ApiProvider>);
    expect(await screen.findByText('Review board')).toBeInTheDocument();
    expect(screen.getByText(/3 turns · 2 warm · 1 cold · 1 failed · 1.6k tokens · 2.5 credits/)).toBeInTheDocument();
    expect(screen.getByText(/1 warm · 1 cold · 1 failed · avg/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Credits' }));
    expect(screen.getByRole('radio', { name: 'Credits' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.change(screen.getByLabelText('Window'), { target: { value: '168' } });
    await waitFor(() => expect(client.getMetaUsage).toHaveBeenLastCalledWith(168));
  });

  it('says when nothing used metasessions', async () => {
    const client = api({ getMetaUsage: vi.fn().mockResolvedValue({ hours: 24, services: [],
      totals: { turns: 0, failed: 0, running: 0, warm: 0, cold: 0, inputTokens: 0, outputTokens: 0, credits: 0 } }) as never });
    render(<ApiProvider value={client}><MetasessionUsagePanel /></ApiProvider>);
    expect(await screen.findByText('No metasession work in this window.')).toBeInTheDocument();
  });

  it('charts capacity only when there is history', () => {
    const { container, rerender } = render(<MetasessionCapacityChart history={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<MetasessionCapacityChart history={{ error: null, samples: [
      { at: 0, provider: 'p', model: null, busy: 1, idle: 2, warming: 0, processes: 3, queued: 0 },
      { at: 1, provider: 'p', model: null, busy: 2, idle: 1, warming: 1, processes: 4, queued: 1 },
    ] }} />);
    expect(screen.getByText('peak 4')).toBeInTheDocument();
  });
});

describe('shared metasession health', () => {
  function Alerts() {
    useMetasessionHealthAlerts();
    return <MetasessionHealthBanner />;
  }

  it('alerts once when metasessions need the user, opens Settings from the alert, and announces recovery', async () => {
    let current = pools(health());
    const client = api({ getMetaPoolsSummary: vi.fn(async () => current) as never });
    const opened = vi.fn();
    window.addEventListener(OPEN_METASESSIONS_EVENT, opened);
    render(<ApiProvider value={client}><Alerts /></ApiProvider>);
    await waitFor(() => expect(getToasts()).toHaveLength(1));
    expect(getToasts()[0]).toMatchObject({ kind: 'error', title: 'Metasessions need your help', durationMs: null });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    getToasts()[0]!.action!.onSelect();
    expect(opened).toHaveBeenCalledOnce();
    window.removeEventListener(OPEN_METASESSIONS_EVENT, opened);

    current = pools(health({ state: 'healthy', actions: [], message: 'Metasessions are working.' }));
    const { refreshMetasessionHealth } = await import('../../hooks/use-metasession-health.js');
    await act(async () => { await refreshMetasessionHealth(); });
    expect(getToasts().at(-1)).toMatchObject({ kind: 'success', title: 'Metasessions recovered' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const toasts = getToasts().length;
    current = pools(health({ state: 'degraded', actions: [], message: 'One worker is down.' }));
    await act(async () => { await refreshMetasessionHealth(); });
    expect(getNotificationCenter().entries[0]).toMatchObject({ title: 'Metasession pool degraded', severity: 'info',
      target: { kind: 'view', view: 'settings', section: 'metasession' } });
    current = pools(health({ state: 'healthy', actions: [], message: 'All workers are ready.' }));
    await act(async () => { await refreshMetasessionHealth(); });
    expect(getNotificationCenter().entries[0]).toMatchObject({ title: 'Metasession pool recovered', kind: 'success' });
    expect(getToasts()).toHaveLength(toasts);
  });

  it('keeps the last health when a poll fails and skips polls while hidden', async () => {
    const getMetaPoolsSummary = vi.fn().mockResolvedValueOnce(pools(health())).mockRejectedValue(new Error('offline'));
    render(<ApiProvider value={api({ getMetaPoolsSummary: getMetaPoolsSummary as never })}><MetasessionHealthBanner /></ApiProvider>);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    const { refreshMetasessionHealth } = await import('../../hooks/use-metasession-health.js');
    await act(async () => { await refreshMetasessionHealth(); });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const calls = getMetaPoolsSummary.mock.calls.length;
    await act(async () => { await refreshMetasessionHealth(); });
    expect(getMetaPoolsSummary).toHaveBeenCalledTimes(calls);
    hidden.mockRestore();
  });

  it('ignores a slow older poll that answers after a newer one', async () => {
    let answerFirst!: (status: MetaPoolsStatus) => void;
    const getMetaPoolsSummary = vi.fn()
      .mockReturnValueOnce(new Promise<MetaPoolsStatus>((resolve) => { answerFirst = resolve; }))
      .mockResolvedValue(pools(health({ state: 'healthy', actions: [], message: 'Metasessions are working.' })));
    render(<ApiProvider value={api({ getMetaPoolsSummary: getMetaPoolsSummary as never })}><MetasessionHealthBanner /></ApiProvider>);
    const { refreshMetasessionHealth } = await import('../../hooks/use-metasession-health.js');
    await act(async () => { await refreshMetasessionHealth(); });
    await act(async () => { answerFirst(pools(health())); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
