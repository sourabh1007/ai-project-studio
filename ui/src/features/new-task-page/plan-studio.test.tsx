import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, createApiClient } from '../../lib/api.js';
import { onTerminalInsert } from '../../lib/terminal-insert.js';
import type { Feature, NewTaskLivePlan, NewTaskRun, Session } from '../../lib/types.js';
import { PLANNING_CONSOLE_PROMPT, PlanStudio } from './plan-studio.js';

vi.mock('../../components/terminal-view.js', () => ({
  TerminalView: ({ sessionId, onExit }: { sessionId: string; onExit?: (code: number | null) => void }) => (
    <div data-testid="terminal">
      console {sessionId}
      <button type="button" onClick={() => onExit?.(0)}>end console</button>
    </div>
  ),
}));
vi.mock('../../components/mermaid-diagram.js', () => ({
  MermaidDiagram: ({ code }: { code: string }) => <figure data-testid="mermaid">{code}</figure>,
}));

const feature = { id: 'f1', name: 'Feature one' } as Feature;
const storageKey = 'cw-new-task-console:f1:att';
const session = { id: 's1' } as Session;
const plan: NewTaskLivePlan = {
  title: 'Add upload retry',
  summary: 'Retries S3 uploads.',
  problem: 'Uploads fail on flaky networks.',
  plan: '## Goal\nRetry uploads\n\n```mermaid\nflowchart LR\n A-->B\n```\n## Steps\n1. Add retry',
  suggestions: [
    { kind: 'question', text: 'Which client?', prompt: 'Which upload client should retry?' },
    { kind: 'risk', text: 'Rate limits?', prompt: 'How do we avoid rate limits?' },
    { kind: 'next-step', text: 'Read the client', prompt: 'Open src/upload.ts' },
  ],
};
const runOf = (over: Partial<NewTaskRun> = {}) => ({ id: 'att', status: 'planned', plan: plan.plan, ...over }) as NewTaskRun;

function setup(props: Partial<Parameters<typeof PlanStudio>[0]> = {}) {
  const api = createApiClient();
  const spies = {
    session: vi.spyOn(api, 'createTerminalSession').mockResolvedValue(session),
    console: vi.spyOn(api, 'getNewTaskConsole').mockResolvedValue({ text: '> add retry to uploads\n● Which client?' }),
    live: vi.spyOn(api, 'livePlanNewTask').mockResolvedValue(plan),
    adopt: vi.spyOn(api, 'adoptNewTaskPlan').mockResolvedValue({ run: runOf() }),
  };
  const onAdopted = vi.fn();
  const view = render(
    <ApiProvider value={api}>
      <PlanStudio feature={feature} attachmentId="att" autoStart={false} onAdopted={onAdopted} {...props} />
    </ApiProvider>,
  );
  return { api, spies, onAdopted, view };
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Waits for the first console poll, then lets the discussion pause long enough to plan. */
async function discussed() {
  await screen.findByText(/add retry to uploads/);
  await advance(3_000);
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PlanStudio', () => {
  it('starts a planning console for a fresh task, then previews the discussion live', async () => {
    const h = setup({ autoStart: true });
    await waitFor(() => expect(h.spies.session).toHaveBeenCalledWith('f1', { kind: 'dev', prompt: PLANNING_CONSOLE_PROMPT }, expect.anything()));
    expect(await screen.findByTestId('terminal')).toHaveTextContent('console s1');
    expect(window.localStorage.getItem(storageKey)).toBe('s1');
    await waitFor(() => expect(h.spies.console).toHaveBeenCalledWith('f1', 'att', 's1', expect.any(AbortSignal)));
    expect(await screen.findByText(/add retry to uploads/)).toBeInTheDocument();
    expect(screen.getByLabelText('Console live')).toBeInTheDocument();
  });

  it('re-plans once the discussion pauses and renders the plan, diagram and suggestions', async () => {
    window.localStorage.setItem(storageKey, 's1');
    const h = setup();
    await screen.findByText(/add retry to uploads/);
    expect(h.spies.live).not.toHaveBeenCalled();
    await advance(3_000);
    await waitFor(() => expect(h.spies.live).toHaveBeenCalledWith('f1', 'att', { sessionId: 's1', previousPlan: undefined }, expect.any(AbortSignal)));
    expect(await screen.findByText('Add upload retry')).toBeInTheDocument();
    expect(screen.getByTestId('mermaid')).toHaveTextContent('flowchart LR');
    expect(screen.getByText('Retry uploads')).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Which client\?|Rate limits\?|Read the client/ })).toHaveLength(3);
    // Unchanged discussion: no further metasession turns.
    await advance(5_000);
    expect(h.spies.live).toHaveBeenCalledOnce();
  });

  it('inserts a picked suggestion into the console and says when the console is not ready', async () => {
    window.localStorage.setItem(storageKey, 's1');
    setup();
    await discussed();
    const chip = await screen.findByRole('button', { name: /Which client\?/ });
    const accept = vi.fn(() => true);
    const stop = onTerminalInsert('s1', accept);
    fireEvent.click(chip);
    expect(accept).toHaveBeenCalledWith('Which upload client should retry?');
    expect(screen.getByText(/Added to the console/)).toBeInTheDocument();
    stop();
    fireEvent.click(screen.getByRole('button', { name: /Rate limits\?/ }));
    expect(screen.getByText(/console is not ready yet/)).toBeInTheDocument();
  });

  it('keeps the last good plan when a thin discussion returns none, and reports planner failures', async () => {
    window.localStorage.setItem(storageKey, 's1');
    const h = setup();
    await discussed();
    await screen.findByText('Add upload retry');
    h.spies.live.mockResolvedValueOnce({ title: null, summary: null, problem: null, plan: '', suggestions: [] });
    fireEvent.click(screen.getByRole('button', { name: /Update now/ }));
    await waitFor(() => expect(h.spies.live).toHaveBeenCalledTimes(2));
    expect(h.spies.live.mock.calls[1][2]).toEqual({ sessionId: 's1', previousPlan: plan.plan });
    expect(await screen.findByText('Retry uploads')).toBeInTheDocument();
    expect(screen.getByText('Add upload retry')).toBeInTheDocument();
    h.spies.live.mockRejectedValueOnce(new ApiError(500, 'The planner is busy'));
    fireEvent.click(screen.getByRole('button', { name: /Update now/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The planner is busy');
  });

  it('downloads the agent-ready plan and adopts it as the approved plan', async () => {
    window.localStorage.setItem(storageKey, 's1');
    const h = setup();
    await discussed();
    await screen.findByText('Add upload retry');
    const createUrl = vi.fn(() => 'blob:plan');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: revoke });
    let downloaded = '';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloaded = this.download;
    });
    fireEvent.click(screen.getByRole('button', { name: /Download plan/ }));
    expect(downloaded).toBe('add-upload-retry.plan.md');
    const blob = (createUrl.mock.calls[0] as unknown as [Blob])[0];
    const content = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(content).toContain('kind: agent-task-plan');
    expect(revoke).toHaveBeenCalledWith('blob:plan');
    click.mockRestore();

    fireEvent.click(screen.getByRole('button', { name: /Use this plan/ }));
    await waitFor(() => expect(h.onAdopted).toHaveBeenCalledWith(runOf()));
    expect(h.spies.adopt).toHaveBeenCalledWith('f1', 'att', {
      problem: plan.problem, context: plan.summary, plan: plan.plan, title: plan.title, summary: plan.summary,
    });
  });

  it('falls back to the summary or title as the problem and shows adoption failures', async () => {
    window.localStorage.setItem(storageKey, 's1');
    const h = setup();
    h.spies.live.mockResolvedValue({ ...plan, problem: null, summary: null, title: null });
    await discussed();
    await screen.findByText('Retry uploads');
    h.spies.adopt.mockRejectedValueOnce(new Error('Worktree is busy'));
    fireEvent.click(screen.getByRole('button', { name: /Use this plan/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Worktree is busy');
    expect(h.spies.adopt).toHaveBeenCalledWith('f1', 'att', expect.objectContaining({
      problem: 'Feature one — New Task', context: '',
    }));
    expect(h.onAdopted).not.toHaveBeenCalled();
  });

  it('offers a new console when the planning console ends or is gone', async () => {
    window.localStorage.setItem(storageKey, 'old');
    const h = setup();
    h.spies.console.mockRejectedValue(new ApiError(400, 'The planning console is not running.'));
    await advance(2_000);
    expect(await screen.findByText(/planning console has ended/)).toBeInTheDocument();
    h.spies.console.mockResolvedValue({ text: '' });
    fireEvent.click(screen.getByRole('button', { name: /Start a new console/ }));
    expect(await screen.findByTestId('terminal')).toHaveTextContent('console s1');
    fireEvent.click(screen.getByRole('button', { name: 'end console' }));
    expect(await screen.findByRole('button', { name: /Start a new console/ })).toBeInTheDocument();
  });

  it('waits for the user to start the console, surfaces start failures and ignores transient poll errors', async () => {
    const h = setup();
    expect(screen.getByText(/The plan on the right updates as you talk/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Update now/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Use this plan/ })).toBeDisabled();
    h.spies.session.mockRejectedValueOnce('CLI limit reached');
    fireEvent.click(screen.getByRole('button', { name: /Start planning console/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('CLI limit reached');
    h.spies.console.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: /Start planning console/ }));
    expect(await screen.findByTestId('terminal')).toBeInTheDocument();
    await advance(2_000);
    expect(screen.queryByText(/planning console has ended/)).not.toBeInTheDocument();
  });

  it('pauses polling while the window is hidden and keeps working when storage is blocked', async () => {
    const original = { get: Storage.prototype.getItem, set: Storage.prototype.setItem };
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (key === storageKey) throw new Error('blocked');
      return original.get.call(this, key);
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === storageKey) throw new Error('blocked');
      original.set.call(this, key, value);
    });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const h = setup({ autoStart: true });
    expect(await screen.findByTestId('terminal')).toBeInTheDocument();
    await advance(3_000);
    expect(h.spies.console).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    await advance(2_000);
    expect(h.spies.console).toHaveBeenCalled();
    getItem.mockRestore();
    setItem.mockRestore();
  });

  it('does not auto-start or plan while disabled, and aborts an in-flight turn on unmount', async () => {
    window.localStorage.setItem(storageKey, 's1');
    const h = setup({ disabled: true, autoStart: true });
    await advance(4_000);
    expect(h.spies.session).not.toHaveBeenCalled();
    expect(h.spies.live).not.toHaveBeenCalled();
    h.view.unmount();

    let signal: AbortSignal | undefined;
    const second = setup();
    second.spies.live.mockImplementation((_f, _a, _b, s) => { signal = s; return new Promise(() => {}); });
    await discussed();
    await waitFor(() => expect(signal).toBeDefined());
    expect(screen.getByText('Updating…')).toBeInTheDocument();
    expect(screen.getByText(/Drafting the first plan/)).toBeInTheDocument();
    second.view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});
