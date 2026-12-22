import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HistoryPoint } from '../monitoring/insights.js';
import { Kpi, Sparkline, TrendChart, UsageBarRow, UsageStackedColumns } from './usage-charts.js';

afterEach(cleanup);

const day = (n: number) => Date.parse(`2026-01-0${n}T00:00:00Z`);

function hover(plot: Element, clientX: number) {
  vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 1000 } as DOMRect);
  fireEvent.pointerMove(plot, { clientX });
}

it('reveals a hover tooltip, flips it near the right edge, selects points and hides on leave', () => {
  const select = vi.fn();
  const points: HistoryPoint[] = [
    { id: 'a', label: 'Jan 1', at: day(1), value: 1500 },
    { id: 'b', label: 'Jan 2', at: day(2), value: null },
    { id: 'c', label: 'Jan 3', at: day(3), value: 2.5, select },
  ];
  const { container } = render(<TrendChart title="Daily tokens" unit="tokens" explain="UTC days." points={points} />);
  expect(screen.getByText('UTC days.')).toBeVisible();
  expect(screen.getByRole('img', { name: 'Daily tokens: 2 measured of 3 points, maximum 1,500 tokens' })).toBeVisible();
  expect(screen.getByText('1.5K')).toHaveAttribute('title', '1,500 tokens');
  expect(screen.getByText('Jan 1 – Jan 3 UTC')).toBeVisible();
  expect(container.querySelectorAll('.usage-trend-dot')).toHaveLength(2);
  const plot = container.querySelector('.usage-trend-plot')!;
  fireEvent.click(plot);
  expect(select).not.toHaveBeenCalled();

  hover(plot, 10);
  const tooltip = screen.getByRole('tooltip');
  expect(within(tooltip).getByText('Jan 1')).toBeVisible();
  expect(tooltip).toHaveTextContent('1,500 tokens');
  expect(tooltip).not.toHaveClass('is-flipped');
  expect(plot).not.toHaveClass('is-selectable');
  fireEvent.click(plot);
  expect(select).not.toHaveBeenCalled();

  hover(plot, 990);
  expect(screen.getByRole('tooltip')).toHaveClass('is-flipped');
  expect(screen.getByRole('tooltip')).toHaveTextContent('2.5 tokens');
  expect(plot).toHaveClass('is-selectable');
  fireEvent.click(plot);
  expect(select).toHaveBeenCalledTimes(1);

  fireEvent.pointerLeave(plot);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('keeps a data table, caps history and explains when nothing was measured', () => {
  const many: HistoryPoint[] = Array.from({ length: 601 }, (_, index) => ({ id: String(index), label: `p${index}`, at: index * 1000, value: index }));
  const { rerender } = render(<TrendChart title="Requests" unit="AIC" withTime points={many} />);
  expect(screen.getByText('Showing the latest 600 points.')).toBeVisible();
  expect(screen.getByText('Jan 1, 00:00 – Jan 1, 00:10 UTC')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Data table' }));
  expect(screen.getByRole('button', { name: 'Data table' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('Requests samples')).toBeVisible();
  rerender(<TrendChart title="Requests" unit="AIC" points={[{ id: 'x', label: 'x', at: 1, value: null }]} />);
  expect(screen.getByRole('status')).toHaveTextContent('No measured samples yet.');
  expect(screen.queryByRole('img')).toBeNull();
});

it('draws decorative sparklines and bar rows with or without a secondary value', () => {
  const { container } = render(<>
    <Sparkline values={[1, null, 3, 4]} />
    <UsageBarRow label="copilot" value={5} max={10} display="5.00" />
    <UsageBarRow label="Dec 3" title="2026-12-03" value={null} max={10} display="Unavailable" sub="2 sessions" />
  </>);
  expect(container.querySelector('.usage-spark')).toHaveAttribute('aria-hidden', 'true');
  expect(container.querySelector('.usage-spark-line')!.getAttribute('d')).toContain('M');
  const fills = container.querySelectorAll<HTMLElement>('.usage-bar-fill');
  expect(fills[0]!.style.transform).toBe('scaleX(0.5)');
  expect(fills[1]!.style.transform).toBe('scaleX(0)');
  expect(screen.getByText('2 sessions')).toBeVisible();
  expect(screen.getByTitle('2026-12-03')).toHaveTextContent('Dec 3');
});

it('stacks measured and estimated segments and labels a non-UTC trend zone', () => {
  const { container } = render(<>
    <UsageStackedColumns label="Hours" legend={[{ key: 'measured', label: 'Measured' }, { key: 'estimated', label: 'Estimated' }]} items={[
      { key: 'a', label: 'Dec 1', short: '1', display: '2 h', segments: [{ key: 'measured', value: 1.5 }, { key: 'estimated', value: 0.5 }] },
      { key: 'b', label: 'Dec 2', short: '2', display: '0 h', segments: [{ key: 'measured', value: 0 }, { key: 'estimated', value: -1 }] },
      { key: 'c', label: 'Dec 3', short: '3', display: '1 h', segments: [{ key: 'estimated', value: 1 }] },
    ]} />
    <TrendChart title="Talk" unit="min" zone="local" points={[{ id: 'a', label: 'a', at: day(1), value: 2 }, { id: 'b', label: 'b', at: day(2), value: 3 }]} />
  </>);
  expect(screen.getByLabelText('Hours')).toBeVisible();
  const stacks = container.querySelectorAll<HTMLElement>('.usage-column-stack');
  expect(stacks[0]!.style.transform).toBe('scaleY(1)');
  expect(stacks[1]!.style.transform).toBe('scaleY(0)');
  expect(stacks[2]!.style.transform).toBe('scaleY(0.5)');
  expect(stacks[0]!.querySelectorAll('.usage-column-segment')).toHaveLength(2);
  expect(stacks[1]!.querySelectorAll('.usage-column-segment')).toHaveLength(0);
  expect(container.querySelector('.usage-column-segment.is-estimated')).toHaveStyle({ flexGrow: '0.5' });
  expect(screen.getByText('Dec 1: 2 h')).toBeInTheDocument();
  expect(screen.getByText('Jan 1 – Jan 2 local')).toBeVisible();
  expect(container.querySelector('.usage-legend-item.is-estimated')).toHaveTextContent('Estimated');
});

it('shows KPI details beneath the value', () => {
  render(<Kpi value={2} format={(value) => `${value} h`} label="Hours" accent="red" detail="1 h measured" />);
  expect(screen.getByRole('group', { name: 'Hours: 2 h' })).toHaveTextContent('1 h measured');
});
