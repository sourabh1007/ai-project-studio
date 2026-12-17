import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../features/monitoring/mcp-insights.js', () => ({ McpInsights: ({ server, signal }: { server: string; signal: string }) => <p>insights {server} {signal}</p> }));
import { McpUsageCharts } from './mcp-usage-charts.js';
import type { McpServerBreakdown } from '../lib/types.js';

afterEach(cleanup);
const row = (server: string, calls: number, extra: Partial<McpServerBreakdown> = {}): McpServerBreakdown => ({
  server, calls, inputBytes: 1024, outputBytes: 2048, durationMs: 100, ...extra,
});

it('ranks actual calls, shows share, and keeps unavailable billing distinct from zero', () => {
  render(<McpUsageCharts rows={[
    row('local', 2, { provider: 'copilot', origin: 'configured', nanoAiu: 0, inputTokens: 0, outputTokens: 0 }),
    row('bluebird', 8, { provider: 'agency', origin: 'built-in' }),
  ]} />);
  const ranking = screen.getByRole('list', { name: 'MCP server ranking by calls' });
  expect(within(ranking).getAllByRole('listitem')[0]).toHaveTextContent('bluebird');
  expect(screen.getByText('80.0%')).toBeInTheDocument();
  const table = screen.getByRole('table', { name: 'MCP server I/O' });
  const bluebird = within(table).getByRole('cell', { name: /bluebird/ }).closest('tr')!;
  expect(within(bluebird).getAllByText('Not reported')).toHaveLength(2);
  expect(within(table).getByText('CLI built-in')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'AI credits' }));
  const credits = screen.getByRole('list', { name: 'MCP server ranking by credits' });
  expect(within(credits).getAllByRole('listitem')[0]).toHaveTextContent('local');
  expect(within(credits).getAllByRole('listitem')[0]).toHaveTextContent('0.00 AIC');
  expect(screen.queryByRole('button', { name: 'Tokens' })).toBeNull();
  expect(within(table).queryByRole('columnheader', { name: 'Input tokens' })).toBeNull();
  expect(within(table).queryByRole('columnheader', { name: 'Output tokens' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Traffic' }));
  expect(screen.getByRole('list', { name: 'MCP server ranking by bytes' })).toBeInTheDocument();
});

it('renders honest unavailable traffic and time for unmeasured remote servers', () => {
  render(<McpUsageCharts rows={[
    row('remote', 4, { provider: 'agency', origin: 'configured', inputBytes: 0, outputBytes: 0, durationMs: 0,
      lastCallAt: '2024-05-01T10:00:00.000Z' }),
  ]} />);
  const table = screen.getByRole('table', { name: 'MCP server I/O' });
  const remote = within(table).getByRole('cell', { name: /remote/ }).closest('tr')!;
  expect(within(remote).getAllByText('Not reported')).toHaveLength(4);
  expect(within(remote).queryByText('0 B / 0 B')).toBeNull();
});

it('shows reported totals and partial attribution without hiding other servers', () => {
  render(<McpUsageCharts rows={[
    row('reported', 1, { nanoAiu: 2e9, credits: 1, inputTokens: 20, outputTokens: 10, attribution: 'partial' }),
    row('unknown', 1),
  ]} />);
  expect(screen.getByText('2.00+')).toBeInTheDocument();
  expect(screen.getByText('AIC (partial)')).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: '2.00 (partial)' })).toBeInTheDocument();
});

it('shows an honest empty state and handles a zero-call inventory without NaN', () => {
  const root = render(<McpUsageCharts rows={[]} />);
  expect(screen.getByText('No MCP activity yet.')).toBeInTheDocument();
  root.rerender(<McpUsageCharts rows={[row('idle', 0)]} />);
  expect(screen.getByText('None recorded')).toBeInTheDocument();
  expect(root.container.textContent).not.toMatch(/NaN|Infinity/);
});

it('expands a per-tool breakdown and surfaces last-used timing', () => {
  render(<McpUsageCharts rows={[
    row('bluebird', 5, {
      provider: 'agency', origin: 'built-in',
      lastCallAt: '2024-05-01T10:00:00.000Z',
      tools: [
        { tool: 'code_search', calls: 3, firstCallAt: '2024-05-01T09:00:00.000Z', lastCallAt: '2024-05-01T10:00:00.000Z' },
        { tool: 'code_read', calls: 2, firstCallAt: null, lastCallAt: null },
      ],
    }),
    row('plain', 1),
  ]} />);
  // plain has no tools → no expand control
  const table = screen.getByRole('table', { name: 'MCP server I/O' });
  const plain = within(table).getByRole('cell', { name: /plain/ }).closest('tr')!;
  expect(within(plain).queryByRole('button')).toBeNull();

  const toggle = screen.getByRole('button', { name: /bluebird/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('table', { name: 'Per-tool calls' })).toBeNull();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const tools = screen.getByRole('table', { name: 'Per-tool calls' });
  expect(within(tools).getByRole('cell', { name: 'code_search' })).toBeInTheDocument();
  expect(within(tools).getByRole('cell', { name: 'code_read' })).toBeInTheDocument();

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('table', { name: 'Per-tool calls' })).toBeNull();
});

it('lists only the top ten rankings, marks partial credit rows and opens diagnostics on demand', () => {
  const rows = Array.from({ length: 11 }, (_, index) => row(`s${index}`, index + 1));
  rows[0] = row('partial', 1, { provider: 'copilot', nanoAiu: 1e9, attribution: 'partial', lastCallAt: 'now' });
  rows[1] = row('measured', 2, { nanoAiu: 3e9 });
  render(<McpUsageCharts rows={rows} />);
  expect(screen.getByText('Top 10 shown; all servers are listed below.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'AI credits' }));
  const ranking = screen.getByRole('list', { name: 'MCP server ranking by credits' });
  expect(within(ranking).getAllByRole('listitem')).toHaveLength(10);
  expect(within(ranking).getByText(/\(partial\)/)).toBeInTheDocument();
  const details = screen.getByText('Observed diagnostics').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(screen.getByText('insights partial 1:now')).toBeInTheDocument();
});

it('reports fully measured credits without a partial marker', () => {
  render(<McpUsageCharts rows={[row('a', 1, { nanoAiu: 1e9 }), row('b', 2, { nanoAiu: 2e9 })]} />);
  expect(screen.getByText('Reported AIC')).toBeInTheDocument();
  expect(screen.getByText('3.00')).toBeInTheDocument();
});
