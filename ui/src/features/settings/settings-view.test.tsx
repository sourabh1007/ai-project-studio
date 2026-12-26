import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { SettingsView } from './settings-view.js';
import { requestViewSection } from '../../hooks/use-view-section.js';
import type { ApiClient } from '../../lib/api.js';
import type { ConfigResponse, ConfigUpdateResult, FieldMeta } from '../../lib/types.js';
import { AutomationReadinessProvider } from '../../app/automation-readiness.js';
import { PageCacheProvider } from '../../app/page-cache.js';
import { OPEN_PROMPT_SETTINGS_EVENT, openPromptSettings } from './prompts-nav.js';

vi.mock('../updates/software-update-section.js', () => ({
  SoftwareUpdateSection: () => null,
}));
vi.mock('./agency-cli-section.js', () => ({
  AgencyCliSection: () => null,
}));
vi.mock('./appearance-section.js', () => ({
  AppearanceSection: () => null,
}));
vi.mock('./network-activity-section.js', () => ({
  NetworkActivitySection: () => null,
}));
vi.mock('./diagnostics-section.js', () => ({
  DiagnosticsSection: () => null,
}));
vi.mock('./health-section.js', () => ({
  HealthSection: () => null,
}));
vi.mock('./worktrees-section.js', () => ({
  WorktreesSection: () => null,
}));
vi.mock('./metasession-pools-section.js', () => ({
  MetasessionPoolsSection: () => null,
}));
vi.mock('../shared-context/shared-context-panel.js', () => ({
  SharedContextPanel: () => null,
}));

function config(current: ConfigResponse['current']): ConfigResponse {
  return {
    namespaces: Object.keys(current),
    defaults: Object.fromEntries(
      Object.entries(current).map(([namespace, values]) => [namespace, values]),
    ),
    schema: {
      meta: {
        kind: 'object',
        fields: { mode: { kind: 'string' } },
      },
      providers: {
        kind: 'object',
        fields: {
          model: { kind: 'string' },
          region: { kind: 'string' },
        },
      },
    },
    current,
    overrides: { meta: {}, providers: {} },
  };
}

function renderSettings(client: Partial<ApiClient>) {
  return render(
    <ApiProvider value={{ getCommandCatalog: vi.fn().mockResolvedValue([]), ...client } as ApiClient}>
      <SettingsView />
    </ApiProvider>,
  );
}

/**
 * Settings sections and Configuration namespaces are collapsed by default. Tests
 * that assert a section's body is present pre-seed its remembered "open" state
 * so the body renders on first paint instead of clicking every toggle.
 */
function openSections(...ids: string[]) {
  for (const id of ids) {
    window.localStorage.setItem(`cw-settings-open:${id}`, 'true');
  }
}

function openConfigNamespaces(...namespaces: string[]) {
  openSections(...namespaces.map((namespace) => `config:${namespace}`));
}

function configWithSchema(
  current: ConfigResponse['current'],
  schema: Record<string, FieldMeta>,
): ConfigResponse {
  return {
    namespaces: Object.keys(current),
    defaults: Object.fromEntries(
      Object.entries(current).map(([namespace, values]) => [namespace, values]),
    ),
    schema,
    current,
    overrides: Object.fromEntries(
      Object.keys(current).map((namespace) => [namespace, {}]),
    ),
  };
}

describe('SettingsView drafts', () => {
  it('opens a searched backend setting with guidance, saves only on request, and retains manual browsing', async () => {
    openConfigNamespaces('meta');
    const current = config({ meta: { mode: 'warm' } });
    const getConfig = vi.fn().mockResolvedValue(current);
    const updateConfig = vi.fn().mockResolvedValue({
      namespace: 'meta', effective: { mode: 'cold' }, override: { mode: 'cold' }, requiresRestart: false,
    });
    renderSettings({ getConfig, updateConfig });
    const search = await screen.findByRole('searchbox', { name: 'Find a setting' });
    fireEvent.change(search, { target: { value: 'meta mode' } });
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    expect(screen.getByRole('tab', { name: 'Advanced' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Selected setting: Mode')).toBeInTheDocument();
    expect(updateConfig).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Mode' }), { target: { value: 'cold' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close selected setting' }));
    expect(screen.getByRole('textbox', { name: 'Mode' })).toHaveValue('cold');
    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(screen.getByRole('checkbox', { name: 'Show desktop notifications' })).toBeInTheDocument();
    act(() => requestViewSection('settings', 'not-a-tab'));
    expect(screen.getByRole('tab', { name: 'Notifications' })).toHaveAttribute('aria-selected', 'true');
    act(() => requestViewSection('settings', 'appearance'));
    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    expect(screen.getByRole('searchbox', { name: 'Find a setting' })).toHaveValue('meta mode');
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    expect(screen.getByRole('textbox', { name: 'Mode' })).toHaveValue('cold');
    fireEvent.click(screen.getByRole('button', { name: 'About Mode' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Impact');
    expect(screen.getByRole('dialog')).toHaveTextContent('Safety');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith('meta', { mode: 'cold' }));
  });
  it('reveals a saved-team section even if it was manually collapsed', async () => {
    window.localStorage.setItem('cw-settings-open:workspace-teams', 'false');
    renderSettings({ getConfig: vi.fn().mockResolvedValue(config({})) });
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'teams' } });
    fireEvent.click(screen.getByRole('button', { name: /^Saved teams/ }));
    expect(screen.getByRole('tab', { name: 'Workspace' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('region', { name: 'Saved teams' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New team' })).toBeInTheDocument();
  });
  it('explains searchable schema fields that are not initialized instead of showing an empty editor', async () => {
    renderSettings({ getConfig: vi.fn().mockResolvedValue(config({ meta: {} })) });
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'meta mode' } });
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    expect(screen.getByRole('note')).toHaveTextContent('not currently initialized');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
  it('keeps unsaved native-tool edits when a searched structured setting is saved', async () => {
    const schema: Record<string, FieldMeta> = { copilot: { kind: 'object', fields: {
      executable: { kind: 'string' },
      commandProfile: { kind: 'object', fields: { versionArgs: { kind: 'array' } } },
    } } };
    let current = configWithSchema({ copilot: { executable: 'copilot', commandProfile: { versionArgs: ['--version'] } } }, schema);
    const updateConfig = vi.fn(async (_namespace, patch) => {
      current = configWithSchema({ copilot: { executable: 'copilot', commandProfile: patch.commandProfile } }, schema);
      return { namespace: 'copilot', effective: current.current.copilot, override: patch, requiresRestart: true };
    });
    openConfigNamespaces('copilot');
    renderSettings({
      getConfig: vi.fn(async () => current), updateConfig,
      getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }] }),
      getCommandCatalog: vi.fn().mockResolvedValue([{ id: 'copilot', label: 'Copilot', category: 'provider', description: 'CLI',
        config: { namespace: 'copilot', keys: ['executable', 'commandProfile.versionArgs'] }, required: [], sources: [] }]),
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'AI & tools' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copilot settings' }));
    fireEvent.click(screen.getByText('Advanced provider settings'));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Executable' }), { target: { value: 'custom-copilot' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'copilot commandprofile' } });
    fireEvent.click(screen.getByRole('button', { name: /Copilot.*Command Profile/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Command Profile' }), { target: { value: '{"versionArgs":["-v"]}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith('copilot', { commandProfile: { versionArgs: ['-v'] } }));
    fireEvent.click(screen.getByRole('tab', { name: 'AI & tools' }));
    const provider = await screen.findByRole('button', { name: 'Copilot settings' });
    if (provider.getAttribute('aria-expanded') === 'false') fireEvent.click(provider);
    fireEvent.click(screen.getByText('Advanced provider settings'));
    expect(await screen.findByRole('textbox', { name: 'Executable' })).toHaveValue('custom-copilot');
  });
  it('explains restart-gated admission limits and provider-gated recovery without changing flags', async () => {
    openConfigNamespaces('processAdmission', 'selfRecovery');
    const current = configWithSchema({
      processAdmission: { maxProcesses: 8 }, selfRecovery: { enabled: true },
    }, {});
    const updateConfig = vi.fn();
    renderSettings({ getConfig: vi.fn().mockResolvedValue(current), updateConfig });
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    await screen.findByText(/Process admission limits apply after restarting/);
    expect(screen.getByText(/current providers do not supply that confirmation/)).toBeInTheDocument();
    expect(updateConfig).not.toHaveBeenCalled();
  });
  it('centralizes eligible CLI command editing in CLI settings with existing validation and persistence', async () => {
    openConfigNamespaces('copilot');
    const current = configWithSchema({
      copilot: { executable: 'copilot', args: ['--interactive'], commandProfile: { usageCommand: '/usage', versionArgs: ['--version'], loginCommand: '/login' } },
      agency: { executable: 'agency' },
      'provider-selection': { providerId: 'copilot' },
    }, {
      copilot: { kind: 'object', fields: { executable: { kind: 'string' }, args: { kind: 'array' }, commandProfile: { kind: 'object', fields: {
        usageCommand: { kind: 'string' }, versionArgs: { kind: 'array' }, loginCommand: { kind: 'string' },
      } } } },
      agency: { kind: 'object', fields: { executable: { kind: 'string' } } },
    });

    const updateConfig = vi.fn().mockResolvedValue({
      namespace: 'copilot', effective: { executable: 'custom-copilot', args: ['--interactive'], commandProfile: { usageCommand: '/accounting', versionArgs: ['-v'], loginCommand: '/auth' } },
      override: { executable: 'custom-copilot' }, requiresRestart: true,
    });
    renderSettings({
      getConfig: vi.fn().mockResolvedValue(current), updateConfig,
      getCommandCatalog: vi.fn().mockResolvedValue([{
        id: 'copilot', label: 'Copilot', category: 'provider', description: 'Configured modes',
        config: { namespace: 'copilot', keys: ['executable', 'args', 'commandProfile.usageCommand', 'commandProfile.versionArgs'] },
        required: ['Session protocol'], sources: ['buildCopilotArgs'],
      }]),
      getProviderBootstrap: vi.fn().mockResolvedValue({
        defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }],
      }),
    });
    fireEvent.click(screen.getByRole('tab', { name: 'AI & tools' }));
    expect(screen.queryByRole('textbox', { name: 'Executable' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Copilot settings' }));
    fireEvent.click(screen.getByText('Advanced provider settings'));
    const executable = await screen.findByRole('textbox', { name: 'Executable' });
    expect(screen.queryByDisplayValue('agency')).toBeNull();
    fireEvent.change(executable, { target: { value: 'custom-copilot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Copilot settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copilot settings' }));
    expect(screen.getByRole('textbox', { name: 'Executable' })).toHaveValue('custom-copilot');
    fireEvent.click(screen.getByRole('button', { name: 'About Executable' }));
    expect(screen.getByRole('dialog', { name: 'Executable setting' })).toHaveTextContent('copilot.executable');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const args = screen.getByRole('textbox', { name: 'Args' });
    fireEvent.change(args, { target: { value: 'not-json' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateConfig).not.toHaveBeenCalled();
    fireEvent.change(args, { target: { value: '["--interactive"]' } });
    expect(screen.queryByRole('textbox', { name: 'Command Profile Login Command' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Command Profile Usage Command' }), { target: { value: '/accounting' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Command Profile Version Args' }), { target: { value: '["-v"]' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith('copilot', {
      executable: 'custom-copilot',
      commandProfile: { usageCommand: '/accounting', versionArgs: ['-v'] },
    }));
    expect(await screen.findByText('Restart required')).toBeTruthy();
  });

  it('puts Git, GitHub and early Node settings in one location without running probes or duplicating editors', async () => {
    openConfigNamespaces('git', 'githubCli', 'desktopRuntime');
    const current = configWithSchema({
      git: { executable: 'git' }, githubCli: { executable: 'gh' }, desktopRuntime: { nodeExecutable: '' },
      other: { enabled: true },
    }, {
      git: { kind: 'object', fields: { executable: { kind: 'string' } } },
      githubCli: { kind: 'object', fields: { executable: { kind: 'string' } } },
      desktopRuntime: { kind: 'object', fields: { nodeExecutable: { kind: 'string' } } },
    });
    const updateConfig = vi.fn().mockResolvedValue({
      namespace: 'git', effective: { executable: 'C:\\my git\\git.exe' }, override: { executable: 'C:\\my git\\git.exe' }, requiresRestart: true,
    });
    const resetConfig = vi.fn().mockResolvedValue({
      namespace: 'githubCli', effective: { executable: 'gh' }, override: {}, requiresRestart: true,
    });
    current.overrides.githubCli = { executable: 'gh' };
    const startMcpAuthentication = vi.fn(), listModels = vi.fn(), inspectMcpServer = vi.fn();
    const client: Partial<ApiClient> = {
      getConfig: vi.fn().mockResolvedValue(current), updateConfig, resetConfig, startMcpAuthentication, listModels, inspectMcpServer,
      getProviderBootstrap: vi.fn().mockResolvedValue({ selectionRequired: true, providers: [] }),
      getCommandCatalog: vi.fn().mockResolvedValue([
        ['git', 'executable'], ['githubCli', 'executable'], ['desktopRuntime', 'nodeExecutable'],
      ].map(([namespace, key]) => ({
        id: namespace, label: namespace, category: 'repository', description: 'One owner',
        config: { namespace, keys: [key] }, required: ['Direct argv'], sources: [namespace],
      }))),
    };
    renderSettings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'AI & tools' }));
    expect(screen.getByRole('tab', { name: 'Tools & CLIs' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('textbox', { name: 'Node Executable' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Other tools & commands' }));
    const gitCard = (await screen.findByRole('button', { name: 'Git' })).closest('.config-module-card') as HTMLElement;
    const ghCard = screen.getByRole('button', { name: /^Github CLI/ }).closest('.config-module-card') as HTMLElement;
    expect(screen.getByRole('textbox', { name: 'Node Executable' })).toBeInTheDocument();
    fireEvent.change(within(gitCard).getByRole('textbox', { name: 'Executable' }), { target: { value: 'C:\\my git\\git.exe' } });
    fireEvent.click(within(gitCard).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateConfig).toHaveBeenCalledWith('git', { executable: 'C:\\my git\\git.exe' }));
    fireEvent.click(within(ghCard).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(resetConfig).toHaveBeenCalledWith('githubCli'));
    expect(screen.getByText('Restart required')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    expect(screen.queryByRole('textbox', { name: 'Executable' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Node Executable' })).toBeNull();
    expect(startMcpAuthentication).not.toHaveBeenCalled();
    expect(listModels).not.toHaveBeenCalled();
    expect(inspectMcpServer).not.toHaveBeenCalled();
  });

  it('deep-links directly into diagnostics and reveals the Worktree list even when previously collapsed', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    window.localStorage.setItem('cw-settings-open:diagnostics-worktrees', 'false');
    const client = { getConfig: vi.fn().mockResolvedValue(config({})), getEnvironmentSummary: vi.fn().mockResolvedValue({}) };
    render(<ApiProvider value={client as unknown as ApiClient}><SettingsView worktreesRequest={1} /></ApiProvider>);
    expect(screen.getByRole('tab', { name: 'System' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: /Review worktrees/ })).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });
  it('mounts manual retained-image management in System and refreshes when reopened', async () => {
    const list = vi.fn().mockResolvedValue({
      status: 'ready', items: [], totalBytes: 0,
      limits: { files: 64, totalBytes: 67108864, fileBytes: 8388608 },
    });
    (window as unknown as { desktop: unknown }).desktop = { attachments: {
      list, remove: vi.fn().mockResolvedValue({ status: 'cancelled' }),
    } };
    openSections('diagnostics-images');
    renderSettings({ getConfig: vi.fn().mockResolvedValue(config({ meta: { mode: 'warm' } })) });
    fireEvent.click(await screen.findByRole('tab', { name: 'System' }));
    expect(await screen.findByRole('region', { name: 'Retained clipboard images' })).toBeInTheDocument();
    expect(await screen.findByText('No retained clipboard images.')).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
    fireEvent.click(screen.getByRole('tab', { name: 'System' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('mounts saved AI operations in the Metasession tab using the active API provider', async () => {
    const listMetaOperations = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
    openSections('metasession-operations');
    renderSettings({
      getConfig: vi.fn().mockResolvedValue(config({ meta: { mode: 'warm' } })),
      listMetaOperations,
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'AI & tools' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Metasession' }));
    expect(await screen.findByRole('region', { name: 'Saved AI operations' })).toBeTruthy();
    expect(await screen.findByText('No saved operations.')).toBeTruthy();
    expect(listMetaOperations).toHaveBeenCalled();
  });

  afterEach(() => {
    delete (window as unknown as { desktop?: unknown }).desktop;
  });
  beforeEach(() => {
    window.localStorage.clear();
  });

  it.each([false, 'reject'] as const)('re-enables restart after an unconfirmed result (%s)', async (failure) => {
    let finish!: (confirmed: boolean) => void;
    const relaunch = vi.fn().mockImplementationOnce(() => failure === 'reject'
      ? Promise.reject(new Error('private backend detail'))
      : Promise.resolve(false))
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    (window as unknown as { desktop: unknown }).desktop = { relaunch };
    const current = config({ meta: { mode: 'warm' } });
    const client: Partial<ApiClient> = {
      getConfig: vi.fn().mockResolvedValue(current),
      updateConfig: vi.fn().mockResolvedValue({
        namespace: 'meta', effective: { mode: 'cool' }, override: { mode: 'cool' }, requiresRestart: true,
      } satisfies ConfigUpdateResult),
    };
    openConfigNamespaces('meta');
    renderSettings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    fireEvent.change(await screen.findByDisplayValue('warm'), { target: { value: 'cool' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, restart' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Restart not confirmed');
    expect(screen.getByRole('button', { name: 'Restart now' })).toBeEnabled();
    expect(screen.queryByText('private backend detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, restart' }));
    expect(screen.getByRole('button', { name: /Restarting/ })).toBeDisabled();
    finish(true);
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps dirty namespaces across unrelated saves, shows conflicts and discards explicitly', async () => {
    const first = config({
      meta: { mode: 'warm' },
      providers: { model: 'gpt-5.5', region: 'east' },
    });
    const second = config({
      meta: { mode: 'cool' },
      providers: { model: 'server-model', region: 'west' },
    });
    const update: ConfigUpdateResult = {
      namespace: 'meta',
      effective: { mode: 'cool' },
      override: { mode: 'cool' },
      requiresRestart: false,
    };
    const client: Partial<ApiClient> = {
      getConfig: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
      updateConfig: vi.fn().mockResolvedValue(update),
      resetConfig: vi.fn(),
      askSettingsAssistant: vi.fn(),
    };

    openConfigNamespaces('meta', 'providers');
    renderSettings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));

    const metaCard = await screen.findByText('Meta');
    const providersCard = await screen.findByText('Providers');

    fireEvent.change(
      within(metaCard.closest('.config-module-card') as HTMLElement).getByDisplayValue(
        'warm',
      ),
      { target: { value: 'cool' } },
    );
    fireEvent.change(
      within(
        providersCard.closest('.config-module-card') as HTMLElement,
      ).getByDisplayValue('gpt-5.5'),
      { target: { value: 'mine' } },
    );

    fireEvent.click(
      within(metaCard.closest('.config-module-card') as HTMLElement).getByRole(
        'button',
        { name: 'Save' },
      ),
    );

    await waitFor(() =>
      expect(client.updateConfig).toHaveBeenCalledWith('meta', { mode: 'cool' }),
    );

    const refreshedProviders = await screen.findByText('Providers');
    const providerCard = refreshedProviders.closest('.config-module-card') as HTMLElement;
    expect(within(providerCard).getByDisplayValue('mine')).toBeInTheDocument();
    expect(within(providerCard).getByDisplayValue('west')).toBeInTheDocument();
    expect(
      within(providerCard).getByText(/Server updates conflict with your unsaved change/i),
    ).toBeInTheDocument();

    fireEvent.click(
      within(providerCard).getByRole('button', {
        name: 'Discard conflicting changes',
      }),
    );
    await waitFor(() =>
      expect(within(providerCard).getByDisplayValue('server-model')).toBeInTheDocument(),
    );
  });

  it('restores an unsaved namespace draft after the view remounts', async () => {
    const client: Partial<ApiClient> = {
      getConfig: vi.fn().mockResolvedValue(
        config({
          meta: { mode: 'warm' },
          providers: { model: 'gpt-5.5', region: 'east' },
        }),
      ),
      updateConfig: vi.fn(),
      resetConfig: vi.fn(),
      askSettingsAssistant: vi.fn(),
    };

    const first = renderSettings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    const providersCard = await screen.findByText('Providers');
    const providersEditor = providersCard.closest('.config-module-card') as HTMLElement;
    if (
      providersEditor
        .querySelector('.config-module-toggle')
        ?.getAttribute('aria-expanded') !== 'true'
    ) {
      fireEvent.click(providersEditor.querySelector('.config-module-toggle') as HTMLElement);
    }
    fireEvent.change(
      within(providersEditor).getByDisplayValue('gpt-5.5'),
      { target: { value: 'claude-opus' } },
    );
    expect(screen.getAllByText('Unsaved changes').length).toBeGreaterThan(0);
    first.unmount();

    renderSettings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    const restoredCard = await screen.findByText('Providers');
    expect(
      within(
        restoredCard.closest('.config-module-card') as HTMLElement,
      ).getByDisplayValue('claude-opus'),
    ).toBeInTheDocument();
  });
});

describe('SettingsView field accessibility', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('binds labels, descriptions, and unique ids for every mounted control type', async () => {
    const payload = configWithSchema(
      {
        meta: {
          enabled: true,
          mode: 'warm',
          region: 'east',
          maxRetries: 2,
          allowedModels: ['gpt-5.5'],
          webhookConfig: { retries: 2 },
          'retry.policy.maxAttempts': 3,
        },
        providers: {
          mode: 'balanced',
        },
      },
      {
        meta: {
          kind: 'object',
          fields: {
            enabled: { kind: 'boolean', description: 'Enable the warm pool.' },
            mode: { kind: 'string', description: 'How warm sessions are managed.' },
            region: {
              kind: 'enum',
              description: 'Choose the default region.',
              options: ['east', 'west'],
            },
            maxRetries: {
              kind: 'number',
              description: 'Maximum retry count.',
              min: 1,
              int: true,
            },
            allowedModels: {
              kind: 'array',
              description: 'Models allowed for this pool.',
            },
            webhookConfig: {
              kind: 'object',
              description: 'Structured webhook settings.',
            },
            'retry.policy.maxAttempts': {
              kind: 'number',
              description: 'Nested retry limit.',
              min: 1,
              int: true,
            },
          },
        },
        providers: {
          kind: 'object',
          fields: {
            mode: { kind: 'string', description: 'Provider selection mode.' },
          },
        },
      },
    );
    const client: Partial<ApiClient> = {
      getConfig: vi.fn().mockResolvedValue(payload),
      updateConfig: vi.fn(),
      resetConfig: vi.fn(),
      askSettingsAssistant: vi.fn(),
    };

    openConfigNamespaces('meta', 'providers');
    const first = renderSettings(client);
    const second = renderSettings(client);
    for (const tab of screen.getAllByRole('tab', { name: 'Advanced' })) {
      fireEvent.click(tab);
    }

    const metaCard = (await screen.findAllByText('Meta'))[0].closest(
      '.config-module-card',
    ) as HTMLElement;
    const enabled = within(metaCard).getByRole('checkbox', { name: 'Enabled' });
    const modeInputs = screen.getAllByRole('textbox', { name: 'Mode' });
    const region = within(metaCard).getByRole('combobox', { name: 'Region' });
    const maxRetries = within(metaCard).getByRole('spinbutton', {
      name: 'Max Retries',
    });
    const allowedModels = within(metaCard).getByRole('textbox', {
      name: 'Allowed Models',
    });
    const webhookConfig = within(metaCard).getByRole('textbox', {
      name: 'Webhook Config',
    });
    const nestedLimit = within(metaCard).getByRole('spinbutton', {
      name: 'Retry Policy Max Attempts',
    });

    expect(enabled).toHaveAccessibleName('Enabled');
    expect(enabled).toHaveAccessibleDescription('Enable the warm pool.');
    expect(region).toHaveAccessibleDescription('Choose the default region.');
    expect(maxRetries).toHaveAccessibleDescription('Maximum retry count.');
    expect(allowedModels).toHaveAccessibleDescription('Models allowed for this pool.');
    expect(webhookConfig).toHaveAccessibleDescription('Structured webhook settings.');
    expect(nestedLimit).toHaveAccessibleDescription('Nested retry limit.');
    expect(modeInputs).toHaveLength(4);

    const ids = [
      enabled.id,
      region.id,
      maxRetries.id,
      allowedModels.id,
      webhookConfig.id,
      nestedLimit.id,
      ...modeInputs.map((input) => input.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(maxRetries.id).toContain('meta-maxretries');
    expect(nestedLimit.id).toContain('meta-retry-policy-maxattempts');
    expect(modeInputs.some((input) => input.id.includes('providers-mode'))).toBe(true);

    first.unmount();
    second.unmount();
  });

  it('associates inline validation errors with the offending field without breaking save flow', async () => {
    const payload = configWithSchema(
      {
        meta: {
          maxRetries: 2,
          webhookConfig: { retries: 2 },
        },
      },
      {
        meta: {
          kind: 'object',
          fields: {
            maxRetries: {
              kind: 'number',
              description: 'Maximum retry count.',
              min: 1,
              int: true,
            },
            webhookConfig: {
              kind: 'object',
              description: 'Structured webhook settings.',
            },
          },
        },
      },
    );
    const client: Partial<ApiClient> = {
      getConfig: vi.fn().mockResolvedValue(payload),
      updateConfig: vi.fn(),
      resetConfig: vi.fn(),
      askSettingsAssistant: vi.fn(),
    };

    openConfigNamespaces('meta');
    renderSettings(client);
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));

    const metaCard = (await screen.findByText('Meta')).closest(
      '.config-module-card',
    ) as HTMLElement;
    const retries = within(metaCard).getByRole('spinbutton', {
      name: 'Max Retries',
    });
    fireEvent.change(retries, { target: { value: '0' } });

    const fieldError = within(metaCard).getByText('Must be at least 1.');
    expect(retries).toHaveAttribute('aria-invalid', 'true');
    expect(retries.getAttribute('aria-describedby')).toContain(fieldError.id);

    fireEvent.click(within(metaCard).getByRole('button', { name: 'Save' }));
    expect(client.updateConfig).not.toHaveBeenCalled();
    expect(within(metaCard).getByRole('alert')).toHaveTextContent(
      'Fix the highlighted setting values before saving.',
    );

    const jsonField = within(metaCard).getByRole('textbox', {
      name: 'Webhook Config',
    });
    fireEvent.change(jsonField, { target: { value: '{bad json' } });
    const jsonError = within(metaCard).getByText(/Unexpected token|Expected property name/i);
    expect(jsonField).toHaveAttribute('aria-invalid', 'true');
    expect(jsonField.getAttribute('aria-describedby')).toContain(jsonError.id);
  });
});

describe('SettingsView editing, assistant and navigation details', () => {
  const ready = { defaultProvider: 'copilot', providers: [{ id: 'copilot', installed: true, automation: { supported: true, reason: null } }] };
  const blocked = { defaultProvider: 'copilot', providers: [{ id: 'copilot', installed: true, automation: { supported: false, reason: 'Blocked.' } }] };
  const offline = () => vi.fn().mockRejectedValue(new Error('offline'));

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    delete (window as unknown as { desktop?: unknown }).desktop;
    vi.unstubAllGlobals();
  });

  function editingConfig(): ConfigResponse {
    return {
      namespaces: ['meta', 'providers', 'ghost'],
      defaults: {},
      schema: {
        meta: { kind: 'object', fields: {
          enabled: { kind: 'boolean' }, region: { kind: 'enum', options: ['east', 'west'] }, tier: { kind: 'enum' },
          notes: { kind: 'string' }, '!!!': { kind: 'string' }, retry: { kind: 'number' }, 'retry.max': { kind: 'number' },
        } },
        providers: { kind: 'object', fields: { model: { kind: 'string' } } },
      },
      current: {
        meta: { enabled: true, region: 'east', tier: 'x', notes: 'line one\nline two', '!!!': 'odd', retry: 1, 'retry.max': 2 },
        providers: { model: 'm' },
      },
      overrides: { meta: { region: 'east' } },
    };
  }

  function renderReady(client: Partial<ApiClient>, bootstrap: unknown = ready) {
    return render(
      <ApiProvider value={{ getCommandCatalog: vi.fn().mockResolvedValue([]), getProviderBootstrap: vi.fn().mockResolvedValue(bootstrap), ...client } as ApiClient}>
        <AutomationReadinessProvider><SettingsView /></AutomationReadinessProvider>
      </ApiProvider>,
    );
  }

  it('edits checkbox, select and multiline fields and reports patch, save and reset failures', async () => {
    const updateConfig = vi.fn().mockRejectedValueOnce('nope').mockRejectedValueOnce(new Error('Disk full'));
    const resetConfig = vi.fn().mockRejectedValue(new Error('Reset refused'));
    openConfigNamespaces('meta', 'providers', 'ghost');
    renderSettings({ getConfig: vi.fn().mockResolvedValue(editingConfig()), updateConfig, resetConfig });
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    const card = (await screen.findByText('Meta')).closest('.config-module-card') as HTMLElement;
    const meta = within(card);
    fireEvent.click(meta.getByRole('checkbox', { name: 'Enabled' }));
    expect(meta.getByRole('checkbox', { name: 'Enabled' })).not.toBeChecked();
    fireEvent.change(meta.getByRole('combobox', { name: 'Region' }), { target: { value: 'west' } });
    expect(meta.getByRole('combobox', { name: 'Region' })).toHaveValue('west');
    expect(meta.getByRole('combobox', { name: 'Tier' }).querySelectorAll('option')).toHaveLength(0);
    expect(meta.getByRole('textbox', { name: 'Notes' })).toHaveAttribute('rows', '4');
    expect(card.querySelector('[id*="meta-field"]')).not.toBeNull();
    fireEvent.change(meta.getByRole('spinbutton', { name: 'Retry' }), { target: { value: '3' } });
    fireEvent.change(meta.getByRole('spinbutton', { name: 'Retry Max' }), { target: { value: '4' } });
    fireEvent.click(meta.getByRole('button', { name: 'Save' }));
    expect(await meta.findByRole('alert')).toBeInTheDocument();
    expect(updateConfig).not.toHaveBeenCalled();
    fireEvent.change(meta.getByRole('spinbutton', { name: 'Retry Max' }), { target: { value: '2' } });
    fireEvent.click(meta.getByRole('button', { name: 'Save' }));
    expect(await meta.findByText('nope')).toBeInTheDocument();
    fireEvent.click(meta.getByRole('button', { name: 'Save' }));
    expect(await meta.findByText('Disk full')).toBeInTheDocument();
    fireEvent.click(meta.getByRole('button', { name: 'Reset' }));
    expect(await meta.findByText('Reset refused')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Filter settings…'), { target: { value: 'region' } });
    expect(screen.queryByText('Providers')).toBeNull();
    expect(screen.getByText('Meta')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /^Other/ }));
    expect(screen.getByRole('tab', { name: /^Other/ })).toHaveClass('is-active');
    expect(screen.queryByText('Meta')).toBeNull();
  });

  it('flags several conflicting unsaved changes together', async () => {
    const first = config({ meta: { mode: 'warm' }, providers: { model: 'a', region: 'east' } });
    const second = config({ meta: { mode: 'cool' }, providers: { model: 'b', region: 'west' } });
    openConfigNamespaces('providers', 'meta');
    renderSettings({
      getConfig: vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
      updateConfig: vi.fn().mockResolvedValue({ namespace: 'meta', effective: { mode: 'cool' }, override: { mode: 'cool' }, requiresRestart: false }),
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    const metaCard = within((await screen.findByText('Meta')).closest('.config-module-card') as HTMLElement);
    const card = within(screen.getByText('Providers').closest('.config-module-card') as HTMLElement);
    fireEvent.change(card.getByDisplayValue('a'), { target: { value: 'mine' } });
    fireEvent.change(card.getByDisplayValue('east'), { target: { value: 'north' } });
    fireEvent.change(metaCard.getByDisplayValue('warm'), { target: { value: 'cool' } });
    fireEvent.click(metaCard.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/conflict with your unsaved changes in Model, Region/)).toBeInTheDocument();
  });
  it('asks the settings assistant, retries after configuring a model and explains single settings', async () => {
    class FakeEventSource {
      static last: FakeEventSource;
      onmessage: ((event: MessageEvent<string>) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public url: string) { FakeEventSource.last = this; }
      close() {}
    }
    vi.stubGlobal('EventSource', FakeEventSource);
    let answer!: (value: { answer: string }) => void;
    const askSettingsAssistant = vi.fn()
      .mockRejectedValueOnce(new Error('no model'))
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
      .mockResolvedValue({ answer: 'Keep warm.' });
    openConfigNamespaces('meta');
    renderReady({ getConfig: vi.fn().mockResolvedValue(config({ meta: { mode: 'warm' } })), askSettingsAssistant });
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    fireEvent.click(await screen.findByRole('button', { name: '✨ Ask AI' }));
    const input = screen.getByPlaceholderText('Ask about the Meta settings…');
    fireEvent.submit(input.closest('form')!);
    expect(askSettingsAssistant).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'What is mode?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/assistant is unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Configure a model' }));
    act(() => FakeEventSource.last.onmessage!({ data: JSON.stringify({ kind: 'done', healed: true }) } as MessageEvent<string>));
    expect(await screen.findByText(/Consulting the model/)).toBeInTheDocument();
    await act(async () => answer({ answer: 'Use warm.' }));
    expect(screen.getByText('Use warm.')).toBeInTheDocument();
    expect(askSettingsAssistant).toHaveBeenLastCalledWith({ namespace: 'meta', key: undefined, question: 'What is mode?' });
    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
    await waitFor(() => expect(askSettingsAssistant).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'mode' })));
    expect(await screen.findByText('Keep warm.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '✨ Ask AI' }));
    expect(screen.queryByPlaceholderText('Ask about the Meta settings…')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'meta mode' } });
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    fireEvent.click(screen.getByRole('button', { name: 'About Mode' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI about this setting' }));
    await waitFor(() => expect(askSettingsAssistant).toHaveBeenCalledTimes(4));
  });

  it('hides the assistant while automation is blocked', async () => {
    openConfigNamespaces('meta');
    renderReady({ getConfig: vi.fn().mockResolvedValue(config({ meta: { mode: 'warm' } })), askSettingsAssistant: vi.fn() }, blocked);
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    await screen.findByText('Meta');
    expect(screen.queryByRole('button', { name: '✨ Ask AI' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Explain' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'meta mode' } });
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    fireEvent.click(screen.getByRole('button', { name: 'About Mode' }));
    expect(screen.getByRole('button', { name: 'Ask AI about this setting' })).toBeDisabled();
  });

  it('opens every settings destination from search, scrolling to it, and ignores unmappable results', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const data = config({ meta: { mode: 'warm' } });
    data.schema = { ...data.schema, 'a.b': { kind: 'object', fields: { c: { kind: 'string' } } } };
    renderSettings({
      getConfig: vi.fn().mockResolvedValue(data), getIdeCapabilities: offline(), getStartupAnswers: offline(),
      getBackgroundJobs: offline(), listMetaOperations: offline(), listTextAttachments: offline(),
    } as Partial<ApiClient>);
    const search = await screen.findByRole('searchbox', { name: 'Find a setting' });
    await screen.findByRole('tab', { name: 'Search' });
    for (const [term, result, tab] of [
      ['theme', /^Theme, fonts & motion/, 'Appearance'], ['theme', /^Theme, fonts & motion/, 'Appearance'],
      ['slash', /^Prompts & commands/, 'Prompts & Commands'], ['warm workers', /^Metasession capacity/, 'Metasession'],
      ['approval hooks', /^Console permissions/, 'Console control'], ['global shared', /^Workspace knowledge/, 'Workspace'],
      ['outbound', /^Network & credentials/, 'Privacy & network'], ['maintenance', /^Background jobs/, 'Background jobs'],
      ['crashes', /^Health, updates & diagnostics/, 'Health & updates'], ['quiet hours', /^Notifications/, 'Notifications'],
    ] as const) {
      fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
      fireEvent.change(search, { target: { value: term } });
      fireEvent.click(screen.getByRole('button', { name: result }));
      expect(screen.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    }
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    fireEvent.change(search, { target: { value: 'a.b.c' } });
    fireEvent.click(screen.getByRole('button', { name: /A\.b|A B/ }));
    expect(screen.getByRole('tab', { name: 'Search' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'AI & tools' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Console control' }));
    expect(screen.getByRole('tab', { name: 'Console control' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Privacy & network' }));
    expect(screen.getByRole('tab', { name: 'Privacy & network' })).toHaveAttribute('aria-selected', 'true');
  });

  it('offers documentation, the log folder and Advanced settings from System', async () => {
    const openDocs = vi.fn();
    const revealFile = vi.fn();
    (window as unknown as { desktop: unknown }).desktop = { getVersion: vi.fn().mockResolvedValue('1.2.3'), openDocs, revealFile };
    openSections('diagnostics-logs');
    renderSettings({ getConfig: vi.fn().mockResolvedValue(config({ logging: { directory: 'C:/logs', level: 'debug' } })), listTextAttachments: offline() } as Partial<ApiClient>);
    fireEvent.click(await screen.findByRole('tab', { name: 'System' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open documentation' }));
    expect(openDocs).toHaveBeenCalledOnce();
    fireEvent.click(await screen.findByRole('button', { name: 'Open logs folder' }));
    expect(revealFile).toHaveBeenCalledWith('C:/logs');
    expect(screen.getByText('debug')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Advanced settings' }));
    expect(screen.getByRole('tab', { name: 'Advanced' })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps working when a restart is declined', async () => {
    const relaunch = vi.fn();
    (window as unknown as { desktop: unknown }).desktop = { relaunch };
    openConfigNamespaces('meta');
    renderSettings({
      getConfig: vi.fn().mockResolvedValue(config({ meta: { mode: 'warm' } })),
      updateConfig: vi.fn().mockResolvedValue({ namespace: 'meta', effective: { mode: 'cool' }, override: { mode: 'cool' }, requiresRestart: true }),
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    fireEvent.change(await screen.findByDisplayValue('warm'), { target: { value: 'cool' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep working' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Yes, restart' })).toBeNull());
    expect(relaunch).not.toHaveBeenCalled();
  });

  it.each([new Error('config offline'), null])('reports a configuration load failure (%s) and an empty configuration', async (failure) => {
    renderSettings({ getConfig: vi.fn().mockRejectedValue(failure) });
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    cleanup();
    renderSettings({ getConfig: vi.fn().mockResolvedValue(config({})) });
    fireEvent.click(await screen.findByRole('tab', { name: 'Advanced' }));
    expect(await screen.findByText('No settings to show.')).toBeInTheDocument();
  });

  it('follows capacity and prompt deep links and keeps tab indicators sized', async () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', vi.fn(() => ({ observe, disconnect, unobserve: vi.fn() })));
    const view = render(<ApiProvider value={{ getCommandCatalog: vi.fn().mockResolvedValue([]), getConfig: vi.fn().mockResolvedValue(config({})) } as unknown as ApiClient}>
      <SettingsView capacityRequest={1} />
    </ApiProvider>);
    expect(screen.getByRole('tab', { name: 'Metasession' })).toHaveAttribute('aria-selected', 'true');
    expect(observe).toHaveBeenCalled();
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_PROMPT_SETTINGS_EVENT, { detail: { anchorId: 'prompt-entry-x' } })); });
    expect(screen.getByRole('tab', { name: 'Prompts & Commands' })).toHaveAttribute('aria-selected', 'true');
    await act(async () => { window.dispatchEvent(new Event(OPEN_PROMPT_SETTINGS_EVENT)); await new Promise((resolve) => requestAnimationFrame(resolve)); });
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it('shows saved configuration and tool snapshots while refreshing after navigation', async () => {
    const pending = () => new Promise<never>(() => {});
    const api = {
      getConfig: vi.fn().mockResolvedValueOnce(config({ meta: { mode: 'warm' } })).mockImplementation(pending),
      getCommandCatalog: vi.fn().mockResolvedValueOnce([]).mockImplementation(pending),
      getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'copilot', selectionRequired: false, providers: [{ id: 'copilot', installed: true }] }),
    } as unknown as ApiClient;
    const tree = (show: boolean) => <ApiProvider value={api}><PageCacheProvider scope={api}>{show && <SettingsView />}</PageCacheProvider></ApiProvider>;
    const view = render(tree(true));
    await waitFor(() => expect(api.getCommandCatalog).toHaveBeenCalledTimes(1));
    await act(async () => {});
    view.rerender(tree(false));
    view.rerender(tree(true));
    fireEvent.click(screen.getByRole('tab', { name: 'AI & tools' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copilot settings' }));
    expect(screen.queryByText('Advanced provider settings')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Other tools & commands' }));
    expect(screen.getByRole('status', { name: 'Refreshing tool inventory; showing saved snapshot' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Refreshing configuration; showing saved snapshot' })).toBeInTheDocument();
  });

  it('shows a loader while the tool inventory first loads', async () => {
    renderSettings({
      getConfig: vi.fn().mockResolvedValue(config({})),
      getCommandCatalog: vi.fn(() => new Promise<never>(() => {})),
      getProviderBootstrap: vi.fn().mockResolvedValue({ defaultProvider: 'copilot', selectionRequired: false, providers: [] }),
    });
    fireEvent.click(await screen.findByRole('tab', { name: 'AI & tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Other tools & commands' }));
    expect(await screen.findByText(/Loading tool inventory/)).toBeInTheDocument();
  });
});
describe('SettingsView search editor drafts and startup links', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => { delete (window as unknown as { desktop?: unknown }).desktop; });

  const nativeSchema: Record<string, FieldMeta> = { copilot: { kind: 'object', fields: {
    executable: { kind: 'string' }, commandProfile: { kind: 'object', fields: { versionArgs: { kind: 'array' } } },
  } } };
  const catalog = vi.fn().mockResolvedValue([{ id: 'copilot', label: 'Copilot', category: 'provider', description: 'CLI',
    config: { namespace: 'copilot', keys: ['executable'] }, required: [], sources: [] }]);

  it('seeds fields missing from a saved search draft and explains uninitialized native settings', async () => {
    window.localStorage.setItem('cw-settings-search-drafts', JSON.stringify({ copilot: { values: {}, baseValues: {}, conflicts: [] } }));
    renderSettings({
      getConfig: vi.fn().mockResolvedValue(configWithSchema({ copilot: { executable: 'copilot', commandProfile: { versionArgs: ['-v'] } } }, nativeSchema)),
      getCommandCatalog: catalog,
    });
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'copilot command' } });
    fireEvent.click(screen.getByRole('button', { name: /Copilot.*Command Profile/ }));
    expect(((await screen.findByRole('textbox', { name: 'Command Profile' })) as HTMLTextAreaElement).value).toContain('-v');
    cleanup();

    const empty = configWithSchema({}, nativeSchema);
    empty.namespaces = ['copilot'];
    renderSettings({ getConfig: vi.fn().mockResolvedValue(empty), getCommandCatalog: catalog });
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a setting' }), { target: { value: 'copilot command' } });
    fireEvent.click(screen.getByRole('button', { name: /Copilot.*Command Profile/ }));
    expect(screen.getByRole('note')).toHaveTextContent('not currently initialized');
  });

  it('discards a conflicting draft from the selected-setting editor', async () => {
    const first = config({ meta: { mode: 'warm' }, providers: { model: 'a', region: 'east' } });
    const second = config({ meta: { mode: 'cool' }, providers: { model: 'b', region: 'east' } });
    openConfigNamespaces('providers');
    renderSettings({
      getConfig: vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
      updateConfig: vi.fn().mockResolvedValue({ namespace: 'providers', effective: { model: 'b' }, override: { model: 'b' }, requiresRestart: false }),
    });
    const search = await screen.findByRole('searchbox', { name: 'Find a setting' });
    fireEvent.change(search, { target: { value: 'meta mode' } });
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Mode' }), { target: { value: 'mine' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
    const providers = within((await screen.findByText('Providers')).closest('.config-module-card') as HTMLElement);
    fireEvent.change(providers.getByDisplayValue('a'), { target: { value: 'b' } });
    fireEvent.click(providers.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(providers.getByDisplayValue('b')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: 'Search' }));
    fireEvent.click(screen.getByRole('button', { name: /Meta.*Mode/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard conflicting changes' }));
    expect(await screen.findByDisplayValue('cool')).toBeInTheDocument();
  });

  it('opens a prompt stashed by another view and ignores a failing version bridge', async () => {
    (window as unknown as { desktop: unknown }).desktop = { getVersion: vi.fn().mockRejectedValue(new Error('no version')) };
    openPromptSettings('prompt-entry-featureTasks-promptTemplate');
    renderSettings({ getConfig: vi.fn().mockResolvedValue(config({})) });
    expect(await screen.findByRole('tab', { name: 'Prompts & Commands' })).toHaveAttribute('aria-selected', 'true');
  });
});