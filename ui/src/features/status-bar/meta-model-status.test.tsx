import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { MetaSettings } from '../../lib/types.js';
import { MetaModelStatus } from './meta-model-status.js';

const health = vi.hoisted(() => ({ current: undefined as undefined | { state: string; message: string } }));
vi.mock('../../hooks/use-metasession-health.js', () => ({ useMetasessionHealth: () => ({ health: health.current }) }));

function client(overrides: Partial<ApiClient> = {}): ApiClient {
  const settings: MetaSettings = {
    providerId: 'agency',
    model: 'auto',
    warmPoolEnabled: true,
  };
  return {
    getMetaSettings: vi.fn().mockResolvedValue(settings),
    listProviders: vi
      .fn()
      .mockResolvedValue([
        { id: 'agency', installed: true },
        { id: 'copilot', installed: true },
      ]),
    listModels: vi
      .fn()
      .mockResolvedValue([{ id: 'gpt-5', label: 'GPT-5' }]),
    getMetaModels: vi.fn().mockResolvedValue([]),
    getMetaPoolsSummary: vi.fn().mockResolvedValue(null),
    updateMetaSettings: vi.fn().mockResolvedValue({
      providerId: 'copilot',
      model: 'gpt-5',
      warmPoolEnabled: true,
    }),
    ...overrides,
  } as unknown as ApiClient;
}

function renderStatus(api: ApiClient) {
  return render(
    <ApiProvider value={api}>
      <MetaModelStatus />
    </ApiProvider>,
  );
}

describe('MetaModelStatus', () => {
  it('renders the current provider and model label', async () => {
    renderStatus(client());
    expect(await screen.findByText('Agency · Auto')).toBeInTheDocument();
  });

  it('opens the picker and applies a provider + model change', async () => {
    const api = client();
    renderStatus(api);
    fireEvent.click(await screen.findByRole('button', { name: /Agency · Auto/ }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(api.listModels).toHaveBeenCalledWith('agency'));

    const [providerSelect, modelSelect] = screen.getAllByRole('combobox');
    fireEvent.change(providerSelect, { target: { value: 'copilot' } });
    await waitFor(() =>
      expect(api.listModels).toHaveBeenCalledWith('copilot'),
    );
    fireEvent.change(modelSelect, { target: { value: 'gpt-5' } });

    expect(
      screen.getByText(/warm pool uses the/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(api.updateMetaSettings).toHaveBeenCalledWith({
        providerId: 'copilot',
        model: 'gpt-5',
      }),
    );
    expect(await screen.findByText('Copilot · gpt-5')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows an error when applying fails and keeps the picker open', async () => {
    const api = client({
      updateMetaSettings: vi.fn().mockRejectedValue(new Error('boom')),
    });
    renderStatus(api);
    fireEvent.click(await screen.findByRole('button', { name: /Agency · Auto/ }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(/Could not update the AI model/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('renders nothing until settings load', () => {
    const api = client({
      getMetaSettings: vi.fn().mockReturnValue(new Promise(() => {})),
    });
    const { container } = renderStatus(api);
    expect(container.querySelector('.statusbar-meta')).toBeNull();
  });

  it('flags unhealthy metasessions and closes when clicking outside, toggling or cancelling', async () => {
    health.current = { state: 'degraded', message: 'Pool restarting' };
    try {
      renderStatus(client());
      const trigger = await screen.findByRole('button', { name: /Agency · Auto/ });
      expect(trigger).toHaveAttribute('title', 'Metasessions: Pool restarting');
      expect(screen.getByRole('img', { name: 'Metasessions degraded' })).toBeInTheDocument();
      fireEvent.click(trigger);
      fireEvent.mouseDown(screen.getByRole('dialog'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(trigger);
      fireEvent.click(trigger);
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      health.current = undefined;
    }
  });

  it('labels catalog models with cost and availability and shows warm pool counts', async () => {
    const api = client({
      getMetaModels: vi.fn().mockResolvedValue([
        { id: 'opus', name: 'Opus', description: '', usageMultiplier: 10, usageLabel: '10x', priceCategory: 'high', enabled: true },
        { id: 'mini', name: 'Mini', description: '', usageMultiplier: null, usageLabel: null, priceCategory: null, enabled: false },
      ]),
      getMetaPoolsSummary: vi.fn().mockResolvedValue({ enabled: true, pool: { live: 2, size: 4 } }),
    });
    renderStatus(api);
    fireEvent.click(await screen.findByRole('button', { name: /Agency · Auto/ }));
    expect(await screen.findByRole('option', { name: 'Opus · 10x · high' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Mini · unavailable' })).toBeInTheDocument();
    expect(await screen.findByText('2 live / 4 warm')).toBeInTheDocument();
  });

  it('shows the IDE pool next to the agent pool', async () => {
    const api = client({
      getMetaPoolsSummary: vi.fn().mockResolvedValue({ enabled: true, pool: { live: 3, size: 8 }, reserved: { live: 2, size: 2 } }),
    });
    renderStatus(api);
    fireEvent.click(await screen.findByRole('button', { name: /Agency · Auto/ }));
    expect(await screen.findByText('2 live / 2 reserved')).toBeInTheDocument();
    expect(screen.getByText('IDE pool')).toBeInTheDocument();
    expect(screen.getByText('Agent pool')).toBeInTheDocument();
    expect(screen.getByText('3 live / 8 max')).toBeInTheDocument();
  });

  it('keeps the current provider and model when lists cannot load', async () => {
    const api = client({
      getMetaSettings: vi.fn().mockResolvedValue({ providerId: 'claude', model: 'sonnet', warmPoolEnabled: false }),
      listProviders: vi.fn().mockRejectedValue(new Error('x')),
      listModels: vi.fn().mockRejectedValue(new Error('x')),
      getMetaModels: vi.fn().mockRejectedValue(new Error('x')),
      getMetaPoolsSummary: vi.fn().mockResolvedValue({ enabled: true }),
    });
    renderStatus(api);
    fireEvent.click(await screen.findByRole('button', { name: /sonnet/ }));
    await waitFor(() => expect(api.getMetaModels).toHaveBeenCalled());
    expect(screen.getByRole('option', { name: 'claude' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'sonnet' })).toBeInTheDocument();
    expect(await screen.findByText('0 live / 0 warm')).toBeInTheDocument();
    expect(screen.queryByText(/warm pool uses the/i)).toBeNull();
  });

  it('shows the warm pool as off when its status is unavailable and ignores late settings', async () => {
    const late = client({ getMetaSettings: vi.fn().mockRejectedValue(new Error('offline')) });
    const failed = renderStatus(late);
    await waitFor(() => expect(late.getMetaSettings).toHaveBeenCalled());
    expect(failed.container.querySelector('.statusbar-meta')).toBeNull();
    failed.unmount();
    let resolve!: (value: MetaSettings) => void;
    const slow = client({ getMetaSettings: vi.fn(() => new Promise<MetaSettings>((done) => { resolve = done; })) });
    renderStatus(slow).unmount();
    resolve({ providerId: 'agency', model: 'auto', warmPoolEnabled: false });
    const api = client({ getMetaPoolsSummary: vi.fn().mockRejectedValue(new Error('x')) });
    renderStatus(api);
    fireEvent.click(await screen.findByRole('button', { name: /Agency · Auto/ }));
    expect(await screen.findByText('Warm pool off')).toBeInTheDocument();
  });
});
