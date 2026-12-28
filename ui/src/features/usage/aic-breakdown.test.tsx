import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { ActivityUsage, UsagePeriod, UsageRollup, UsageTotals } from '../../lib/types.js';
import { ActivityAic, AicSplit } from './aic-breakdown.js';
import { formatKnownAic, knownNanoAiu } from './aic-value.js';

afterEach(cleanup);

const totals = (nanoAiu: number | null, extra: Partial<UsageTotals> = {}): UsageTotals => ({
  sessions: 1, inputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0, cost: null, credits: null, nanoAiu, ...extra,
});
const period = (key: string, nanoAiu: number | null): UsagePeriod => ({ ...totals(nanoAiu), key, label: key, start: key, end: key });
const rollup = (t: UsageTotals, periods: UsagePeriod[]): UsageRollup => ({
  scope: 'workspace', granularity: 'day', totals: t, periods, byModel: [], byProvider: [], byMcpServer: [],
});
const window = { from: '2026-01-01', to: '2026-02-01' };

it('formats complete, partial and unavailable AIC', () => {
  expect(formatKnownAic(totals(1e9))).toBe('1.00');
  expect(formatKnownAic(totals(null, { knownNanoAiu: 5e8, unavailableCharges: 2 }))).toBe('0.50+');
  expect(formatKnownAic(totals(null, { knownNanoAiu: 5e8 }))).toBe('0.50');
  expect(formatKnownAic(totals(null))).toBe('Unavailable');
  expect(knownNanoAiu(totals(null))).toBeNull();
});

it('splits user-invoked and background AIC overall and per period', () => {
  render(<AicSplit workspace={rollup(totals(3e9), [period('b', 3e9)])}
    ide={rollup(totals(null, { knownNanoAiu: 1e9, unavailableCharges: 1 }), [period('a', null), period('b', 1e9)])} />);
  expect(screen.getByRole('img', { name: 'User-invoked 3.00 AIC (75%), background 1.00 AIC (25%)' })).toBeVisible();
  expect(screen.getByText('1 charge has no reported AIC yet; totals marked + are lower bounds.')).toBeVisible();
  const rows = document.querySelectorAll('.aic-split-row');
  expect([...rows].map((row) => row.getAttribute('title'))).toEqual([
    'a: you 0.00 AIC, background 0.00 AIC', 'b: you 3.00 AIC, background 1.00 AIC',
  ]);
  expect(screen.getByText('1.00+ AIC')).toBeVisible();
});

it('shows an empty split without periods or warnings', () => {
  render(<AicSplit workspace={rollup(totals(null), [])} ide={rollup(totals(null), [])} />);
  expect(screen.getByRole('img', { name: 'User-invoked 0.00 AIC (0%), background 0.00 AIC (0%)' })).toBeVisible();
  expect(screen.getAllByText('Unavailable AIC')).toHaveLength(2);
  expect(document.querySelector('.aic-split-periods')).toBeNull();
  expect(screen.queryByText(/no reported AIC/)).toBeNull();
});

it('renders a zero-AIC period without dividing by zero', () => {
  render(<AicSplit workspace={rollup(totals(0, { unavailableCharges: 2 }), [period('a', 0)])} ide={rollup(totals(0), [])} />);
  expect(screen.getByText(/^2 charges have no reported AIC/)).toBeVisible();
  expect((document.querySelector('.aic-split-row .is-user') as HTMLElement).style.width).toBe('0%');
});

const activity = (name: string, patch: Partial<ActivityUsage> = {}): ActivityUsage => ({
  activity: name, label: name, operations: 2, unavailable: 0, nanoAiu: 2e9, inputTokens: 1000, outputTokens: 20,
  details: [{ label: `${name} · lens`, operations: 2, unavailable: 0, nanoAiu: 2e9 }], ...patch,
});

async function mountActivities(getIdeOperationUsage: ApiClient['getIdeOperationUsage']) {
  const api = { getIdeOperationUsage: vi.fn(getIdeOperationUsage) } as unknown as ApiClient;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<ApiProvider value={api}><ActivityAic window={window} signal={0} /></ApiProvider>); });
  return { ...view, api };
}

it('lists activity AIC, marks unreported runs and expands steps', async () => {
  const { api } = await mountActivities(async () => ({ activities: [
    activity('Review board', { unavailable: 1, details: [{ label: 'Review board · lens', operations: 1, unavailable: 1, nanoAiu: 2e9 }] }),
    activity('Summary', { operations: 1, nanoAiu: 1e9 }),
  ] }));
  expect(api.getIdeOperationUsage).toHaveBeenCalledWith(window);
  expect(screen.getByText('2.00+ AIC')).toBeVisible();
  expect(screen.getByText('1 run')).toBeVisible();
  const toggle = screen.getByRole('button', { name: /Review board/ });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(/1,000 input · 20 output tokens · 1 without reported AIC/)).toBeVisible();
  expect(screen.getByText('2.00+ AIC · 1×')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Summary/ }));
  expect(screen.getByText('Summary · lens')).toBeVisible();
  expect(screen.getByText('2 runs')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Summary/ }));
  expect(screen.queryByText('Summary · lens')).toBeNull();
});

it('shows empty, loading and error states', async () => {
  await mountActivities(async () => ({ activities: [] }));
  expect(screen.getByText('No background operations in this window.')).toBeVisible();
  cleanup();
  await mountActivities(() => new Promise(() => {}));
  expect(screen.getByRole('status')).toHaveTextContent('Loading activity AIC');
  cleanup();
  await mountActivities(async () => { throw new Error('Offline'); });
  expect(screen.getByRole('status')).toHaveTextContent("Couldn't load activity AIC: Offline");
  cleanup();
  await mountActivities(async () => { throw 'nope'; });
  expect(screen.getByRole('status')).toHaveTextContent('Failed to load activity AIC');
});

it('ignores responses after unmount', async () => {
  let resolve!: (value: { activities: ActivityUsage[] }) => void;
  let reject!: (error: unknown) => void;
  const first = await mountActivities(() => new Promise((ok) => { resolve = ok; }));
  first.unmount();
  await act(async () => resolve({ activities: [] }));
  const second = await mountActivities(() => new Promise((_, no) => { reject = no; }));
  second.unmount();
  await act(async () => reject(new Error('late')));
});
