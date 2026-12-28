import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MetaPoolStat, MetaPoolsStatus, MetaSessionInfo } from '../../lib/types.js';
import { EXIT_MS, MetasessionFlow, type FlowTarget } from './metasession-flow.js';

afterEach(() => vi.useRealTimers());

const session = (id: string, extra: Partial<MetaSessionInfo> = {}): MetaSessionInfo => ({
  id, state: 'idle', served: 1, startedAt: 0, lastActiveAt: null, inputTokens: 0, outputTokens: 0, history: [], ...extra,
});
const lane = (extra: Partial<MetaPoolStat> = {}): MetaPoolStat => ({
  size: 2, suggestedSize: 2, live: 2, idle: 2, busy: 0, ready: true, served: 0,
  sessions: [session('s1'), session('s2')], ...extra,
});
const target = (value: number, extra: Partial<FlowTarget> = {}): FlowTarget => ({
  value, min: 0, max: 4, onChange: vi.fn(), ...extra,
});

function renderFlow(props: Partial<Parameters<typeof MetasessionFlow>[0]> = {}) {
  const all = {
    status: null as MetaPoolsStatus | null, failed: false, now: 0, enabled: true, disabled: false,
    onToggle: vi.fn(), agent: target(2), ide: target(0), onOpenSession: vi.fn(), ...props,
  };
  const view = render(<MetasessionFlow {...all} />);
  return { ...all, ...view, rerenderFlow: (next: Partial<typeof all>) => view.rerender(<MetasessionFlow {...all} {...next} />) };
}

const group = (name: RegExp | string) => screen.getByRole('group', { name });
const wires = (root: Element) => [...root.querySelectorAll('.mf-wire')] as HTMLElement[];

describe('MetasessionFlow', () => {
  it('draws an idle, cold diagram with off lanes and no faults', () => {
    const { container, onToggle } = renderFlow({ enabled: false });
    expect(container.querySelector('.mf')).toHaveClass('is-cold');
    expect(group('Requests: 0 in flight')).toHaveClass('mf-tone-off');
    expect(group('CLI: off')).toBeInTheDocument();
    expect(group('Process gate: off. Process budget not reported')).toHaveTextContent('—');
    expect(group('IDE pool: not running')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem', { name: /Not running/ })).toHaveLength(2);
    expect(wires(container).every((wire) => wire.dataset.pulses === '0')).toBe(true);
    expect(screen.queryByRole('list', { name: 'Where metasessions are failing' })).toBeNull();
    const power = screen.getByRole('switch', { name: 'Keep metasessions warm' });
    expect(power).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(power);
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('animates live traffic on every wire, capped per wire, with queue dots at the gate', () => {
    const status: MetaPoolsStatus = {
      enabled: true,
      availability: { state: 'running', providerId: 'copilot', message: 'Running' },
      processAdmission: { processes: 3, warmProcesses: 2, queued: 9, closed: false, maxProcesses: 8, maxWarmProcesses: 6, maxQueued: 10 },
      pool: lane({ busy: 1, waiting: 2, sessions: [session('s1', { state: 'busy' }), session('s2', { retiring: true })] }),
      reserved: lane({ size: 1, live: 1, sessions: [session('s3')] }),
      otherCli: { interactive: 7, headless: 1 },
    };
    const { container } = renderFlow({ status, ide: target(1) });
    expect(group('Requests: 12 in flight')).toHaveClass('mf-tone-live');
    expect(group(/^Process gate: serving\. 3\/8 processes/)).toHaveTextContent('3');
    expect(container.querySelectorAll('.mf-queue i')).toHaveLength(5);
    const [inbound, , ide, agent, other] = wires(container);
    expect(inbound.dataset.pulses).toBe('4');
    expect(ide.dataset.pulses).toBe('0');
    expect(agent.dataset.pulses).toBe('3');
    expect(other.dataset.pulses).toBe('4');
    expect(group('Agent pool: 1 busy, 2 idle, 2 of 2 running, 2 queued')).toHaveTextContent('2');
    expect(container.querySelector('.mf-slot-retiring')).not.toBeNull();
    expect(screen.getByRole('listitem', { name: 'Metasession s1: Busy, 1 turns, Leased. View details' })).toHaveClass('mf-slot-busy');
    expect(group('Other CLI: 7 interactive, 1 one-shot')).toHaveTextContent('+1');
    expect(group('Other CLI: 7 interactive, 1 one-shot')).not.toHaveTextContent('No terminals');
  });

  it('marks failing stages, breaks their wire and lists faults with actions', () => {
    const status: MetaPoolsStatus = {
      enabled: true,
      processAdmission: { processes: 8, warmProcesses: 2, queued: 1, closed: false, maxProcesses: 8, maxWarmProcesses: 6, maxQueued: 10 },
      pool: lane({ bootFailure: { sessionId: 's3', message: 'spawn failed', at: 0, consecutive: 1, retryInMs: 1000 } }),
      otherCli: { interactive: 0, headless: 0 },
    };
    const { container } = renderFlow({
      status, failed: true,
      faultAction: (fault) => fault.action ? <button type="button">Fix {fault.action}</button> : null,
    });
    expect(container.querySelectorAll('.mf-break')).toHaveLength(2);
    expect(container.querySelectorAll('.mf-node-flag')).toHaveLength(2);
    expect(group('Other CLI: 0 interactive, 0 one-shot')).toHaveClass('mf-tone-idle');
    expect(group('Other CLI: 0 interactive, 0 one-shot')).toHaveTextContent('No terminals or one-shot runs');
    const faults = screen.getByRole('list', { name: 'Where metasessions are failing' });
    expect([...faults.children].map((item) => item.getAttribute('role'))).toEqual(['alert', 'status', 'alert']);
    expect(faults).toHaveTextContent('CLILive status unavailable');
    expect(screen.getByRole('button', { name: 'Fix retry-status' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Fix/ })).toHaveLength(1);
  });

  it('lists faults without actions when no renderer is given', () => {
    renderFlow({ failed: true, status: { enabled: true, reserved: lane() } });
    expect(screen.getByRole('alert')).toHaveTextContent('Live status unavailable');
    expect(group('Requests: 0 in flight')).toHaveClass('mf-tone-idle');
  });

  it('edits lane targets with clamped steppers and the suggestion', () => {
    const agent = target(2, { min: 1, max: 3 });
    const ide = target(0, { max: 1 });
    renderFlow({ status: { enabled: true, pool: lane() }, agent, ide, suggested: 3 });
    expect(screen.getByRole('button', { name: 'Fewer IDE sessions' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'More IDE sessions' }));
    expect(ide.onChange).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Fewer agent sessions' }));
    fireEvent.click(screen.getByRole('button', { name: 'More agent sessions' }));
    expect(agent.onChange).toHaveBeenNthCalledWith(1, 1);
    expect(agent.onChange).toHaveBeenNthCalledWith(2, 3);
    fireEvent.click(screen.getByRole('button', { name: 'Use suggested size 3' }));
    expect(agent.onChange).toHaveBeenLastCalledWith(3);
  });

  it('disables editing and hides a suggestion that matches the target', () => {
    renderFlow({ disabled: true, suggested: 2, agent: target(2, { max: 2 }) });
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fewer agent sessions' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'More agent sessions' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Use suggested/ })).toBeNull();
  });

  it('shows pending growth and shrink with surplus slots', () => {
    const { rerenderFlow, container } = renderFlow({
      status: { enabled: true, pool: lane({ size: 3, live: 3, sessions: [session('s1'), session('s2'), session('s3')] }) },
      agent: target(1),
    });
    expect(container.querySelector('.mf-delta-shrink')).toHaveTextContent('-2');
    expect(container.querySelectorAll('.mf-slot.is-surplus')).toHaveLength(2);
    rerenderFlow({ status: { enabled: true, pool: lane({ size: 1, live: 1, sessions: [session('s1')] }) }, agent: target(3) });
    expect(container.querySelector('.mf-delta-grow')).toHaveTextContent('+2');
    expect(screen.getAllByRole('listitem', { name: /Starts on save/ })).toHaveLength(2);
  });

  it('names why missing slots are empty and when the pool converges', () => {
    const { rerenderFlow } = renderFlow({
      status: { enabled: true, pool: lane({ live: 1, capacityLimit: { kind: 'cpu', reason: 'busy', actions: [], since: 0 }, sessions: [session('s1')] }) },
    });
    expect(screen.getByRole('listitem', { name: 'Slot 2: Held back: not enough resources' })).toBeInTheDocument();
    rerenderFlow({ status: { enabled: true, pool: lane({ live: 1, waitingForCapacity: true, sessions: [session('s1')] }) } });
    expect(screen.getByRole('listitem', { name: 'Slot 2: Waiting for a process slot' })).toBeInTheDocument();
    rerenderFlow({ status: { enabled: true, pool: lane({ sessions: [session('s1', { state: 'warming' })] }) } });
    expect(screen.getByRole('listitem', { name: 'Slot 2: Starting' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Starting sessions up to 2' })).toBeInTheDocument();
    rerenderFlow({ status: { enabled: true, pool: lane({ live: 3 }) } });
    expect(screen.getByRole('status', { name: 'Retiring sessions down to 2' })).toBeInTheDocument();
  });

  it('opens a session and animates a removed one out', () => {
    vi.useFakeTimers();
    const { onOpenSession, rerenderFlow, unmount } = renderFlow({ status: { enabled: true, pool: lane() } });
    fireEvent.click(screen.getByRole('listitem', { name: /Metasession s2/ }));
    expect(onOpenSession).toHaveBeenCalledWith('s2');
    rerenderFlow({ status: { enabled: true, pool: lane({ live: 1, sessions: [session('s1')] }) } });
    expect(screen.getByRole('listitem', { name: /Metasession s2/ })).toBeDisabled();
    rerenderFlow({ status: { enabled: true, pool: lane({ live: 1, sessions: [session('s1')] }) } });
    expect(screen.getAllByRole('listitem', { name: /Metasession s2/ })).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(EXIT_MS); });
    expect(screen.queryByRole('listitem', { name: /Metasession s2/ })).toBeNull();
    rerenderFlow({ status: { enabled: true, pool: lane({ live: 0, sessions: [] }) } });
    unmount();
    act(() => { vi.runAllTimers(); });
  });

  it('renders on-demand sessions inside the agent lane', () => {
    renderFlow({ onDemand: <span>cold run</span> });
    expect(group(/^Agent pool/)).toHaveTextContent('cold run');
  });
});
