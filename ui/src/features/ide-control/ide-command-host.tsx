import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api-context.js';
import { CheckIcon, CloseIcon, InfoIcon, WarningIcon } from '../../components/icons.js';
import { desktopBridge } from '../../lib/desktop-bridge.js';
import {
  IDE_COMMAND_EVENT,
  argFlag,
  argNumber,
  argText,
  describeIdeCommand,
  isWebUrl,
  poolSize,
  queueWorkspaceAction,
  readScreen,
  type IdeCommand,
  type IdeCommandOutcome,
  type IdeSessionView,
} from '../../lib/ide-commands.js';
import type { ThemeMode } from '../../lib/theme.js';
import type { WorkspaceLaunchIntent } from '../../lib/planner-launch.js';
import { reviewBoardRunStore } from '../review-board-page/review-board-run-store.js';
import './ide-command-host.css';

type IdeView = 'workspace' | 'planner' | 'skills' | 'mcp' | 'automations' | 'usage' | 'agents' | 'settings';

/** What the app lets the console change; each capability maps onto one of these. */
export interface IdeCommandHostControls {
  setView: (view: IdeView) => void;
  setSidebarOpen: (open: boolean | ((current: boolean) => boolean)) => void;
  setTheme: (mode: ThemeMode) => void;
  launchInWorkspace: (intent: WorkspaceLaunchIntent) => void;
}

interface Notice {
  id: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

const NOTICE_MS = 8_000;
const SEEN_LIMIT = 200;
const LEVELS = new Set(['info', 'success', 'warning', 'error']);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Carries out what console sessions ask the IDE to do. Commands arrive over the
 * event stream; each is acknowledged at once, waits for the user's click when
 * its capability requires approval, runs, and reports the outcome back so the
 * console learns what happened.
 */
export function IdeCommandHost({ controls }: { controls: IdeCommandHostControls }) {
  const api = useApi();
  const [approvals, setApprovals] = useState<IdeCommand[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const seen = useRef(new Set<string>());
  const controlsRef = useRef(controls);
  controlsRef.current = controls;

  const notify = (level: Notice['level'], message: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    setNotices((prev) => [...prev.slice(-3), { id, level, message }]);
    setTimeout(() => setNotices((prev) => prev.filter((notice) => notice.id !== id)), NOTICE_MS);
  };
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const sessionFor = async (command: IdeCommand) => {
    if (!command.origin.sessionId) throw new Error('This command needs to come from a console session.');
    return api.getSession(command.origin.sessionId);
  };

  async function execute(command: IdeCommand): Promise<IdeCommandOutcome> {
    const controls = controlsRef.current;
    switch (command.command) {
      case 'describe_screen':
        return { status: 'done', message: 'Current IDE screen.', data: readScreen() };
      case 'navigate': {
        const view = argText(command, 'view') as IdeView;
        controls.setView(view);
        if (view === 'workspace') controls.setSidebarOpen(true);
        return { status: 'done', message: `Showing ${view}.` };
      }
      case 'toggle_sidebar': {
        const open = argFlag(command, 'open');
        controls.setSidebarOpen(open ?? ((current) => !current));
        return { status: 'done', message: open === undefined ? 'Toggled the sidebar.' : open ? 'Sidebar shown.' : 'Sidebar hidden.' };
      }
      case 'open_settings':
        controls.setView('settings');
        return { status: 'done', message: 'Settings opened.' };
      case 'set_theme': {
        const mode = argText(command, 'mode') as ThemeMode;
        controls.setTheme(mode);
        return { status: 'done', message: `Theme set to ${mode}.` };
      }
      case 'open_url': {
        const url = argText(command, 'url') ?? '';
        if (!isWebUrl(url)) return { status: 'failed', message: 'Only http and https links can be opened.' };
        const bridge = desktopBridge();
        if (bridge?.openExternal) bridge.openExternal(url);
        else window.open(url, '_blank', 'noopener,noreferrer');
        return { status: 'done', message: `Opened ${url} in the browser.` };
      }
      case 'open_file': {
        const session = await sessionFor(command);
        // Reading first validates the path and resolves it to the file's absolute location.
        const content = await api.getSessionFileContent(session.id, argText(command, 'path') ?? '');
        controls.setView('workspace');
        queueWorkspaceAction({ type: 'open-file', session, path: content.path,
          mode: argText(command, 'mode') as 'preview' | 'source' | undefined, popOut: argFlag(command, 'popOut') });
        return { status: 'done', message: content.exists
          ? `Opened ${content.path}${argFlag(command, 'popOut') ? ' in its own window' : ' beside the console'}; it refreshes as the file changes.`
          : `Opened ${content.path}; it does not exist yet and will appear as soon as it is written.` };
      }
      case 'reveal_file': {
        const reveal = desktopBridge()?.revealFile;
        if (!reveal) return { status: 'failed', message: 'Showing files in the file manager needs the desktop app.' };
        const path = command.origin.sessionId
          ? (await api.getSessionFileContent(command.origin.sessionId, argText(command, 'path') ?? '')).path
          : argText(command, 'path') ?? '';
        desktopBridge()?.revealFile?.(path);
        return { status: 'done', message: `Showed ${path} in the file manager.` };
      }
      case 'open_session_changes': {
        const session = await sessionFor(command);
        const view = (argText(command, 'view') ?? 'changes') as IdeSessionView;
        controls.setView('workspace');
        queueWorkspaceAction({ type: 'open-session-view', session, view });
        return { status: 'done', message: `Opened the ${view} view of this session.` };
      }
      case 'notify': {
        const level = argText(command, 'level');
        notifyRef.current(level && LEVELS.has(level) ? level as Notice['level'] : 'info', argText(command, 'message') ?? '');
        return { status: 'done', message: 'Notification shown.' };
      }
      case 'start_review': {
        const featureId = argText(command, 'featureId') ?? command.origin.featureId
          ?? (command.origin.sessionId ? (await api.getSession(command.origin.sessionId)).featureId : null);
        if (!featureId) return { status: 'failed', message: 'Say which feature to review (featureId).' };
        const feature = await api.getFeature(featureId);
        reviewBoardRunStore.enqueueBulk([feature.id], api, { retry: true });
        controls.launchInWorkspace({ kind: 'review-board', feature });
        return { status: 'done', message: `Started a review of ${feature.name}; follow it on its Review Board.` };
      }
      case 'create_planner_task': {
        const description = argText(command, 'description');
        const task = await api.createPlannerTask({ title: argText(command, 'title') ?? '', ...(description ? { notes: description } : {}) });
        return { status: 'done', message: `Added "${task.title}" to the Task Tracker.`, data: { id: task.id } };
      }
      case 'set_metasession_pool_size': {
        const size = poolSize(argNumber(command, 'size'));
        if (size === null) return { status: 'failed', message: 'The pool size must be a whole number from 0 to 32.' };
        await api.resizeMetaPool(size);
        return { status: 'done', message: `Keeping ${size} warm metasessions ready.` };
      }
      default:
        return { status: 'failed', message: `This IDE window does not know "${command.command}". Update the app and retry.` };
    }
  }

  const executeRef = useRef(execute);
  executeRef.current = execute;

  const finish = (command: IdeCommand, outcome: Promise<IdeCommandOutcome>) => {
    void outcome
      .catch((error: unknown): IdeCommandOutcome => ({ status: 'failed', message: messageOf(error) }))
      .then((result) => api.completeIdeCommand(command.id, result))
      .catch(() => undefined);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    const onCommand = (event: Event) => {
      const command = (event as CustomEvent<IdeCommand>).detail;
      // Every stream subscriber in this window forwards the same event; run it once.
      if (seen.current.has(command.id)) return;
      seen.current.add(command.id);
      if (seen.current.size > SEEN_LIMIT) seen.current.delete(seen.current.values().next().value as string);
      void api.acknowledgeIdeCommand(command.id).catch(() => undefined);
      if (command.requiresApproval) {
        setApprovals((prev) => [...prev, command]);
        return;
      }
      finishRef.current(command, executeRef.current(command));
    };
    window.addEventListener(IDE_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(IDE_COMMAND_EVENT, onCommand);
  }, [api]);

  const decide = (command: IdeCommand, allow: boolean) => {
    setApprovals((prev) => prev.filter((item) => item.id !== command.id));
    finish(command, allow ? execute(command) : Promise.resolve({ status: 'declined', message: 'The user declined this in the IDE.' }));
  };

  if (approvals.length === 0 && notices.length === 0) return null;
  return (
    <div className="ide-command-stack" aria-live="polite">
      {approvals.map((command) => (
        <div key={command.id} className="ide-command-card is-approval" role="alertdialog" aria-label="Console request">
          <div className="ide-command-card-head"><WarningIcon size={14} /> A console wants to</div>
          <p className="ide-command-card-body">{describeIdeCommand(command)}</p>
          <div className="ide-command-card-actions">
            <button type="button" className="ghost-button" onClick={() => decide(command, false)}><CloseIcon size={13} /> Decline</button>
            <button type="button" className="primary-button" onClick={() => decide(command, true)}><CheckIcon size={13} /> Allow</button>
          </div>
        </div>
      ))}
      {notices.map((notice) => (
        <div key={notice.id} className={`ide-command-card is-${notice.level}`} role="status">
          <InfoIcon size={14} />
          <span className="ide-command-card-body">{notice.message}</span>
          <button type="button" className="ide-command-dismiss" aria-label="Dismiss"
            onClick={() => setNotices((prev) => prev.filter((item) => item.id !== notice.id))}><CloseIcon size={12} /></button>
        </div>
      ))}
    </div>
  );
}
