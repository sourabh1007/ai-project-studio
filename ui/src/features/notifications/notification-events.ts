/**
 * Pure mappings from real app state transitions to notifications. Each returns
 * the `notify()` input for a transition worth telling the user about, or null
 * — steady states, first readings and routine polling never notify.
 */

import type { ConnectionState } from '../../lib/connection-status.js';
import type { ToastInput } from '../../lib/toasts.js';
import type { BugBashRun, MeetingsStatus, NewTaskRun } from '../../lib/types.js';
import type { UpdateState } from '../../lib/update-state.js';
import type { ReviewBoardRunState } from '../review-board-page/review-board-run-store.js';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** A Review Board pass ended: finished (maybe with perspective errors) or failed. */
export function reviewSettledNotification(featureId: string, state: ReviewBoardRunState): ToastInput | null {
  const pull = state.board?.pull;
  const source = pull ? `Review Board · PR #${pull.number}` : 'Review Board';
  const target = { kind: 'agent' as const, featureId, agentId: 'review-board' };
  const failure = state.prep.error ?? state.loadError;
  if (failure) {
    return {
      kind: 'error', category: 'ai', severity: 'actionable', key: 'review-board:failed', source, target, actionLabel: 'Open review',
      title: pull ? `Review failed · PR #${pull.number}` : 'Review failed', message: failure,
      groupTitle: (count) => `${count} reviews failed`,
    };
  }
  const progress = Object.values(state.progress);
  if (!state.board || progress.length === 0 || progress.some((entry) => entry.status === 'pending' || entry.status === 'analyzing')) {
    return null;
  }
  const errors = progress.filter((entry) => entry.status === 'error').length;
  const { blocking, warnings } = state.board.summary;
  const findings = `${plural(blocking, 'blocking finding')}, ${plural(warnings, 'warning')}`;
  return {
    kind: errors ? 'warning' : 'success', category: 'ai', severity: 'actionable', key: 'review-board:finished',
    source, target, actionLabel: 'Open review',
    title: pull ? `Review finished · PR #${pull.number}` : 'Review finished',
    message: [pull?.title, errors ? `${findings}; ${plural(errors, 'perspective')} could not be analysed.` : `${findings}.`]
      .filter(Boolean).join(' — '),
    groupTitle: (count) => `${count} reviews finished`,
  };
}

type AgentRun = Pick<NewTaskRun, 'id' | 'status' | 'error'> & Partial<Pick<NewTaskRun, 'prNumber' | 'title'>>;

/** A New Task run reached a plan, an opened PR, or failed while working. */
export function newTaskNotification(featureId: string, attachmentId: string, featureName: string,
  previous: AgentRun | null, next: AgentRun | null): ToastInput | null {
  if (!previous || !next || previous.id !== next.id || previous.status === next.status) return null;
  const target = { kind: 'agent' as const, featureId, agentId: 'new-task', attachmentId };
  const base = { category: 'ai' as const, severity: 'actionable' as const, source: `New Task · ${featureName}`, target, actionLabel: 'Open task' };
  const name = next.title ?? featureName;
  if (previous.status === 'planning' && next.status === 'planned') {
    return { ...base, kind: 'success', key: `new-task:planned:${attachmentId}`, title: 'Plan ready for review', message: name };
  }
  if (previous.status === 'implementing' && next.status === 'pr-created') {
    return { ...base, kind: 'success', key: `new-task:pr:${attachmentId}`, title: 'Implementation finished',
      message: next.prNumber ? `${name} — pull request #${next.prNumber} opened.` : name };
  }
  if ((previous.status === 'planning' || previous.status === 'implementing') && next.status === 'failed') {
    return { ...base, kind: 'error', key: `new-task:failed:${attachmentId}`,
      title: previous.status === 'planning' ? 'Planning failed' : 'Implementation failed', message: next.error ?? name };
  }
  return null;
}

type BugBashLike = Pick<BugBashRun, 'id' | 'status' | 'error'> & { scenarios?: Pick<BugBashRun['scenarios'][number], 'status'>[] };

/** A Bug Bash run produced its report, its scenarios, or failed while working. */
export function bugBashNotification(featureId: string, attachmentId: string, featureName: string,
  previous: BugBashLike | null, next: BugBashLike | null): ToastInput | null {
  if (!previous || !next || previous.id !== next.id || previous.status === next.status) return null;
  const target = { kind: 'agent' as const, featureId, agentId: 'bug-bash', attachmentId };
  const base = { category: 'ai' as const, severity: 'actionable' as const, source: `Bug Bash · ${featureName}`, target, actionLabel: 'Open bug bash' };
  if (previous.status === 'running' && next.status === 'reported') {
    const scenarios = next.scenarios ?? [];
    const failed = scenarios.filter((scenario) => scenario.status === 'fail').length;
    const blocked = scenarios.filter((scenario) => scenario.status === 'blocked').length;
    return { ...base, kind: failed ? 'warning' : 'success', key: `bug-bash:reported:${attachmentId}`, title: 'Bug bash finished',
      message: `${plural(scenarios.length, 'scenario')}: ${failed} failed, ${blocked} blocked.` };
  }
  if (previous.status === 'generating' && next.status === 'generated') {
    return { ...base, kind: 'info', severity: 'info', key: `bug-bash:generated:${attachmentId}`, title: 'Bug bash scenarios ready',
      message: featureName };
  }
  if ((previous.status === 'generating' || previous.status === 'running') && next.status === 'failed') {
    return { ...base, kind: 'error', key: `bug-bash:failed:${attachmentId}`, title: 'Bug bash failed', message: next.error ?? featureName };
  }
  return null;
}

const meetingsBusy = (status: MeetingsStatus) => status.running || status.importing || status.syncRequested;

/** A meeting sync pass finished an import / found new meetings, or started failing. */
export function meetingSyncNotification(previous: MeetingsStatus | null, next: MeetingsStatus | null): ToastInput | null {
  if (!previous || !next || !next.enabled || !next.available) return null;
  const target = { kind: 'view' as const, view: 'planner' as const, section: 'meetings' };
  const base = { category: 'meetings' as const, source: 'Task Tracker · Meetings', target, actionLabel: 'Open meetings' };
  if (next.lastError && next.lastError !== previous.lastError) {
    return { ...base, kind: 'error', severity: 'actionable', key: 'meetings:failed', title: 'Meeting sync failed', message: next.lastError };
  }
  if (!meetingsBusy(previous) || meetingsBusy(next) || next.lastError) return null;
  const found = next.progress.meetings - previous.progress.meetings;
  if (found <= 0 && !previous.importing) return null;
  return { ...base, kind: 'success', severity: found > 0 ? 'actionable' : 'info', key: 'meetings:synced',
    title: previous.importing ? 'Meeting import finished' : 'Meetings synced',
    message: `${plural(next.progress.meetings, 'meeting')} found · ${next.progress.attended} attended${found > 0 ? ` (${found} new)` : ''}.` };
}

/** The backend connection was lost or came back. */
export function connectionNotification(previous: ConnectionState | null, next: ConnectionState): ToastInput | null {
  if (previous === null || previous === next) return null;
  if (next === 'online') {
    return { kind: 'success', category: 'system', severity: 'info', key: 'connection:recovered', title: 'Connection restored',
      message: 'The app is talking to its backend again.', source: 'Connection' };
  }
  if (previous !== 'online') return null;
  const offline = next === 'offline';
  return {
    kind: 'error', category: 'system', severity: next === 'backend-unavailable' ? 'critical' : 'actionable', key: 'connection:lost',
    title: offline ? 'You are offline' : 'Backend connection lost',
    message: offline ? 'Live updates pause until the network returns.'
      : next === 'backend-unavailable' ? 'The backend stopped and could not restart. Restart the app.' : 'Retrying automatically.',
    source: 'Connection',
  };
}

/** An app update became available after a check, finished downloading, or failed. */
export function updateNotification(previous: UpdateState | null, next: UpdateState): ToastInput | null {
  if (!previous || previous.status === next.status) return null;
  const target = { kind: 'view' as const, view: 'settings' as const, section: 'health' };
  const version = next.availableVersion ? ` ${next.availableVersion}` : '';
  const base = { category: 'updates' as const, source: 'Software update', target, actionLabel: 'View update' };
  if (next.status === 'downloaded') {
    return { ...base, kind: 'success', severity: 'actionable', key: 'update:ready', title: `Update${version} ready`,
      message: next.canAutoInstall ? 'Restart to install it.' : 'Open the release page to install it.' };
  }
  if (next.status === 'available' && previous.status === 'checking') {
    return { ...base, kind: 'info', severity: 'info', key: 'update:available', title: `Update${version} available`,
      message: 'Download it from the banner or Settings.' };
  }
  if (next.status === 'error' && (previous.status === 'downloading' || previous.status === 'installing')) {
    return { ...base, kind: 'error', severity: 'actionable', key: 'update:failed', title: 'Update failed', message: next.error };
  }
  return null;
}

/** A console stopped to ask the user a CLI setup question. */
export function terminalInputNotification(sessionId: string, detail: string): ToastInput {
  return {
    kind: 'warning', category: 'ai', severity: 'actionable', attention: true, key: `terminal:input:${sessionId}`,
    title: 'A console needs your input', message: detail || 'Answer the question in the terminal to continue.',
    source: 'Console', target: { kind: 'session', sessionId }, actionLabel: 'Open console',
  };
}
