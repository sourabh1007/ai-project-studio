import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PlanUsageIndicator } from './plan-usage-indicator.js';
import type { PlanUsage } from '../lib/types.js';

const usage: PlanUsage = {
  percentUsed: 140, usedAic: 1400, totalAic: 1000, availableAic: 0,
  resetInDays: 3, sessionAic: 12, capturedAt: '2026-01-01T00:00:00.000Z',
};

describe('PlanUsageIndicator', () => {
  it('explains a pending capture and an unavailable budget', () => {
    const { rerender } = render(<PlanUsageIndicator state={{ status: 'capturing', usage: null, error: null }} />);
    expect(screen.getByText(/plan usage…/)).toHaveAttribute('title', expect.stringContaining('Reading your plan'));
    rerender(<PlanUsageIndicator state={{ status: 'unavailable', usage: null, error: 'boom' }} />);
    expect(screen.getByText(/plan usage unavailable/)).toHaveAttribute('title', expect.stringContaining('boom'));
    rerender(<PlanUsageIndicator state={{ status: 'unavailable', usage: null, error: null }} />);
    expect(screen.getByText(/plan usage unavailable/)).toHaveAttribute('title', expect.stringContaining('/usage panel'));
  });

  it('opens and closes the details dialog with a clamped progress bar', async () => {
    render(<PlanUsageIndicator state={{ status: 'ready', usage, error: null }} />);
    fireEvent.click(screen.getByRole('button', { name: /140% used · resets in 3d/ }));
    expect(screen.getByRole('img', { name: '100% used' })).toBeInTheDocument();
    expect(screen.getByText('Days to reset')).toBeInTheDocument();
    expect(screen.getByText('This session')).toBeInTheDocument();
    expect(screen.getByText('1,400')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('omits reset and session details when the CLI does not report them', () => {
    render(<PlanUsageIndicator state={{ status: 'ready', usage: { ...usage, percentUsed: -5, resetInDays: null, sessionAic: null }, error: null }} />);
    fireEvent.click(screen.getByRole('button', { name: '◈ -5% used' }));
    expect(screen.getByRole('img', { name: '0% used' })).toBeInTheDocument();
    expect(screen.queryByText('Days to reset')).not.toBeInTheDocument();
    expect(screen.queryByText('This session')).not.toBeInTheDocument();
  });
});
