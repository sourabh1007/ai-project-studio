import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../app/api-context.js';
import { createApiClient } from '../lib/api.js';
import type { SkillUsageRow, SkillUsageSnapshot } from '../lib/types.js';
import { SkillUsage } from './skill-usage.js';

afterEach(cleanup);
const row = (source: SkillUsageRow['source'], extra: Partial<SkillUsageRow> = {}): SkillUsageRow => ({
  identity: `${source}-id`, name: `${source} skill`, source, kind: 'invocation', provider: 'agency',
  repoId: 'r1', repoName: 'Project', uses: 2, sessions: 1,
  inputTokens: null, outputTokens: null, nanoAiu: null, reportedInput: 0, reportedOutput: 0, reportedAic: 0,
  lastUsedAt: '2026-10-17T10:00:00.000Z', ...extra,
});
const snapshot = (rows: SkillUsageRow[]): SkillUsageSnapshot => ({ rows, limited: false, maxEvents: 5000 });
function client(data = snapshot([])) {
  return {
    ...createApiClient(),
    getSkillUsage: vi.fn(async (_scope: 'feature' | 'internal') => data),
    getFeatureSkillUsage: vi.fn(async (_id: string) => data),
  };
}

it('separates sources and context activities and displays only attributable billing with explicit partial coverage', async () => {
  const api = client(snapshot([
    row('repository', { inputTokens: 100, reportedInput: 1, nanoAiu: 0, reportedAic: 2 }),
    row('ide', { kind: 'context-prepared', repoName: null }),
    row('cli', { kind: 'context-injected', repoId: null, repoName: null }),
    row('unknown'),
  ]));
  render(<ApiProvider value={api}><SkillUsage signal={0} /></ApiProvider>);
  const table = await screen.findByRole('table', { name: 'Per-skill usage' });
  expect(api.getSkillUsage).toHaveBeenCalledWith('feature');
  expect(within(table).getByText('100 (partial)')).toBeInTheDocument();
  expect(within(table).getByText('0.00')).toBeInTheDocument();
  expect(within(table).getByText('Context prepared')).toBeInTheDocument();
  expect(within(table).getByText('Context injected')).toBeInTheDocument();
  expect(within(table).getByText('Not associated')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'CLI' }));
  expect(within(table).getByText('cli skill')).toBeInTheDocument();
  expect(within(table).queryByText('repository skill')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All skills' }));
  expect(within(table).getByText('repository skill')).toBeInTheDocument();
});

it('scopes feature reads and discloses bounded historical windows', async () => {
  const api = client({ ...snapshot([row('repository')]), limited: true });
  render(<ApiProvider value={api}><SkillUsage featureId="f1" signal="revision" /></ApiProvider>);
  await screen.findByRole('table', { name: 'Per-skill usage' });
  expect(api.getFeatureSkillUsage).toHaveBeenCalledWith('f1');
  expect(api.getSkillUsage).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('most recent 5,000 skill events');
});

it.each([undefined, 'f1'])('follows selected date windows without leaking earlier aggregates (feature=%s)', async (featureId) => {
  const api = client(snapshot([row('repository')]));
  const window = { from: '2026-11-01', to: '2026-12-01' };
  const view = render(<ApiProvider value={api}><SkillUsage featureId={featureId} signal={0} window={window} /></ApiProvider>);
  await screen.findByText('repository skill');
  if (featureId) expect(api.getFeatureSkillUsage).toHaveBeenCalledWith(featureId, window);
  else expect(api.getSkillUsage).toHaveBeenCalledWith('feature', window);
  expect(screen.getByText(/Follows the selected Usage time frame/)).toBeInTheDocument();
  api.getSkillUsage.mockImplementationOnce(() => new Promise(() => {}));
  api.getFeatureSkillUsage.mockImplementationOnce(() => new Promise(() => {}));
  view.rerender(<ApiProvider value={api}><SkillUsage featureId={featureId} signal={0}
    window={{ from: '2026-11-02', to: '2026-11-03' }} /></ApiProvider>);
  expect(screen.queryByText('repository skill')).toBeNull();
});

it('shows unknown availability rather than zero for empty sources and internal scope', async () => {
  const api = client();
  render(<ApiProvider value={api}><SkillUsage scope="internal" signal={0} /></ApiProvider>);
  expect(await screen.findByText(/No recorded skill activity/)).toHaveTextContent('Unavailable telemetry is not zero');
  expect(api.getSkillUsage).toHaveBeenCalledWith('internal');
});

it('surfaces failed refreshes without clearing an existing snapshot', async () => {
  const api = client(snapshot([row('repository')]));
  const view = render(<ApiProvider value={api}><SkillUsage signal={0} /></ApiProvider>);
  await screen.findByRole('table', { name: 'Per-skill usage' });
  api.getSkillUsage.mockRejectedValueOnce(new Error('Offline'));
  view.rerender(<ApiProvider value={api}><SkillUsage signal={1} /></ApiProvider>);
  expect(await screen.findByRole('status')).toHaveTextContent('showing the previous snapshot: Offline');
  expect(screen.getByText('repository skill')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh skills' }));
  expect(await screen.findByRole('table', { name: 'Per-skill usage' })).toBeInTheDocument();
});

it('does not leak workspace rows into a new scope while its read is pending', async () => {
  const api = client(snapshot([row('repository')]));
  const view = render(<ApiProvider value={api}><SkillUsage signal={0} /></ApiProvider>);
  await screen.findByText('repository skill');
  api.getSkillUsage.mockImplementationOnce(() => new Promise(() => {}));
  view.rerender(<ApiProvider value={api}><SkillUsage scope="internal" signal={0} /></ApiProvider>);
  expect(screen.queryByText('repository skill')).toBeNull();
});

it('filters to one skill identity from the activity matrix and clears the filter', async () => {
  const api = client(snapshot([row('repository'), row('ide', { identity: 'other', name: 'other skill' })]));
  render(<ApiProvider value={api}><SkillUsage signal={0} window={{ from: '2026-01-01', to: '2026-02-01' }} /></ApiProvider>);
  const table = await screen.findByRole('table', { name: 'Per-skill usage' });
  const details = screen.getByText('Skill activity matrix').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByText(/within the selected Usage time frame/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^repository skill .*Invoked: 2$/ }));
  expect(within(table).queryByText('other skill')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Clear skill identity filter' }));
  expect(within(table).getByText('other skill')).toBeInTheDocument();
});

it('rejects malformed snapshots and keeps the previous snapshot when a refresh fails', async () => {
  const api = client();
  api.getSkillUsage.mockResolvedValueOnce(snapshot([row('cli')]))
    .mockRejectedValueOnce('opaque')
    .mockResolvedValueOnce(null as unknown as SkillUsageSnapshot);
  render(<ApiProvider value={api}><SkillUsage signal={0} /></ApiProvider>);
  await screen.findByRole('table', { name: 'Per-skill usage' });
  const details = screen.getByText('Skill activity matrix').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByText(/not the global Usage date filter/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh skills' }));
  expect(await screen.findByText(/Could not refresh skill usage; showing the previous snapshot: Could not load skill usage/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh skills' }));
  expect(await screen.findByText(/invalid skill usage snapshot/)).toBeInTheDocument();
});

it('explains a first load failure and labels skills without a repository in the matrix', async () => {
  const api = client(snapshot([row('cli', { repoId: null, repoName: null })]));
  api.getFeatureSkillUsage.mockRejectedValueOnce(new Error('offline'));
  render(<ApiProvider value={api}><SkillUsage featureId="f1" signal={0} window={{ from: 'a', to: 'b' }} /></ApiProvider>);
  expect(await screen.findByText('Could not load skill usage: offline')).toBeInTheDocument();
  expect(api.getFeatureSkillUsage).toHaveBeenCalledWith('f1', { from: 'a', to: 'b' });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh skills' }));
  await screen.findByRole('table', { name: 'Per-skill usage' });
  const details = screen.getByText('Skill activity matrix').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByText(/cli skill · CLI · No repository · agency/)).toBeInTheDocument();
});
