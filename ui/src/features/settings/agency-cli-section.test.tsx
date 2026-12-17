import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { AgencyStatus } from '../../lib/types.js';
import { AgencyCliSection } from './agency-cli-section.js';

function renderSection(getAgencyStatus: () => Promise<AgencyStatus>, embedded?: boolean) {
  return render(
    <ApiProvider value={{ getAgencyStatus } as unknown as ApiClient}>
      <AgencyCliSection embedded={embedded} />
    </ApiProvider>,
  );
}

afterEach(() => vi.useRealTimers());

describe('AgencyCliSection', () => {
  it('re-polls while an upgrade runs and reports the settled result in a card', async () => {
    vi.useFakeTimers();
    const getAgencyStatus = vi.fn()
      .mockResolvedValueOnce({ installed: true, upgrade: { phase: 'upgrading' } })
      .mockResolvedValue({ installed: true, upgrade: { phase: 'error', message: 'Network down.' } });
    renderSection(getAgencyStatus);
    await act(async () => {});
    expect(screen.getByRole('heading', { name: 'Agency CLI' })).toBeInTheDocument();
    expect(screen.getByText('Updating Agency CLI…')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Pulling the latest version');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(getAgencyStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).toHaveTextContent('Network down.');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(getAgencyStatus).toHaveBeenCalledTimes(2);
  });

  it('renders embedded without a card and tolerates a failed status check', async () => {
    renderSection(vi.fn().mockRejectedValue(new Error('offline')), true);
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: 'Agency CLI' })).toBeNull();
    expect(screen.getByText('Agency CLI not installed')).toBeInTheDocument();
  });

  it('stops polling and ignores late results after unmount', async () => {
    vi.useFakeTimers();
    const getAgencyStatus = vi.fn().mockResolvedValue({ installed: true, upgrade: { phase: 'upgrading' } });
    const view = renderSection(getAgencyStatus);
    await act(async () => {});
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(getAgencyStatus).toHaveBeenCalledTimes(1);

    let resolve!: (status: AgencyStatus) => void;
    const late = renderSection(() => new Promise((done) => { resolve = done; }));
    late.unmount();
    await act(async () => { resolve({ installed: true, upgrade: { phase: 'upgrading' } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  });
});
