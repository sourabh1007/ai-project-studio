import { describe, expect, it } from 'vitest';
import {
  bugBashNotification, connectionNotification, meetingSyncNotification, newTaskNotification, reviewSettledNotification,
  terminalInputNotification, updateNotification,
} from './notification-events.js';
import type { ReviewBoardRunState } from '../review-board-page/review-board-run-store.js';
import type { MeetingsStatus, ReviewBoard } from '../../lib/types.js';
import { initialUpdateState, type UpdateState } from '../../lib/update-state.js';

const board = { pull: { number: 12, title: 'Add caching', url: 'u' }, summary: { open: 3, blocking: 1, warnings: 2, suggestions: 0 } } as unknown as ReviewBoard;
const progress = (status: string) => ({ status }) as ReviewBoardRunState['progress'][string];
const review = (overrides: Partial<ReviewBoardRunState>): ReviewBoardRunState => ({
  board, loadError: null, prep: { active: false, message: '', error: null }, progress: { a: progress('done') }, ...overrides,
}) as ReviewBoardRunState;

describe('reviewSettledNotification', () => {
  it('reports failures from preparation or loading', () => {
    expect(reviewSettledNotification('f1', review({ prep: { active: false, message: '', error: 'No graph' } }))).toMatchObject({
      kind: 'error', title: 'Review failed · PR #12', message: 'No graph', source: 'Review Board · PR #12',
      target: { kind: 'agent', featureId: 'f1', agentId: 'review-board' }, actionLabel: 'Open review',
    });
    const failed = reviewSettledNotification('f1', review({ board: null, loadError: 'Gone' }))!;
    expect(failed).toMatchObject({ title: 'Review failed', source: 'Review Board' });
    expect(failed.groupTitle!(3)).toBe('3 reviews failed');
  });

  it('reports a finished pass with its findings and perspective errors', () => {
    const done = reviewSettledNotification('f1', review({}))!;
    expect(done).toMatchObject({ kind: 'success', title: 'Review finished · PR #12', message: 'Add caching — 1 blocking finding, 2 warnings.' });
    expect(done.groupTitle!(2)).toBe('2 reviews finished');
    const partial = reviewSettledNotification('f1', review({ progress: { a: progress('done'), b: progress('error') },
      board: { ...board, pull: undefined, summary: { ...board.summary, blocking: 2, warnings: 1 } } as unknown as ReviewBoard }))!;
    expect(partial).toMatchObject({ kind: 'warning', title: 'Review finished', message: '2 blocking findings, 1 warning; 1 perspective could not be analysed.' });
  });

  it('stays quiet when nothing ran or work is still in flight', () => {
    expect(reviewSettledNotification('f1', review({ board: null }))).toBeNull();
    expect(reviewSettledNotification('f1', review({ progress: {} }))).toBeNull();
    expect(reviewSettledNotification('f1', review({ progress: { a: progress('pending') } }))).toBeNull();
    expect(reviewSettledNotification('f1', review({ progress: { a: progress('analyzing') } }))).toBeNull();
  });
});

describe('newTaskNotification', () => {
  const run = (status: string, extra = {}) => ({ id: 'a1', status, error: null, ...extra }) as Record<string, unknown>;
  const describeRun = (previous: unknown, next: unknown) => newTaskNotification('f1', 'a1', 'Caching', previous as never, next as never);

  it('announces a ready plan, an opened PR and failures', () => {
    expect(describeRun(run('planning'), run('planned', { title: 'Cache users' }))).toMatchObject({
      kind: 'success', title: 'Plan ready for review', message: 'Cache users', source: 'New Task · Caching',
      target: { kind: 'agent', featureId: 'f1', agentId: 'new-task', attachmentId: 'a1' }, actionLabel: 'Open task',
    });
    expect(describeRun(run('implementing'), run('pr-created', { prNumber: 7 }))!.message).toBe('Caching — pull request #7 opened.');
    expect(describeRun(run('implementing'), run('pr-created'))!.message).toBe('Caching');
    expect(describeRun(run('planning'), run('failed', { error: 'No repo' }))).toMatchObject({ title: 'Planning failed', message: 'No repo' });
    expect(describeRun(run('implementing'), run('failed'))).toMatchObject({ title: 'Implementation failed', message: 'Caching' });
  });

  it('ignores first readings, other runs and uninteresting changes', () => {
    expect(describeRun(null, run('planned'))).toBeNull();
    expect(describeRun(run('planned'), null)).toBeNull();
    expect(describeRun(run('planning'), { ...run('planned'), id: 'other' })).toBeNull();
    expect(describeRun(run('planned'), run('planned'))).toBeNull();
    expect(describeRun(run('draft'), run('planning'))).toBeNull();
    expect(describeRun(run('planned'), run('failed'))).toBeNull();
  });
});

describe('bugBashNotification', () => {
  const run = (status: string, extra = {}) => ({ id: 'b1', status, error: null, ...extra }) as Record<string, unknown>;
  const describeRun = (previous: unknown, next: unknown) => bugBashNotification('f1', 'b1', 'Login', previous as never, next as never);

  it('announces reports, ready scenarios and failures', () => {
    expect(describeRun(run('running'), run('reported', { scenarios: [{ status: 'fail' }, { status: 'blocked' }, { status: 'pass' }] })))
      .toMatchObject({ kind: 'warning', title: 'Bug bash finished', message: '3 scenarios: 1 failed, 1 blocked.', actionLabel: 'Open bug bash' });
    expect(describeRun(run('running'), run('reported'))).toMatchObject({ kind: 'success', message: '0 scenarios: 0 failed, 0 blocked.' });
    expect(describeRun(run('generating'), run('generated'))).toMatchObject({ severity: 'info', title: 'Bug bash scenarios ready' });
    expect(describeRun(run('generating'), run('failed', { error: 'Boom' }))).toMatchObject({ title: 'Bug bash failed', message: 'Boom' });
    expect(describeRun(run('running'), run('failed'))).toMatchObject({ message: 'Login' });
  });

  it('ignores first readings and other transitions', () => {
    expect(describeRun(null, run('reported'))).toBeNull();
    expect(describeRun(run('running'), null)).toBeNull();
    expect(describeRun(run('running'), { ...run('reported'), id: 'x' })).toBeNull();
    expect(describeRun(run('reported'), run('reported'))).toBeNull();
    expect(describeRun(run('draft'), run('generating'))).toBeNull();
    expect(describeRun(run('generated'), run('failed'))).toBeNull();
  });
});

describe('meetingSyncNotification', () => {
  const status = (overrides: Partial<MeetingsStatus> = {}): MeetingsStatus => ({
    enabled: true, available: true, unavailableReason: null, running: false, phase: 'idle', syncRequested: false, lastSyncAt: 't1',
    nextSyncAt: null, retryAt: null, lastError: null, importing: false,
    progress: { meetings: 4, attended: 3, probesPending: 0, daysPending: 0, summariesPending: 0 },
    lookbackDays: 30, workiqEnabled: true, summaryEnabled: true, ...overrides,
  });

  it('reports a finished import, new meetings and new failures', () => {
    const progress = (meetings: number) => ({ ...status().progress, meetings });
    expect(meetingSyncNotification(status({ importing: true, progress: progress(4) }), status({ lastSyncAt: 't2' }))).toMatchObject({
      title: 'Meeting import finished', severity: 'info', message: '4 meetings found · 3 attended.',
      target: { kind: 'view', view: 'planner', section: 'meetings' }, category: 'meetings',
    });
    expect(meetingSyncNotification(status({ running: true, progress: progress(1) }), status({ progress: progress(3) }))).toMatchObject({
      title: 'Meetings synced', severity: 'actionable', message: '3 meetings found · 3 attended (2 new).',
    });
    expect(meetingSyncNotification(status(), status({ lastError: 'Sign in again' }))).toMatchObject({
      kind: 'error', title: 'Meeting sync failed', message: 'Sign in again',
    });
  });

  it('stays quiet for first readings, disabled tracking, routine passes and repeated errors', () => {
    expect(meetingSyncNotification(null, status())).toBeNull();
    expect(meetingSyncNotification(status(), null)).toBeNull();
    expect(meetingSyncNotification(status({ running: true }), status({ enabled: false }))).toBeNull();
    expect(meetingSyncNotification(status({ running: true }), status({ available: false }))).toBeNull();
    expect(meetingSyncNotification(status({ lastError: 'x' }), status({ lastError: 'x' }))).toBeNull();
    expect(meetingSyncNotification(status(), status())).toBeNull();
    expect(meetingSyncNotification(status({ syncRequested: true }), status({ running: true }))).toBeNull();
    expect(meetingSyncNotification(status({ running: true, lastError: 'x' }), status({ lastError: 'x' }))).toBeNull();
    expect(meetingSyncNotification(status({ running: true }), status())).toBeNull();
  });
});

describe('connectionNotification', () => {
  it('reports losing and regaining the backend once per change', () => {
    expect(connectionNotification(null, 'backend-down')).toBeNull();
    expect(connectionNotification('online', 'online')).toBeNull();
    expect(connectionNotification('online', 'backend-down')).toMatchObject({ severity: 'actionable', title: 'Backend connection lost' });
    expect(connectionNotification('online', 'offline')).toMatchObject({ title: 'You are offline' });
    expect(connectionNotification('online', 'backend-unavailable')).toMatchObject({ severity: 'critical', message: expect.stringContaining('Restart') });
    expect(connectionNotification('backend-down', 'backend-unavailable')).toBeNull();
    expect(connectionNotification('offline', 'online')).toMatchObject({ kind: 'success', title: 'Connection restored', severity: 'info' });
  });
});

describe('updateNotification', () => {
  const state = (overrides: Partial<UpdateState>): UpdateState => ({ ...initialUpdateState(), ...overrides });

  it('reports ready, available and failed updates', () => {
    expect(updateNotification(state({ status: 'downloading' }), state({ status: 'downloaded', availableVersion: '2.0.0', canAutoInstall: true })))
      .toMatchObject({ title: 'Update 2.0.0 ready', message: 'Restart to install it.', target: { kind: 'view', view: 'settings', section: 'health' } });
    expect(updateNotification(state({ status: 'downloading' }), state({ status: 'downloaded' })))
      .toMatchObject({ title: 'Update ready', message: 'Open the release page to install it.' });
    expect(updateNotification(state({ status: 'checking' }), state({ status: 'available', availableVersion: '2.0.0' })))
      .toMatchObject({ severity: 'info', title: 'Update 2.0.0 available' });
    expect(updateNotification(state({ status: 'installing' }), state({ status: 'error', error: 'Disk full' })))
      .toMatchObject({ kind: 'error', title: 'Update failed', message: 'Disk full' });
    expect(updateNotification(state({ status: 'downloading' }), state({ status: 'error' }))).toMatchObject({ title: 'Update failed' });
  });

  it('ignores first readings, repeats and routine states', () => {
    expect(updateNotification(null, state({ status: 'downloaded' }))).toBeNull();
    expect(updateNotification(state({ status: 'downloaded' }), state({ status: 'downloaded' }))).toBeNull();
    expect(updateNotification(state({ status: 'idle' }), state({ status: 'available' }))).toBeNull();
    expect(updateNotification(state({ status: 'checking' }), state({ status: 'error' }))).toBeNull();
    expect(updateNotification(state({ status: 'idle' }), state({ status: 'checking' }))).toBeNull();
  });
});

describe('terminalInputNotification', () => {
  it('asks for attention and opens the console', () => {
    expect(terminalInputNotification('s1', 'Trust this folder?')).toMatchObject({
      attention: true, severity: 'actionable', message: 'Trust this folder?', target: { kind: 'session', sessionId: 's1' },
    });
    expect(terminalInputNotification('s1', '').message).toContain('Answer the question');
  });
});
