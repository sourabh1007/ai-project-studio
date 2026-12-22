import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { IDE_COMMAND_EVENT, readScreen, takeWorkspaceActions, type IdeCommand } from '../../lib/ide-commands.js';
import { reviewBoardRunStore } from '../review-board-page/review-board-run-store.js';
import { IdeCommandHost, type IdeCommandHostControls } from './ide-command-host.js';

afterEach(() => {
  cleanup();
  takeWorkspaceActions();
  vi.restoreAllMocks();
  delete (window as unknown as { desktop?: unknown }).desktop;
});

let sequence = 0;
function send(command: string, args: Record<string, unknown> = {}, extra: Partial<IdeCommand> = {}): IdeCommand {
  const event: IdeCommand = { id: `c${++sequence}`, command, title: command, args,
    origin: { sessionId: 's1', featureId: null }, requiresApproval: false, createdAt: '', ...extra };
  act(() => { window.dispatchEvent(new CustomEvent(IDE_COMMAND_EVENT, { detail: event })); });
  return event;
}

function setup(overrides: Partial<ApiClient> = {}) {
  const session = { id: 's1', featureId: 'f1', name: 'Deck' };
  const api = {
    acknowledgeIdeCommand: vi.fn().mockResolvedValue({ ok: true }),
    completeIdeCommand: vi.fn().mockResolvedValue({ ok: true }),
    getSession: vi.fn().mockResolvedValue(session),
    getSessionFileContent: vi.fn().mockResolvedValue({ path: 'C:/s/deck.html', exists: true, tooLarge: false, content: '', encoding: 'utf8' }),
    getFeature: vi.fn().mockResolvedValue({ id: 'f1', name: 'Payments' }),
    createPlannerTask: vi.fn().mockResolvedValue({ id: 't1', title: 'Ship it' }),
    resizeMetaPool: vi.fn().mockResolvedValue({}),
    ...overrides,
  } as unknown as ApiClient;
  const controls: IdeCommandHostControls = {
    setView: vi.fn(), setSidebarOpen: vi.fn(), setTheme: vi.fn(), launchInWorkspace: vi.fn(),
  };
  render(<ApiProvider value={api}><IdeCommandHost controls={controls} /></ApiProvider>);
  const outcome = async (command: IdeCommand) => {
    await waitFor(() => expect(api.completeIdeCommand).toHaveBeenCalledWith(command.id, expect.anything()));
    return vi.mocked(api.completeIdeCommand).mock.calls.find(([id]) => id === command.id)![1];
  };
  return { api, controls, outcome, session };
}

it('acknowledges once, runs navigation and appearance commands and reports the outcome', async () => {
  const { api, controls, outcome } = setup();
  const navigate = send('navigate', { view: 'workspace' });
  act(() => { window.dispatchEvent(new CustomEvent(IDE_COMMAND_EVENT, { detail: navigate })); });
  expect(await outcome(navigate)).toEqual({ status: 'done', message: 'Showing workspace.' });
  expect(api.acknowledgeIdeCommand).toHaveBeenCalledTimes(1);
  expect(controls.setView).toHaveBeenCalledWith('workspace');
  expect(controls.setSidebarOpen).toHaveBeenCalledWith(true);
  expect((await outcome(send('navigate', { view: 'usage' }))).message).toBe('Showing usage.');
  expect((await outcome(send('toggle_sidebar', {}))).message).toBe('Toggled the sidebar.');
  expect((await outcome(send('toggle_sidebar', { open: true }))).message).toBe('Sidebar shown.');
  expect((await outcome(send('toggle_sidebar', { open: false }))).message).toBe('Sidebar hidden.');
  expect((await outcome(send('open_settings'))).message).toBe('Settings opened.');
  expect((await outcome(send('set_theme', { mode: 'dark' }))).message).toBe('Theme set to dark.');
  expect(controls.setTheme).toHaveBeenCalledWith('dark');
  expect(await outcome(send('describe_screen'))).toMatchObject({ status: 'done', data: readScreen() });
  expect((await outcome(send('unknown_thing'))).status).toBe('failed');
});

it('opens files, session views, links and reveals files', async () => {
  const revealFile = vi.fn();
  const openExternal = vi.fn();
  (window as unknown as { desktop: unknown }).desktop = { revealFile, openExternal };
  const { api, outcome, session } = setup();
  expect((await outcome(send('open_file', { path: 'deck.html', popOut: true }))).message).toContain('in its own window');
  expect((await outcome(send('open_file', { path: 'deck.html', mode: 'source' }))).message).toContain('beside the console');
  expect(takeWorkspaceActions()).toEqual([
    { type: 'open-file', session, path: 'C:/s/deck.html', mode: undefined, popOut: true },
    { type: 'open-file', session, path: 'C:/s/deck.html', mode: 'source', popOut: undefined },
  ]);
  vi.mocked(api.getSessionFileContent).mockResolvedValueOnce({ path: 'C:/s/new.md', exists: false, tooLarge: false, content: '', encoding: 'utf8' });
  expect((await outcome(send('open_file', { path: 'new.md' }))).message).toContain('does not exist yet');
  takeWorkspaceActions();
  expect((await outcome(send('open_file', { path: 'x' }, { origin: { sessionId: null, featureId: null } }))))
    .toEqual({ status: 'failed', message: 'This command needs to come from a console session.' });
  expect((await outcome(send('open_session_changes', { view: 'code-graph' }))).status).toBe('done');
  expect((await outcome(send('open_session_changes'))).message).toBe('Opened the changes view of this session.');
  expect(takeWorkspaceActions().map((action) => action.type === 'open-session-view' && action.view)).toEqual(['code-graph', 'changes']);
  expect((await outcome(send('open_url', { url: 'https://x.dev' }))).status).toBe('done');
  expect(openExternal).toHaveBeenCalledWith('https://x.dev');
  expect((await outcome(send('open_url', { url: 'file:///c' }))).status).toBe('failed');
  expect((await outcome(send('reveal_file', { path: 'deck.html' }))).message).toBe('Showed C:/s/deck.html in the file manager.');
  expect((await outcome(send('reveal_file', { path: 'C:/a.txt' }, { origin: { sessionId: null, featureId: null } }))).status).toBe('done');
  expect(revealFile).toHaveBeenLastCalledWith('C:/a.txt');
  delete (window as unknown as { desktop?: unknown }).desktop;
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  await outcome(send('open_url', { url: 'https://y.dev' }));
  expect(open).toHaveBeenCalledWith('https://y.dev', '_blank', 'noopener,noreferrer');
  expect((await outcome(send('reveal_file', { path: 'a' }))).message).toContain('needs the desktop app');
  expect((await outcome(send('reveal_file', {}, { origin: { sessionId: null, featureId: null } }))).status).toBe('failed');
});

it('shows notifications, and runs reviews, planner tasks and pool resizes', async () => {
  const enqueue = vi.spyOn(reviewBoardRunStore, 'enqueueBulk').mockImplementation(() => undefined);
  const { api, controls, outcome } = setup();
  await outcome(send('notify', { message: 'Deck ready', level: 'success' }));
  expect(screen.getByText('Deck ready')).toBeVisible();
  await outcome(send('notify', { message: 'Plain', level: 'loud' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]!);
  expect(screen.queryByText('Deck ready')).toBeNull();
  expect((await outcome(send('start_review'))).message).toContain('Payments');
  expect(enqueue).toHaveBeenCalledWith(['f1'], api, { retry: true });
  expect(controls.launchInWorkspace).toHaveBeenCalledWith({ kind: 'review-board', feature: { id: 'f1', name: 'Payments' } });
  await outcome(send('start_review', { featureId: 'f2' }));
  expect(api.getFeature).toHaveBeenLastCalledWith('f2');
  await outcome(send('start_review', {}, { origin: { sessionId: null, featureId: 'f3' } }));
  expect(api.getFeature).toHaveBeenLastCalledWith('f3');
  expect((await outcome(send('start_review', {}, { origin: { sessionId: null, featureId: null } }))).status).toBe('failed');
  expect(await outcome(send('create_planner_task', { title: 'Ship it', description: 'Today' })))
    .toEqual({ status: 'done', message: 'Added "Ship it" to the Task Tracker.', data: { id: 't1' } });
  expect(api.createPlannerTask).toHaveBeenLastCalledWith({ title: 'Ship it', notes: 'Today' });
  await outcome(send('create_planner_task', { title: 'Ship it' }));
  expect(api.createPlannerTask).toHaveBeenLastCalledWith({ title: 'Ship it' });
  expect((await outcome(send('set_metasession_pool_size', { size: 6 }))).message).toBe('Keeping 6 warm metasessions ready.');
  expect((await outcome(send('set_metasession_pool_size', { size: 99 }))).status).toBe('failed');
  vi.mocked(api.resizeMetaPool).mockRejectedValueOnce(new Error('Pool busy'));
  expect(await outcome(send('set_metasession_pool_size', { size: 2 }))).toEqual({ status: 'failed', message: 'Pool busy' });
  vi.mocked(api.resizeMetaPool).mockRejectedValueOnce('down');
  expect((await outcome(send('set_metasession_pool_size', { size: 2 }))).message).toBe('down');
});

it('waits for the user before commands that need approval', async () => {
  const { api, outcome } = setup({ completeIdeCommand: vi.fn().mockRejectedValue(new Error('offline')) } as Partial<ApiClient>);
  const review = send('create_planner_task', { title: 'Ship it' }, { requiresApproval: true, title: 'Create a Task Tracker task' });
  expect(screen.getByText('Create a Task Tracker task (title: Ship it)')).toBeVisible();
  expect(api.createPlannerTask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Allow/ }));
  expect((await outcome(review)).status).toBe('done');
  const declined = send('set_theme', { mode: 'dark' }, { requiresApproval: true });
  fireEvent.click(screen.getByRole('button', { name: /Decline/ }));
  expect(await outcome(declined)).toEqual({ status: 'declined', message: 'The user declined this in the IDE.' });
});

it('tolerates commands that omit optional arguments', async () => {
  const revealFile = vi.fn();
  (window as unknown as { desktop: unknown }).desktop = { revealFile };
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const { api, controls, outcome } = setup();
  await outcome(send('toggle_sidebar', {}));
  const toggle = vi.mocked(controls.setSidebarOpen).mock.calls[0]![0] as (current: boolean) => boolean;
  expect(toggle(true)).toBe(false);
  expect((await outcome(send('open_url', { url: 'https://z.dev' }))).status).toBe('done');
  expect(open).toHaveBeenCalledWith('https://z.dev', '_blank', 'noopener,noreferrer');
  expect((await outcome(send('open_url', {}))).status).toBe('failed');
  await outcome(send('open_file', {}));
  expect(api.getSessionFileContent).toHaveBeenLastCalledWith('s1', '');
  await outcome(send('reveal_file', {}));
  expect(api.getSessionFileContent).toHaveBeenLastCalledWith('s1', '');
  expect((await outcome(send('reveal_file', {}, { origin: { sessionId: null, featureId: null } }))).message).toBe('Showed  in the file manager.');
  expect(revealFile).toHaveBeenLastCalledWith('');
  expect((await outcome(send('notify', {}))).message).toBe('Notification shown.');
  await outcome(send('create_planner_task', {}));
  expect(api.createPlannerTask).toHaveBeenLastCalledWith({ title: '' });
});

it('forgets the oldest command ids past its limit', async () => {
  const { api } = setup();
  for (let index = 0; index < 205; index += 1) send('describe_screen');
  await waitFor(() => expect(api.completeIdeCommand).toHaveBeenCalledTimes(205));
});
