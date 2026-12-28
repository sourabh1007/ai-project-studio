import { describe, expect, it } from 'vitest';
import {
  MONITOR_ACTIONS,
  MONITOR_TEMPLATES,
  actionTextDefault,
  buildMonitorInput,
  initialMonitorForm,
  validateMonitorForm,
  type MonitorFormValues,
  type MonitorTemplate,
} from './monitor-templates.js';
import { intervalOptions } from './automation-view.js';

function template(id: string): MonitorTemplate {
  return MONITOR_TEMPLATES.find((entry) => entry.id === id)!;
}

function form(id: string, fields: Record<string, string>, overrides: Partial<MonitorFormValues> = {}): MonitorFormValues {
  const base = initialMonitorForm(template(id));
  return { ...base, fields: { ...base.fields, ...fields }, ...overrides };
}

describe('monitor templates', () => {
  it('offers at least eight uniquely identified templates with preset intervals', () => {
    expect(MONITOR_TEMPLATES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(MONITOR_TEMPLATES.map((entry) => entry.id)).size).toBe(MONITOR_TEMPLATES.length);
    const presets = intervalOptions.map((option) => option.ms);
    for (const entry of MONITOR_TEMPLATES) {
      expect(presets).toContain(entry.defaults.intervalMs);
      expect(entry.title).not.toBe('');
      expect(entry.description).not.toBe('');
    }
    expect(MONITOR_ACTIONS.map((action) => action.kind)).toEqual(['record', 'report', 'metasession', 'command']);
  });

  it('seeds form values from template defaults', () => {
    expect(initialMonitorForm(template('http-down'))).toEqual({
      name: 'Endpoint down', mode: 'long', intervalMs: 60_000, action: 'record', actionText: '',
      fields: { url: '', status: '503' },
    });
    const report = initialMonitorForm(template('scheduled-report'));
    expect(report.action).toBe('report');
    expect(report.actionText).toMatch(/Summarize recent changes/);
  });

  it('defaults action text per action kind', () => {
    const entry = template('github-run-failed');
    expect(actionTextDefault(entry, 'report', { repo: ' o/r ' })).toContain('in o/r failed');
    expect(actionTextDefault(entry, 'metasession', { repo: 'o/r' })).toContain('o/r');
    expect(actionTextDefault(entry, 'command', { repo: 'o/r' })).toBe('');
    expect(actionTextDefault(entry, 'record', { repo: 'o/r' })).toBe('');
  });

  it.each([
    ['github-run-finished', { repo: 'o/r', ref: 'main', pipeline: '' },
      { type: 'ci-pipeline', provider: 'github', repo: 'o/r', ref: 'main', pipeline: undefined },
      { type: 'status-equals', value: 'completed' }],
    ['github-run-failed', { repo: 'o/r', ref: '', pipeline: 'ci.yml' },
      { type: 'ci-pipeline', provider: 'github', repo: 'o/r', ref: undefined, pipeline: 'ci.yml' },
      { type: 'conclusion-equals', value: 'failure' }],
    ['azure-pipeline-succeeded', { org: 'contoso', project: 'Proj', pipelineId: '42', branch: '' },
      { type: 'shell', command: 'az pipelines runs list --org https://dev.azure.com/contoso --project "Proj" --pipeline-ids 42 --top 1 --query "[0].result" -o tsv' },
      { type: 'text-contains', value: 'succeeded' }],
    ['azure-pipeline-succeeded', { org: 'https://dev.azure.com/contoso/', project: 'Proj', pipelineId: '42', branch: 'main' },
      { type: 'shell', command: 'az pipelines runs list --org https://dev.azure.com/contoso --project "Proj" --pipeline-ids 42 --branch main --top 1 --query "[0].result" -o tsv' },
      { type: 'text-contains', value: 'succeeded' }],
    ['command-succeeds', { command: 'npm test', cwd: 'C:\\src' },
      { type: 'shell', command: 'npm test', cwd: 'C:\\src' }, { type: 'exit-code', equals: 0 }],
    ['command-output-contains', { command: 'type log.txt', text: 'READY', cwd: '' },
      { type: 'shell', command: 'type log.txt', cwd: undefined }, { type: 'text-contains', value: 'READY' }],
    ['http-healthy', { url: 'https://x.test/health' },
      { type: 'http', url: 'https://x.test/health', method: 'GET' }, { type: 'status-equals', value: '200' }],
    ['http-down', { url: 'http://x.test', status: '0' },
      { type: 'http', url: 'http://x.test', method: 'GET' }, { type: 'status-equals', value: '0' }],
    ['ai-question', { question: 'Is it done?', cwd: '' },
      { type: 'ai', prompt: 'Is it done?', cwd: undefined }, { type: 'ai-verdict' }],
    ['scheduled-command', { command: 'git status', cwd: '' },
      { type: 'shell', command: 'git status', cwd: undefined }, { type: 'always' }],
    ['scheduled-report', { cwd: '' },
      { type: 'shell', command: 'echo Scheduled report' }, { type: 'always' }],
  ])('builds a valid create request for %s', (id, fields, check, condition) => {
    const entry = template(id);
    const values = form(id, fields);
    expect(validateMonitorForm(entry, values)).toEqual({});
    const input = buildMonitorInput(entry, values);
    expect(input.check).toEqual(check);
    expect(input.condition).toEqual(condition);
    expect(input.name).toBe(entry.defaults.name);
    expect(input.mode).toBe(entry.defaults.mode);
    expect(input.intervalMs).toBe(entry.defaults.intervalMs);
    expect(entry.actionPrompt(values.fields)).not.toBe('');
  });

  it('maps every action kind onto a backend action', () => {
    const entry = template('command-succeeds');
    const base = { command: 'npm test', cwd: 'C:\\src' };
    expect(buildMonitorInput(entry, form('command-succeeds', base, { name: ' Build & "ship" ' })).action)
      .toEqual({ type: 'command', command: 'echo Build  ship: condition met' });
    expect(buildMonitorInput(entry, form('command-succeeds', base, { name: '&&' })).action)
      .toEqual({ type: 'command', command: 'echo Monitor: condition met' });
    expect(buildMonitorInput(entry, form('command-succeeds', base, { action: 'command', actionText: ' notify.cmd ' })).action)
      .toEqual({ type: 'command', command: 'notify.cmd', cwd: 'C:\\src' });
    expect(buildMonitorInput(entry, form('command-succeeds', base, { action: 'report', actionText: 'sum' })).action)
      .toEqual({ type: 'report', prompt: 'sum', cwd: 'C:\\src' });
    expect(buildMonitorInput(entry, form('command-succeeds', { command: 'x', cwd: '' }, { action: 'metasession', actionText: 'go' })).action)
      .toEqual({ type: 'metasession', prompt: 'go', cwd: undefined });
  });

  it('reports inline validation errors', () => {
    expect(validateMonitorForm(template('github-run-finished'), form('github-run-finished', { repo: 'nope' }, { name: ' ' })))
      .toEqual({ name: 'Give the monitor a name.', repo: 'Use the owner/repo form, e.g. octo/app.' });
    expect(validateMonitorForm(template('http-down'), form('http-down', { url: 'ftp://x', status: 'abc' })))
      .toEqual({ url: 'Use an http:// or https:// URL.', status: 'Enter a numeric status code, e.g. 503.' });
    expect(validateMonitorForm(template('http-healthy'), form('http-healthy', { url: 'not a url' })))
      .toEqual({ url: 'Enter a full URL, e.g. https://example.com/health.' });
    expect(validateMonitorForm(template('azure-pipeline-succeeded'), form('azure-pipeline-succeeded', { org: 'c', project: 'p', pipelineId: 'x1' })))
      .toEqual({ pipelineId: 'Enter the numeric pipeline id.' });
    expect(validateMonitorForm(template('command-succeeds'), form('command-succeeds', { command: '' }, { action: 'command', actionText: '' })))
      .toEqual({ command: 'Command is required.', actionText: 'Enter the command to run.' });
    expect(validateMonitorForm(template('command-succeeds'), form('command-succeeds', { command: 'x' }, { action: 'report', actionText: ' ' })))
      .toEqual({ actionText: 'Enter the prompt to run.' });
    const missing = { ...form('command-succeeds', {}), fields: {} };
    expect(validateMonitorForm(template('command-succeeds'), missing)).toEqual({ command: 'Command is required.' });
  });
});
