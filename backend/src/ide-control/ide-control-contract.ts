/** One parameter of an IDE capability, described so tools and the UI can render/validate it. */
export interface IdeCapabilityParam {
  type: 'string' | 'number' | 'boolean';
  description: string;
  required?: boolean;
  enum?: readonly string[];
}

/**
 * A feature the console may drive. Each is a named hook with its own on/off
 * switch; the IDE window that receives the command performs it.
 */
export interface IdeCapabilityDefinition {
  id: string;
  title: string;
  description: string;
  category: 'navigation' | 'files' | 'sessions' | 'reviews' | 'planner' | 'appearance' | 'metasessions' | 'context';
  params: Readonly<Record<string, IdeCapabilityParam>>;
  /** Answered by the backend itself instead of an IDE window. */
  backend?: boolean;
}

export interface IdeCapability extends IdeCapabilityDefinition {
  enabled: boolean;
  requiresApproval: boolean;
}

export interface IdeCapabilityList {
  enabled: boolean;
  capabilities: IdeCapability[];
}

/** Which CLI session a command came from, when known. */
export interface IdeCommandOrigin {
  sessionId?: string | null;
  featureId?: string | null;
}

export interface IdeCommandRequest {
  command: string;
  args?: Record<string, unknown>;
  origin?: IdeCommandOrigin;
}

/** Published to IDE windows over the event stream. */
export interface IdeCommandEvent {
  id: string;
  command: string;
  title: string;
  args: Record<string, unknown>;
  origin: IdeCommandOrigin;
  requiresApproval: boolean;
  createdAt: string;
}

export type IdeCommandStatus = 'done' | 'declined' | 'failed' | 'unavailable' | 'disabled';

export interface IdeCommandOutcome {
  status: IdeCommandStatus;
  message: string;
  data?: unknown;
}

/** What a console session can learn about where it runs. */
export interface IdeSessionContext {
  sessionId: string;
  label: string | null;
  status: string | null;
  cwd: string | null;
  feature: { id: string; name: string; branch: string | null; pullRequestUrl: string | null } | null;
  files: string[];
}

export type IdeControlEventMap = {
  'ide.command': IdeCommandEvent;
};
