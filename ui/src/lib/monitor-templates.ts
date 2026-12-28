import type {
  AutomationMode,
  CreateAutomationInput,
} from './types.js';

/**
 * Starter templates for the "New monitor" dialog. Each template declares only
 * the fields it needs and builds a {@link CreateAutomationInput} the backend
 * validator (`automation-input.ts`) accepts. Pure so every branch is unit-tested.
 */

/** What a monitor does when its condition matches. */
export type MonitorActionKind = 'record' | 'report' | 'metasession' | 'command';

export interface MonitorField {
  key: string;
  label: string;
  placeholder?: string;
  hint?: string;
  optional?: boolean;
  multiline?: boolean;
  /** Returns an inline error for a non-empty value, or null when valid. */
  validate?: (value: string) => string | null;
}

export interface MonitorTemplate {
  id: string;
  title: string;
  description: string;
  fields: readonly MonitorField[];
  defaults: {
    name: string;
    mode: AutomationMode;
    intervalMs: number;
    action: MonitorActionKind;
    values?: Record<string, string>;
  };
  /** The check and condition for the given field values (already trimmed). */
  build: (
    values: Record<string, string>,
  ) => Pick<CreateAutomationInput, 'check' | 'condition'>;
  /** A default AI prompt for report/metasession actions. */
  actionPrompt: (values: Record<string, string>) => string;
}

export interface MonitorFormValues {
  name: string;
  mode: AutomationMode;
  intervalMs: number;
  action: MonitorActionKind;
  /** Prompt (report/metasession) or command (command action). */
  actionText: string;
  fields: Record<string, string>;
}

export const MONITOR_ACTIONS: readonly {
  kind: MonitorActionKind;
  label: string;
  description: string;
}[] = [
  {
    kind: 'record',
    label: 'Log the match (no AI)',
    description: 'Records the match and check output in Logs.',
  },
  {
    kind: 'report',
    label: 'Write an AI report',
    description: 'Runs your prompt on the active AI CLI and keeps the report on the run.',
  },
  {
    kind: 'metasession',
    label: 'Run an AI prompt',
    description: 'Runs a headless AI turn with your prompt.',
  },
  {
    kind: 'command',
    label: 'Run a command',
    description: 'Runs a shell command; its exit code and output are logged.',
  },
];

const GITHUB_REPO = /^[\w.-]+\/[\w.-]+$/;

function githubRepo(value: string): string | null {
  return GITHUB_REPO.test(value) ? null : 'Use the owner/repo form, e.g. octo/app.';
}

function httpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? null
      : 'Use an http:// or https:// URL.';
  } catch {
    return 'Enter a full URL, e.g. https://example.com/health.';
  }
}

function statusCode(value: string): string | null {
  return /^\d{1,3}$/.test(value) ? null : 'Enter a numeric status code, e.g. 503.';
}

function digits(value: string): string | null {
  return /^\d+$/.test(value) ? null : 'Enter the numeric pipeline id.';
}

function optional(values: Record<string, string>, key: string): string | undefined {
  return values[key] ? values[key] : undefined;
}

const REPO_FIELD: MonitorField = {
  key: 'repo',
  label: 'Repository',
  placeholder: 'owner/repo',
  validate: githubRepo,
};
const REF_FIELD: MonitorField = {
  key: 'ref',
  label: 'Branch',
  placeholder: 'main',
  optional: true,
  hint: 'Leave empty to watch runs on any branch.',
};
const WORKFLOW_FIELD: MonitorField = {
  key: 'pipeline',
  label: 'Workflow',
  placeholder: 'ci.yml',
  optional: true,
  hint: 'Workflow file or name; leave empty for any workflow.',
};
const COMMAND_FIELD: MonitorField = {
  key: 'command',
  label: 'Command',
  placeholder: 'npm test',
  multiline: true,
  hint: 'Runs in the system shell with your environment, so existing az/gh sign-ins apply.',
};
const CWD_FIELD: MonitorField = {
  key: 'cwd',
  label: 'Working directory',
  placeholder: 'C:\\src\\my-repo',
  optional: true,
};
const URL_FIELD: MonitorField = {
  key: 'url',
  label: 'URL',
  placeholder: 'https://example.com/health',
  validate: httpUrl,
};

function ciCheck(values: Record<string, string>) {
  return {
    type: 'ci-pipeline' as const,
    provider: 'github',
    repo: values.repo,
    ref: optional(values, 'ref'),
    pipeline: optional(values, 'pipeline'),
  };
}

function shellCheck(values: Record<string, string>) {
  return {
    type: 'shell' as const,
    command: values.command,
    cwd: optional(values, 'cwd'),
  };
}

function azureOrgUrl(org: string): string {
  return org.includes('://') ? org.replace(/\/+$/, '') : `https://dev.azure.com/${org}`;
}

export const MONITOR_TEMPLATES: readonly MonitorTemplate[] = [
  {
    id: 'github-run-finished',
    title: 'GitHub Actions run finishes',
    description: 'Fires when the latest workflow run completes, whatever its result.',
    fields: [REPO_FIELD, REF_FIELD, WORKFLOW_FIELD],
    defaults: { name: 'GitHub run finished', mode: 'short', intervalMs: 60_000, action: 'record' },
    build: (values) => ({
      check: ciCheck(values),
      condition: { type: 'status-equals', value: 'completed' },
    }),
    actionPrompt: (values) =>
      `Summarize the latest GitHub Actions run in ${values.repo}: its result, failing jobs and next steps.`,
  },
  {
    id: 'github-run-failed',
    title: 'GitHub Actions run fails',
    description: 'Fires on every workflow run that concludes with a failure.',
    fields: [REPO_FIELD, REF_FIELD, WORKFLOW_FIELD],
    defaults: { name: 'GitHub run failed', mode: 'long', intervalMs: 120_000, action: 'report' },
    build: (values) => ({
      check: ciCheck(values),
      condition: { type: 'conclusion-equals', value: 'failure' },
    }),
    actionPrompt: (values) =>
      `The latest GitHub Actions run in ${values.repo} failed. Use gh to find the failing jobs and summarize the likely cause and fix.`,
  },
  {
    id: 'azure-pipeline-succeeded',
    title: 'Azure pipeline succeeds',
    description: 'Fires when the latest run of an Azure DevOps pipeline succeeded (uses the az CLI).',
    fields: [
      { key: 'org', label: 'Organization', placeholder: 'contoso or https://dev.azure.com/contoso' },
      { key: 'project', label: 'Project', placeholder: 'MyProject' },
      { key: 'pipelineId', label: 'Pipeline id', placeholder: '42', validate: digits },
      { key: 'branch', label: 'Branch', placeholder: 'main', optional: true },
    ],
    defaults: { name: 'Azure pipeline succeeded', mode: 'short', intervalMs: 120_000, action: 'record' },
    build: (values) => {
      const branch = values.branch ? ` --branch ${values.branch}` : '';
      return {
        check: {
          type: 'shell',
          command:
            `az pipelines runs list --org ${azureOrgUrl(values.org)} --project "${values.project}"` +
            ` --pipeline-ids ${values.pipelineId}${branch} --top 1 --query "[0].result" -o tsv`,
        },
        condition: { type: 'text-contains', value: 'succeeded' },
      };
    },
    actionPrompt: (values) =>
      `Azure pipeline ${values.pipelineId} in ${values.project} succeeded. Summarize what the run delivered.`,
  },
  {
    id: 'command-succeeds',
    title: 'Command succeeds',
    description: 'Fires when a shell command exits with code 0.',
    fields: [COMMAND_FIELD, CWD_FIELD],
    defaults: { name: 'Command succeeded', mode: 'short', intervalMs: 60_000, action: 'record' },
    build: (values) => ({
      check: shellCheck(values),
      condition: { type: 'exit-code', equals: 0 },
    }),
    actionPrompt: (values) => `The command \`${values.command}\` now succeeds. Summarize what changed.`,
  },
  {
    id: 'command-output-contains',
    title: 'Command output contains text',
    description: 'Fires when a shell command prints a given piece of text.',
    fields: [
      COMMAND_FIELD,
      { key: 'text', label: 'Text to look for', placeholder: 'READY', hint: 'Case-sensitive match against stdout and stderr.' },
      CWD_FIELD,
    ],
    defaults: { name: 'Command output matched', mode: 'short', intervalMs: 60_000, action: 'record' },
    build: (values) => ({
      check: shellCheck(values),
      condition: { type: 'text-contains', value: values.text },
    }),
    actionPrompt: (values) =>
      `The output of \`${values.command}\` now contains "${values.text}". Explain what that means.`,
  },
  {
    id: 'http-healthy',
    title: 'HTTP endpoint healthy',
    description: 'Fires when a URL responds with HTTP 200.',
    fields: [URL_FIELD],
    defaults: { name: 'Endpoint healthy', mode: 'short', intervalMs: 60_000, action: 'record' },
    build: (values) => ({
      check: { type: 'http', url: values.url, method: 'GET' },
      condition: { type: 'status-equals', value: '200' },
    }),
    actionPrompt: (values) => `${values.url} is healthy again. Summarize for the team.`,
  },
  {
    id: 'http-down',
    title: 'HTTP endpoint down',
    description: 'Fires when a URL responds with a specific error status.',
    fields: [
      URL_FIELD,
      {
        key: 'status',
        label: 'Alert on status',
        placeholder: '503',
        hint: 'Use 0 to alert when the endpoint cannot be reached at all.',
        validate: statusCode,
      },
    ],
    defaults: {
      name: 'Endpoint down',
      mode: 'long',
      intervalMs: 60_000,
      action: 'record',
      values: { status: '503' },
    },
    build: (values) => ({
      check: { type: 'http', url: values.url, method: 'GET' },
      condition: { type: 'status-equals', value: values.status },
    }),
    actionPrompt: (values) =>
      `${values.url} returned HTTP ${values.status}. Suggest likely causes and first diagnostic steps.`,
  },
  {
    id: 'ai-question',
    title: 'AI yes/no question',
    description: 'Asks the AI a yes/no question each interval and fires on “yes”.',
    fields: [
      {
        key: 'question',
        label: 'Question',
        placeholder: 'Has the release branch been cut in this repository?',
        multiline: true,
      },
      CWD_FIELD,
    ],
    defaults: { name: 'AI question', mode: 'short', intervalMs: 600_000, action: 'record' },
    build: (values) => ({
      check: { type: 'ai', prompt: values.question, cwd: optional(values, 'cwd') },
      condition: { type: 'ai-verdict' },
    }),
    actionPrompt: (values) => `The answer to "${values.question}" is now yes. Explain the evidence.`,
  },
  {
    id: 'scheduled-command',
    title: 'Scheduled command',
    description: 'Runs a command every interval and keeps its output in Logs.',
    fields: [COMMAND_FIELD, CWD_FIELD],
    defaults: { name: 'Scheduled command', mode: 'long', intervalMs: 900_000, action: 'record' },
    build: (values) => ({
      check: shellCheck(values),
      condition: { type: 'always' },
    }),
    actionPrompt: (values) => `Summarize the output of \`${values.command}\`.`,
  },
  {
    id: 'scheduled-report',
    title: 'Scheduled AI report',
    description: 'Generates an AI report on a schedule.',
    fields: [CWD_FIELD],
    defaults: { name: 'Scheduled report', mode: 'long', intervalMs: 3_600_000, action: 'report' },
    build: () => ({
      check: { type: 'shell', command: 'echo Scheduled report' },
      condition: { type: 'always' },
    }),
    actionPrompt: () => 'Summarize recent changes in this repository and flag anything that needs attention.',
  },
];

/** Initial form values for a template. */
export function initialMonitorForm(template: MonitorTemplate): MonitorFormValues {
  const fields: Record<string, string> = {};
  for (const field of template.fields) {
    fields[field.key] = template.defaults.values?.[field.key] ?? '';
  }
  return {
    name: template.defaults.name,
    mode: template.defaults.mode,
    intervalMs: template.defaults.intervalMs,
    action: template.defaults.action,
    actionText: actionTextDefault(template, template.defaults.action, fields),
    fields,
  };
}

/** The default prompt/command shown when the action kind changes. */
export function actionTextDefault(
  template: MonitorTemplate,
  action: MonitorActionKind,
  fields: Record<string, string>,
): string {
  if (action === 'report' || action === 'metasession') {
    return template.actionPrompt(trimmed(fields));
  }
  return '';
}

function trimmed(fields: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    result[key] = value.trim();
  }
  return result;
}

/** Inline validation errors keyed by field key (`name`, `actionText`, or a template field). */
export function validateMonitorForm(
  template: MonitorTemplate,
  form: MonitorFormValues,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!form.name.trim()) {
    errors.name = 'Give the monitor a name.';
  }
  for (const field of template.fields) {
    const value = (form.fields[field.key] ?? '').trim();
    if (!value) {
      if (!field.optional) {
        errors[field.key] = `${field.label} is required.`;
      }
      continue;
    }
    const error = field.validate?.(value) ?? null;
    if (error) {
      errors[field.key] = error;
    }
  }
  if (form.action !== 'record' && !form.actionText.trim()) {
    errors.actionText =
      form.action === 'command' ? 'Enter the command to run.' : 'Enter the prompt to run.';
  }
  return errors;
}

/** A shell-safe echo so a "log the match" action needs no AI and runs in any shell. */
function recordCommand(name: string): string {
  const safe = name.replace(/[^\w .-]/g, '').trim() || 'Monitor';
  return `echo ${safe}: condition met`;
}

/** Builds the create request for a validated form. */
export function buildMonitorInput(
  template: MonitorTemplate,
  form: MonitorFormValues,
): CreateAutomationInput {
  const values = trimmed(form.fields);
  const name = form.name.trim();
  const cwd = optional(values, 'cwd');
  const text = form.actionText.trim();
  const action: CreateAutomationInput['action'] =
    form.action === 'record'
      ? { type: 'command', command: recordCommand(name) }
      : form.action === 'command'
        ? { type: 'command', command: text, cwd }
        : { type: form.action, prompt: text, cwd };
  return {
    name,
    mode: form.mode,
    intervalMs: form.intervalMs,
    ...template.build(values),
    action,
  };
}
