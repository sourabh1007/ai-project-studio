import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import type { Repository } from '../../lib/types.js';
import { RepoPicker } from './repo-picker.js';
import { clearToasts, getToasts } from '../../lib/toasts.js';

vi.mock('../github/github-signin.js', () => ({
  GithubSignInModal: ({ onClose, onAuthenticated }: { onClose: () => void; onAuthenticated: () => void }) => (
    <div role="dialog" aria-label="GitHub sign-in">
      <button type="button" onClick={onClose}>Dismiss sign-in</button>
      <button type="button" onClick={onAuthenticated}>Finish sign-in</button>
    </div>
  ),
}));
afterEach(() => {
  clearToasts();
  delete (globalThis as { desktop?: unknown }).desktop;
  window.localStorage.clear();
});

describe('RepoPicker context add flow', () => {
  it('lists only signed-in organizations and loads/searches their project/repository names on selection', async () => {
    window.localStorage.setItem('azureDevOpsConnections', JSON.stringify(['contoso', 'fabrikam', 'signed-out']));
    const listAzureRepos = vi.fn(async (org: string) => org === 'contoso' ? [
      { provider: 'azure-devops', name: 'Billing/payments', remoteUrl: 'https://dev.azure.com/contoso/Billing/_git/payments' },
      { provider: 'azure-devops', name: 'Billing/reconcile', remoteUrl: 'https://dev.azure.com/contoso/Billing/_git/reconcile' },
      { provider: 'azure-devops', name: 'Platform/kernel', remoteUrl: 'https://dev.azure.com/contoso/Platform/_git/kernel' },
    ] : [{ provider: 'azure-devops', name: 'Inventory/catalog', remoteUrl: 'https://dev.azure.com/fabrikam/Inventory/_git/catalog' }]);
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos,
      getAzureStatus: vi.fn(async (org: string) => ({ authenticated: org !== 'signed-out', account: 'same-account' })),
      azureSignIn: vi.fn(),
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    const selector = screen.getByRole('combobox', { name: 'Signed-in organization' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh organizations' })).toBeEnabled());
    expect(within(selector).getAllByRole('option').map((option) => option.textContent)).toEqual(['Select an organization', 'contoso', 'fabrikam']);
    fireEvent.change(selector, { target: { value: 'contoso' } });
    await screen.findByRole('button', { name: 'Billing/payments' });
    expect(listAzureRepos).toHaveBeenLastCalledWith('contoso');
    const search = screen.getByRole('searchbox', { name: 'Search repositories' });
    expect(search).toHaveAttribute('placeholder', 'Search project or repository names');
    fireEvent.change(search, { target: { value: 'BILLING' } });
    expect(screen.getByRole('button', { name: 'Billing/reconcile' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Platform/kernel' })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'kernel' } });
    expect(screen.getByRole('button', { name: 'Platform/kernel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Billing/payments' })).not.toBeInTheDocument();
    fireEvent.change(selector, { target: { value: 'fabrikam' } });
    await screen.findByRole('button', { name: 'Inventory/catalog' });
    expect(screen.getByRole('searchbox', { name: 'Search repositories' })).toHaveValue('');
    expect(listAzureRepos).toHaveBeenLastCalledWith('fabrikam');
    expect(screen.queryByRole('button', { name: 'Platform/kernel' })).not.toBeInTheDocument();
    expect(window.localStorage.getItem('azureDevOpsOrg')).toBe('fabrikam');
    expect(client.azureSignIn).not.toHaveBeenCalled();
  });
  it('hides the loaded organization repositories while another organization is typed but not loaded', async () => {
    window.localStorage.setItem('azureDevOpsOrg', 'armmanifest');
    const listAzureRepos = vi.fn(async (org: string) => [{ provider: 'azure-devops', name: 'One/Manifest',
      remoteUrl: `https://dev.azure.com/${org}/One/_git/Manifest` }]);
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos,
      getAzureStatus: vi.fn().mockResolvedValue({ authenticated: true }), azureSignIn: vi.fn(),
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    await screen.findByRole('button', { name: 'One/Manifest' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Azure DevOps organization' }), { target: { value: 'msazure' } });
    expect(screen.queryByRole('button', { name: 'One/Manifest' })).not.toBeInTheDocument();
    expect(screen.getByText('Press Load to list repositories in msazure.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(await screen.findByRole('button', { name: 'One/Manifest' }));
    expect(screen.getByText(/Clone https:\/\/dev\.azure\.com\/msazure\/One\/_git\/Manifest/)).toBeInTheDocument();
  });
  it('ignores a previous organization response after the user switches organizations', async () => {    window.localStorage.setItem('azureDevOpsConnections', JSON.stringify(['contoso', 'fabrikam']));
    let finish!: (value: unknown[]) => void;
    const listAzureRepos = vi.fn((org: string) => org === 'contoso' ? new Promise<unknown[]>((resolve) => { finish = resolve; })
      : Promise.resolve([{ provider: 'azure-devops', name: 'Inventory/current', remoteUrl: 'https://dev.azure.com/fabrikam/Inventory/_git/current' }]));
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos,
      getAzureStatus: vi.fn().mockResolvedValue({ authenticated: true }),
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh organizations' })).toBeEnabled());
    const selector = screen.getByRole('combobox', { name: 'Signed-in organization' });
    fireEvent.change(selector, { target: { value: 'contoso' } });
    await waitFor(() => expect(listAzureRepos).toHaveBeenCalledWith('contoso'));
    fireEvent.change(selector, { target: { value: 'fabrikam' } });
    await screen.findByRole('button', { name: 'Inventory/current' });
    await act(async () => finish([{ provider: 'azure-devops', name: 'Billing/stale', remoteUrl: 'https://dev.azure.com/contoso/Billing/_git/stale' }]));
    expect(screen.getByRole('button', { name: 'Inventory/current' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Billing/stale' })).not.toBeInTheDocument();
  });
  it('retains a last-confirmed signed-in organization on unavailable checks, without forcing a sign-in', async () => {
    window.localStorage.setItem('azureDevOpsConnections', '["contoso"]');
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos: vi.fn().mockResolvedValue([]),
      getAzureStatus: vi.fn().mockResolvedValueOnce({ authenticated: true }).mockRejectedValue(new Error('Credential helper busy')),
      azureSignIn: vi.fn(),
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    await screen.findByRole('option', { name: 'contoso' });
    const refresh = screen.getByRole('button', { name: 'Refresh organizations' });
    await waitFor(() => expect(refresh).toBeEnabled());
    fireEvent.click(refresh);
    await screen.findByText('Some organization checks are unavailable. Retry to refresh the signed-in list.');
    expect(screen.getByRole('option', { name: 'contoso' })).toBeInTheDocument();
    expect(client.azureSignIn).not.toHaveBeenCalled();
  });
  it('starts the clone in the background, closes at once and remembers the folder for the next clone', async () => {
    const remote = { provider: 'github', name: 'acme/app', remoteUrl: 'https://github.com/acme/app', defaultBranch: 'main' };
    const job = { id: 'job-1', name: 'acme/app', remoteUrl: remote.remoteUrl, localPath: 'C:\\repos\\app',
      status: 'cloning', startedAt: 'now', finishedAt: null, error: null, repository: null };
    const startRepoClone = vi.fn().mockRejectedValueOnce(new ApiError(400, 'Target path already exists: C:\\repos\\app'))
      .mockResolvedValue(job);
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([remote]), startRepoClone, addRepo: vi.fn(),
      getRepoCloneJob: vi.fn().mockResolvedValue(job),
    } as unknown as ApiClient;
    const onClose = vi.fn();
    const view = render(<ApiProvider value={client}><RepoPicker onClose={onClose} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/i }));
    expect(screen.getByLabelText('New folder path')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('New folder path'), { target: { value: 'C:\\repos\\app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clone in background' }));
    expect(await screen.findByText('Target path already exists: C:\\repos\\app')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clone in background' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(startRepoClone).toHaveBeenLastCalledWith({
      provider: 'github', remoteUrl: remote.remoteUrl, name: 'acme/app', defaultBranch: 'main', localPath: 'C:\\repos\\app',
    });
    expect(client.addRepo).not.toHaveBeenCalled();
    expect(getToasts().at(-1)).toMatchObject({ kind: 'info', title: 'Cloning acme/app…', durationMs: null });
    expect(window.localStorage.getItem('studio.cloneParentFolder')).toBe('C:\\repos');
    view.unmount();
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/i }));
    expect(screen.getByLabelText('New folder path')).toHaveValue('C:\\repos\\app');
    fireEvent.click(screen.getByRole('radio', { name: /Use existing checkout/ }));
    expect(screen.getByLabelText('Existing checkout path')).toHaveValue('');
    fireEvent.click(screen.getByRole('radio', { name: /Clone to folder/ }));
    expect(screen.getByLabelText('New folder path')).toHaveValue('C:\\repos\\app');
  });

  it('adds an existing checkout directly and confirms it', async () => {
    const added: Repository = {
      id: 'r1', provider: 'github', remoteUrl: 'https://github.com/acme/app', name: 'acme/app',
      localPath: 'C:\\repos\\app', defaultBranch: 'main', createdAt: '2025-01-01T00:00:00Z',
    };
    const addRepo = vi.fn().mockResolvedValue(added);
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([{ provider: 'github', name: 'acme/app', remoteUrl: added.remoteUrl, defaultBranch: 'main' }]),
      addRepo,
    } as unknown as ApiClient;
    const onAdded = vi.fn();
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={onAdded} /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/i }));
    fireEvent.click(screen.getByRole('radio', { name: /Use existing checkout/ }));
    fireEvent.change(screen.getByLabelText('Existing checkout path'), { target: { value: 'C:\\repos\\app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(added));
    expect(addRepo).toHaveBeenCalledWith(expect.objectContaining({ mode: 'existing', localPath: 'C:\\repos\\app' }));
    expect(getToasts().at(-1)).toMatchObject({ kind: 'success', title: 'Repository added' });
  });
  it('browses for a clone parent folder and appends the repo leaf name', async () => {
    const chooseDirectory = vi.fn().mockResolvedValue('C:\\repos');
    (globalThis as { desktop?: unknown }).desktop = { chooseDirectory };
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([
        { provider: 'github', name: 'acme/app', remoteUrl: 'https://github.com/acme/app' },
      ]),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));

    await waitFor(() =>
      expect(
        (screen.getByLabelText('New folder path') as HTMLInputElement).value,
      ).toBe('C:\\repos\\app'),
    );
    expect(chooseDirectory).toHaveBeenCalledTimes(1);
  });

  it('browses for an existing checkout folder and uses it as-is', async () => {
    const chooseDirectory = vi.fn().mockResolvedValue('D:\\work\\app');
    (globalThis as { desktop?: unknown }).desktop = { chooseDirectory };
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([
        { provider: 'github', name: 'acme/app', remoteUrl: 'https://github.com/acme/app' },
      ]),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/i }));
    fireEvent.click(screen.getByRole('radio', { name: /use existing checkout/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));

    await waitFor(() =>
      expect(
        (screen.getByLabelText('Existing checkout path') as HTMLInputElement).value,
      ).toBe('D:\\work\\app'),
    );
  });

  it('hides the browse button when no desktop shell is present', async () => {
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([
        { provider: 'github', name: 'acme/app', remoteUrl: 'https://github.com/acme/app' },
      ]),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/i }));
    expect(screen.queryByRole('button', { name: 'Browse…' })).toBeNull();
  });

  it('filters the repository list by the search box', async () => {
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([
        { provider: 'github', name: 'acme/app', remoteUrl: 'https://github.com/acme/app' },
        { provider: 'github', name: 'acme/tools', remoteUrl: 'https://github.com/acme/tools' },
      ]),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    await screen.findByRole('button', { name: /acme\/app/i });
    expect(screen.getByRole('button', { name: /acme\/tools/i })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search repositories'), {
      target: { value: 'tools' },
    });

    expect(screen.queryByRole('button', { name: /acme\/app/i })).toBeNull();
    expect(screen.getByRole('button', { name: /acme\/tools/i })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search repositories'), {
      target: { value: 'nomatch' },
    });
    expect(screen.getByText('No repositories match your search.')).toBeTruthy();
  });

  it('loads Azure DevOps repositories when the org input is a full URL', async () => {
    const listAzureRepos = vi.fn().mockResolvedValue([
      {
        provider: 'azure-devops',
        name: 'CosmosDB/CosmosDB',
        remoteUrl: 'https://dev.azure.com/msdata/CosmosDB/_git/CosmosDB',
      },
      {
        provider: 'azure-devops',
        name: 'CosmosDB/Other',
        remoteUrl: 'https://dev.azure.com/msdata/CosmosDB/_git/Other',
      },
    ]);
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listAzureRepos,
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), {
      target: {
        value: ' https://dev.azure.com/msdata/CosmosDB/_git/CosmosDB/ ',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    await waitFor(() => expect(listAzureRepos).toHaveBeenCalledWith('https://dev.azure.com/msdata/CosmosDB/_git/CosmosDB/'));
    expect(
      (screen.getByLabelText('Azure DevOps organization') as HTMLInputElement)
        .value,
    ).toBe('https://dev.azure.com/msdata/CosmosDB/_git/CosmosDB/');
    expect((screen.getByLabelText('Search repositories') as HTMLInputElement).value).toBe(
      'CosmosDB/CosmosDB',
    );
    expect(
      screen.getByRole('button', { name: /CosmosDB\/CosmosDB/i }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /CosmosDB\/Other/i })).toBeNull();
  });

  it('shows an actionable Azure empty state when no org is entered', async () => {
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listAzureRepos: vi.fn().mockResolvedValue([]),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));

    expect(
      await screen.findByText('Enter an organization to list repositories.'),
    ).toBeTruthy();
    expect(client.listAzureRepos).not.toHaveBeenCalled();
  });

  it.each([
    { location: 'https://msazure.visualstudio.com/Liftr/_git/Liftr.Nginx', org: 'msazure', project: 'Liftr', name: 'Liftr.Nginx' },
    { location: 'https://dev.azure.com/fabrikam/Platform/_git/inventory', org: 'fabrikam', project: 'Platform', name: 'inventory' },
    { location: 'https://contoso.visualstudio.com/DefaultCollection/Team%20Project/_git/my%20repo', org: 'contoso', project: 'Team Project', name: 'my repo' },
  ])('retains $org repository scope through sign-in and retry', async ({ location, org, project, name }) => {
    const repo = { provider: 'azure-devops', name: `${project}/${name}`, remoteUrl: location };
    const listAzureRepos = vi.fn()
      .mockRejectedValueOnce(new ApiError(401, `Studio sign-in is required for ${org}.`))
      .mockResolvedValue([repo]);
    const azureSignIn = vi.fn().mockResolvedValue({ authenticated: true });
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos, azureSignIn,
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), { target: { value: location } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(await screen.findByText(`Studio sign-in is required for ${org}.`)).toBeInTheDocument();
    expect(screen.getByText(`Organization: ${org} / Project: ${project} / Repository: ${name}. Use the organization, not the project name, or paste the full repository URL.`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Azure DevOps' }));
    await screen.findByRole('button', { name: new RegExp(`${project}/${name}`) });
    expect(azureSignIn).toHaveBeenCalledWith(org);
    expect(JSON.parse(window.localStorage.getItem('azureDevOpsConnections')!)).toContain(org);
    expect(listAzureRepos.mock.calls.every(([target]) => target === location)).toBe(true);
    const calls = listAzureRepos.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await waitFor(() => expect(listAzureRepos).toHaveBeenCalledTimes(calls + 1));
    expect(window.localStorage.getItem('azureDevOpsOrg')).toBe(org);
  });

  it('sanitizes Azure backend failures and does not show stale GitHub repositories', async () => {
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([
        {
          provider: 'github',
          name: 'acme/app',
          remoteUrl: 'https://github.com/acme/app',
        },
      ]),
      listAzureRepos: vi
        .fn()
        .mockRejectedValue(new ApiError(500, 'Internal server error')),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    await screen.findByRole('button', { name: /acme\/app/i });
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), {
      target: { value: 'contoso' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    expect(
      await screen.findByText(
        'Could not load Azure DevOps repositories. Please try again.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /acme\/app/i })).toBeNull();
    expect(screen.queryByText(/Internal server error/i)).toBeNull();
  });

  it('prompts for Azure sign-in when the repository list returns 401', async () => {
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listAzureRepos: vi
        .fn()
        .mockRejectedValue(
          new ApiError(401, 'Sign in to Azure DevOps to load repositories.'),
        ),
      azureSignIn: vi.fn(),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), {
      target: { value: 'contoso' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));

    expect(await screen.findByText('Azure DevOps access needs attention')).toBeTruthy();
    expect(screen.getByText('Requested organization: contoso. Other Azure DevOps connections are unchanged.')).toBeInTheDocument();
    expect(
      screen.getByText('Sign in to Azure DevOps to load repositories.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Sign in to Azure DevOps' }),
    ).toBeTruthy();
  });

  it('scopes an Azure sign-in warning to the submitted organization, not another connected org or an unsubmitted URL', async () => {
    const location = 'https://msazure.visualstudio.com/Liftr/_git/Liftr.Nginx';
    const listAzureRepos = vi.fn(async (target: string) => {
      if (target === 'liftr') throw new ApiError(401, 'No usable credential for liftr.');
      return [{ provider: 'azure-devops', name: 'Liftr/Liftr.Nginx', remoteUrl: location }];
    });
    const client = {
      listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos, azureSignIn: vi.fn(),
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><RepoPicker onClose={() => {}} onAdded={() => {}} /></ApiProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), { target: { value: 'liftr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await screen.findByText('Azure DevOps access needs attention');
    expect(screen.queryByText('Azure DevOps isn’t connected')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), { target: { value: location } });
    expect(screen.getByText('Requested organization: liftr. Other Azure DevOps connections are unchanged.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await screen.findByRole('button', { name: /Liftr\/Liftr.Nginx/ });
    expect(listAzureRepos).toHaveBeenLastCalledWith(location);
    expect(client.azureSignIn).not.toHaveBeenCalled();
    expect(screen.queryByText('Azure DevOps access needs attention')).not.toBeInTheDocument();
  });

  it('sanitizes GitHub backend failures when switching back from Azure DevOps', async () => {
    const client = {
      listGithubRepos: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new ApiError(500, 'Internal server error')),
      listAzureRepos: vi.fn().mockResolvedValue([
        {
          provider: 'azure-devops',
          name: 'Team/repo',
          remoteUrl: 'https://dev.azure.com/contoso/Team/_git/repo',
        },
      ]),
      addRepo: vi.fn(),
    } as unknown as ApiClient;
    render(
      <ApiProvider value={client}>
        <RepoPicker onClose={() => {}} onAdded={() => {}} />
      </ApiProvider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
    fireEvent.change(screen.getByLabelText('Azure DevOps organization'), {
      target: { value: 'contoso' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await screen.findByRole('button', { name: /Team\/repo/i });

    fireEvent.click(screen.getByRole('tab', { name: 'GitHub' }));

    expect(
      await screen.findByText('Could not load GitHub repositories. Please try again.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Team\/repo/i })).toBeNull();
    expect(screen.queryByText(/Internal server error/i)).toBeNull();
  });
});

describe('RepoPicker recovery paths', () => {
  const remote = { provider: 'github', name: 'acme/app', remoteUrl: 'https://github.com/acme/app', defaultBranch: 'main' };
  const renderPicker = (client: Record<string, unknown>, onClose = vi.fn(), onAdded = vi.fn()) => {
    render(<ApiProvider value={client as unknown as ApiClient}><RepoPicker onClose={onClose} onAdded={onAdded} /></ApiProvider>);
    return { onClose, onAdded };
  };
  const azureTab = () => fireEvent.click(screen.getByRole('tab', { name: 'Azure DevOps' }));
  const orgInput = () => screen.getByLabelText('Azure DevOps organization');

  it('signs in to GitHub from an expired listing and reloads after authentication', async () => {
    const listGithubRepos = vi.fn().mockRejectedValueOnce(new ApiError(401, '')).mockResolvedValue([remote]);
    renderPicker({ listGithubRepos });
    expect(await screen.findByText('GitHub isn’t connected')).toBeInTheDocument();
    expect(screen.getByText('Sign in to GitHub to browse and add your repositories.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to GitHub' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss sign-in' }));
    expect(screen.queryByRole('dialog', { name: 'GitHub sign-in' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to GitHub' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
    expect(await screen.findByRole('button', { name: /acme\/app/ })).toBeInTheDocument();
  });

  it('treats an empty provider response as no repositories', async () => {
    renderPicker({ listGithubRepos: vi.fn().mockResolvedValue(null) });
    expect(await screen.findByText('No repositories found.')).toBeInTheDocument();
  });

  it('keeps working when saved organizations and preferences cannot be read or written', async () => {
    const reads = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    const listAzureRepos = vi.fn().mockRejectedValueOnce(new ApiError(401, 'Sign in for contoso.')).mockResolvedValue([]);
    const azureSignIn = vi.fn().mockResolvedValue({ authenticated: true });
    renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos, azureSignIn, getAzureStatus: vi.fn() });
    azureTab();
    expect(await screen.findByText(/Saved organizations could not be read/)).toBeInTheDocument();
    fireEvent.change(orgInput(), { target: { value: 'contoso' } });
    fireEvent.keyDown(orgInput(), { key: 'a' });
    expect(listAzureRepos).not.toHaveBeenCalled();
    fireEvent.keyDown(orgInput(), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Azure DevOps' }));
    await waitFor(() => expect(listAzureRepos).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('option', { name: 'contoso' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Signed-in organization' }), { target: { value: 'contoso' } });
    expect(screen.getByText('No repositories found.')).toBeInTheDocument();
    reads.mockRestore();
    writes.mockRestore();
  });

  it('clears the list for a blank organization and names an unrecognized pending location', async () => {
    const listAzureRepos = vi.fn().mockResolvedValue([]);
    renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos, getAzureStatus: vi.fn() });
    azureTab();
    fireEvent.change(orgInput(), { target: { value: '   ' } });
    fireEvent.keyDown(orgInput(), { key: 'Enter' });
    expect(await screen.findByText('Enter an organization to list repositories.')).toBeInTheDocument();
    fireEvent.change(orgInput(), { target: { value: 'https://example.com/' } });
    expect(screen.getByText('Press Load to list repositories in https://example.com/.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(listAzureRepos).not.toHaveBeenCalled();
  });

  it('reports Azure sign-in that does not complete or fails, and ignores an unusable organization', async () => {
    const azureSignIn = vi.fn()
      .mockResolvedValueOnce({ authenticated: false, message: 'Device code expired.' })
      .mockResolvedValueOnce({ authenticated: false })
      .mockRejectedValueOnce(new Error('Internal server error'))
      .mockRejectedValueOnce('nope');
    renderPicker({
      listGithubRepos: vi.fn().mockResolvedValue([]), getAzureStatus: vi.fn(), azureSignIn,
      listAzureRepos: vi.fn().mockRejectedValue(new ApiError(401, 'Sign in for contoso.')),
    });
    azureTab();
    fireEvent.change(orgInput(), { target: { value: 'contoso' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    const signIn = await screen.findByRole('button', { name: 'Sign in to Azure DevOps' });
    fireEvent.click(signIn);
    expect(await screen.findByText('Device code expired.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Azure DevOps' }));
    expect(await screen.findByText('Sign-in did not complete. Please try again.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Azure DevOps' }));
    expect(await screen.findByText('Could not load Azure DevOps repositories. Please try again.')).toBeInTheDocument();
    fireEvent.change(orgInput(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Azure DevOps' }));
    expect(await screen.findByText('Sign-in failed.')).toBeInTheDocument();
    expect(azureSignIn).toHaveBeenLastCalledWith('contoso');
    fireEvent.change(orgInput(), { target: { value: 'https://example.com/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Azure DevOps' }));
    expect(azureSignIn).toHaveBeenCalledTimes(4);
  });

  it('re-signs in an organization that is already listed as connected', async () => {
    window.localStorage.setItem('azureDevOpsConnections', '["contoso"]');
    const listAzureRepos = vi.fn().mockRejectedValueOnce(new ApiError(401, 'expired')).mockResolvedValue([]);
    const getAzureStatus = vi.fn().mockResolvedValue({ authenticated: true });
    renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([]), listAzureRepos, getAzureStatus, azureSignIn: vi.fn().mockResolvedValue({ authenticated: true }) });
    azureTab();
    await screen.findByRole('option', { name: 'contoso' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh organizations' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh organizations' }));
    await waitFor(() => expect(getAzureStatus).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByRole('combobox', { name: 'Signed-in organization' }), { target: { value: 'contoso' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Azure DevOps' }));
    expect(await screen.findByText('No repositories found.')).toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: 'contoso' })).toHaveLength(1);
  });

  it('stops checking organizations once the Azure tab is left', async () => {
    window.localStorage.setItem('azureDevOpsConnections', '["contoso","fabrikam"]');
    let fail!: (cause: unknown) => void;
    let pass!: (value: unknown) => void;
    const getAzureStatus = vi.fn()
      .mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }))
      .mockReturnValueOnce(new Promise((resolve) => { pass = resolve; }));
    renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([]), getAzureStatus });
    azureTab();
    fireEvent.click(screen.getByRole('tab', { name: 'GitHub' }));
    await act(async () => { fail(new Error('late')); });
    expect(getAzureStatus).toHaveBeenCalledTimes(1);
    azureTab();
    fireEvent.click(screen.getByRole('tab', { name: 'GitHub' }));
    await act(async () => { pass({ authenticated: true }); });
    expect(getAzureStatus).toHaveBeenCalledTimes(2);
  });

  it('validates, browses and submits the checkout form, including keyboard submit and failures', async () => {
    const chooseDirectory = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('/home/me/src/app/').mockResolvedValueOnce('/home/me/work');
    (globalThis as { desktop?: unknown }).desktop = { chooseDirectory };
    let finishClone!: (cause: unknown) => void;
    const startRepoClone = vi.fn().mockReturnValueOnce(new Promise((_resolve, reject) => { finishClone = reject; }));
    const addRepo = vi.fn().mockRejectedValue(new Error('Not a git checkout'));
    renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([remote]), startRepoClone, addRepo });
    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/ }));
    const path = screen.getByLabelText('New folder path');
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(chooseDirectory).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(path).toHaveValue('/home/me/src/app'));
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(path).toHaveValue('/home/me/work/app'));
    fireEvent.change(path, { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clone in background' }));
    expect(screen.getByText('A local folder path is required.')).toBeInTheDocument();
    fireEvent.change(path, { target: { value: 'app' } });
    fireEvent.keyDown(path, { key: 'a' });
    fireEvent.keyDown(path, { key: 'Enter' });
    fireEvent.keyDown(path, { key: 'Enter' });
    expect(startRepoClone).toHaveBeenCalledTimes(1);
    await act(async () => { finishClone('disk full'); });
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Use existing checkout/ }));
    fireEvent.change(screen.getByLabelText('Existing checkout path'), { target: { value: 'C:\\repos\\app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect(await screen.findByText('Not a git checkout')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: /acme\/app/ })).toBeInTheDocument();
  });

  it('starts a clone into a bare folder name without remembering a parent folder', async () => {
    const job = { id: 'job-1', name: 'acme/app', remoteUrl: remote.remoteUrl, localPath: 'app', status: 'cloning', startedAt: 'now', finishedAt: null, error: null, repository: null };
    const { onClose } = renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([{ ...remote, name: 'acme/' }]), startRepoClone: vi.fn().mockResolvedValue(job), getRepoCloneJob: vi.fn().mockResolvedValue({ ...job, status: 'failed' }) });
    fireEvent.click(await screen.findByRole('button', { name: /acme\// }));
    expect(screen.getByLabelText('New folder path')).toHaveAttribute('placeholder', 'C:\\repos\\acme/');
    fireEvent.change(screen.getByLabelText('New folder path'), { target: { value: 'app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clone in background' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(window.localStorage.getItem('studio.cloneParentFolder')).toBeNull();
    expect(getToasts().length).toBeGreaterThan(0);
  });

  it('clones without a remembered folder when storage is unavailable and reports non-Error add failures', async () => {
    const reads = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    const job = { id: 'job-2', name: 'acme/app', remoteUrl: remote.remoteUrl, localPath: 'C:\\x\\app', status: 'cloning', startedAt: 'now', finishedAt: null, error: null, repository: null };
    const startRepoClone = vi.fn().mockResolvedValue(job);
    const addRepo = vi.fn().mockRejectedValue('locked');
    const { onClose } = renderPicker({ listGithubRepos: vi.fn().mockResolvedValue([remote]), startRepoClone, addRepo, getRepoCloneJob: vi.fn().mockResolvedValue({ ...job, status: 'failed' }) });
    fireEvent.click(await screen.findByRole('button', { name: /acme\/app/ }));
    expect(screen.getByLabelText('New folder path')).toHaveValue('');
    fireEvent.click(screen.getByRole('radio', { name: /Use existing checkout/ }));
    fireEvent.change(screen.getByLabelText('Existing checkout path'), { target: { value: 'C:\\x\\app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add repository' }));
    expect(await screen.findByText('locked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Clone to folder/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clone in background' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    reads.mockRestore();
    writes.mockRestore();
  });
});