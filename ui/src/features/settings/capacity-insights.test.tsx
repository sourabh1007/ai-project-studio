import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MetaPoolsStatus } from '../../lib/types.js';
import { CapacityInsights } from './capacity-insights.js';

const sample = (at: number, provider: string, model: string | null, queued: number, busy: number) => ({
  at, provider, model, queued, busy, idle: 0, warming: 0, processes: 1,
});

describe('CapacityInsights', () => {
  it('charts the latest provider/model route and switches metric and route', () => {
    const status = {
      history: {
        error: 'Sampling paused.',
        samples: [sample(1, 'copilot', 'gpt', 4, 1), sample(2, 'claude', null, 7, 2)],
      },
      processAdmission: { maxProcesses: 3, maxQueued: 9 },
    } as unknown as MetaPoolsStatus;
    render(<CapacityInsights status={status} />);
    expect(screen.getByRole('status')).toHaveTextContent('Sampling paused.');
    expect(screen.getByText(/Limits: 3 processes, 9 queued/)).toBeInTheDocument();
    const route = screen.getByLabelText('Recorded provider/model') as HTMLSelectElement;
    expect([...route.options].map((option) => option.textContent)).toEqual(['copilot / gpt', 'claude / unknown']);
    expect(route.selectedOptions[0]).toHaveTextContent('claude / unknown');
    expect(screen.getByRole('img', { name: /maximum 7 count/ })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'busy' } });
    expect(screen.getByRole('img', { name: /maximum 2 count/ })).toBeInTheDocument();
    fireEvent.change(route, { target: { value: route.options[0]!.value } });
    expect(screen.getByRole('img', { name: /maximum 1 count/ })).toBeInTheDocument();
  });

  it('explains unknown limits and an empty history', () => {
    render(<CapacityInsights status={{} as MetaPoolsStatus} />);
    expect(screen.getByText(/Limits: unknown processes, unknown queued/)).toBeInTheDocument();
    expect(screen.getByText('No measured samples yet.')).toBeInTheDocument();
    expect((screen.getByLabelText('Recorded provider/model') as HTMLSelectElement).options).toHaveLength(0);
  });
});
