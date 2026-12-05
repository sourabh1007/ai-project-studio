import type { Session } from './types.js';

export type IdeSessionView = 'changes' | 'preview' | 'change-graph' | 'code-graph';


/** Remembers which non-PR consoles asked for a Code graph, newest last and bounded. */
export function withCodeGraphSession(sessions: readonly string[], sessionId: string, limit = 50): string[] {
  return [...sessions.filter((id) => id !== sessionId), sessionId].slice(-limit);
}

export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Window event carrying an `ide.command` from the server stream to the command host. */
export const IDE_COMMAND_EVENT = 'cw:ide-command';

export interface IdeCommandOrigin {
  sessionId: string | null;
  featureId: string | null;
}

/** A console request for the IDE to do something (see backend ide-control). */
export interface IdeCommand {
  id: string;
  command: string;
  title: string;
  args: Record<string, unknown>;
  origin: IdeCommandOrigin;
  requiresApproval: boolean;
  createdAt: string;
}

export type IdeCommandOutcomeStatus = 'done' | 'declined' | 'failed';

export interface IdeCommandOutcome {
  status: IdeCommandOutcomeStatus;
  message: string;
  data?: unknown;
}

export interface IdeCapabilityParam {
  type: 'string' | 'number' | 'boolean';
  description: string;
  required?: boolean;
  enum?: string[];
}

export interface IdeCapability {
  id: string;
  title: string;
  description: string;
  category: string;
  params: Record<string, IdeCapabilityParam>;
  backend?: boolean;
  enabled: boolean;
  requiresApproval: boolean;
}

export interface IdeCapabilityList {
  enabled: boolean;
  capabilities: IdeCapability[];
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Validates an `ide.command` stream payload; null when it is not one. */
export function parseIdeCommand(raw: string): IdeCommand | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const id = text(record.id);
  const command = text(record.command);
  if (!id || !command) return null;
  const args = typeof record.args === 'object' && record.args !== null && !Array.isArray(record.args)
    ? record.args as Record<string, unknown> : {};
  const origin = typeof record.origin === 'object' && record.origin !== null ? record.origin as Record<string, unknown> : {};
  return {
    id,
    command,
    title: text(record.title) ?? command,
    args,
    origin: { sessionId: text(origin.sessionId), featureId: text(origin.featureId) },
    requiresApproval: record.requiresApproval === true,
    createdAt: text(record.createdAt) ?? '',
  };
}

/** Plain-language one-liner of what a command will do, for the approval prompt. */
export function describeIdeCommand(command: IdeCommand): string {
  const details = Object.entries(command.args)
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ');
  return details ? `${command.title} (${details})` : command.title;
}

/** Arguments are validated by the server; these read them with the right type. */
export function argText(command: IdeCommand, name: string): string | undefined {
  const value = command.args[name];
  return typeof value === 'string' ? value : undefined;
}

export function argFlag(command: IdeCommand, name: string): boolean | undefined {
  const value = command.args[name];
  return typeof value === 'boolean' ? value : undefined;
}

export function argNumber(command: IdeCommand, name: string): number | undefined {
  const value = command.args[name];
  return typeof value === 'number' ? value : undefined;
}

/** Work the command host hands to the workspace, which owns its tabs. */
export type WorkspaceAction =
  | { type: 'open-file'; session: Session; path: string; mode?: 'preview' | 'source'; popOut?: boolean }
  | { type: 'open-session-view'; session: Session; view: IdeSessionView; path?: string | null };

const workspaceQueue: WorkspaceAction[] = [];
const workspaceListeners = new Set<() => void>();

/** Queues an action; it survives until the workspace is mounted to take it. */
export function queueWorkspaceAction(action: WorkspaceAction): void {
  workspaceQueue.push(action);
  for (const listener of workspaceListeners) listener();
}

export function takeWorkspaceActions(): WorkspaceAction[] {
  return workspaceQueue.splice(0);
}

export function subscribeWorkspaceActions(listener: () => void): () => void {
  workspaceListeners.add(listener);
  return () => { workspaceListeners.delete(listener); };
}

/** What the IDE is showing, kept current by the app and the workspace for `describe_screen`. */
export interface IdeScreen {
  view: string | null;
  activeTab: string | null;
  splitTab: string | null;
  tabs: { id: string; kind: string; label: string }[];
}

let screen: IdeScreen = { view: null, activeTab: null, splitTab: null, tabs: [] };

export function publishScreen(patch: Partial<IdeScreen>): void {
  screen = { ...screen, ...patch };
}

export function readScreen(): IdeScreen {
  return screen;
}

/** Only web links leave the IDE; anything else is refused. */
export function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export const METASESSION_POOL_LIMIT = 32;

/** A whole number of warm metasessions within what the pool allows, or null. */
export function poolSize(value: number | undefined): number | null {
  if (value === undefined || !Number.isInteger(value) || value < 0 || value > METASESSION_POOL_LIMIT) return null;
  return value;
}

/** A remembered answer to a CLI startup question (see backend terminal/startup-answers). */
export interface StartupAnswer {
  id: string;
  label: string;
  pattern: string;
  keys: string;
  enabled: boolean;
}

/** A pattern the backend will accept, or the reason it will not. */
export function patternProblem(pattern: string): string | null {
  if (!pattern.trim()) return 'Enter the text to look for.';
  try {
    new RegExp(pattern);
    return null;
  } catch {
    return 'This is not a valid pattern.';
  }
}

/** A fresh, unique id for a new answer. */
export function newStartupAnswerId(answers: readonly StartupAnswer[]): string {
  let index = answers.length + 1;
  while (answers.some((answer) => answer.id === `custom-${index}`)) index += 1;
  return `custom-${index}`;
}