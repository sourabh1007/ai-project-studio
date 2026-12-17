import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { PrReviewPicker, parsePullNumber } from './pr-review-picker.js';
import type { ApiClient } from '../../lib/api.js';
import type { Repository } from '../../lib/types.js';
import { TEAM_ROSTER_STORAGE_KEY } from '../../lib/team-roster.js';
import { SAVED_TEAMS_KEY } from '../../lib/saved-teams.js';
import { prImportStore } from '../../lib/pr-import-store.js';
import { AutomationReadinessProvider } from '../../app/automation-readiness.js';

const repo: Repository = {
  id: 'r1',
  provider: 'github',
  remoteUrl: 'https://github.com/acme/app',
  name: 'acme/app',
  localPath: 'C:\\repo',
  defaultBranch: 'main',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('parsePullNumber', () => {
  it.each([
    ['42', 'github', 42],
    ['https://github.com/acme/app/pull/42', 'github', 42],
    ['https://github.com/acme/app/pull/42#discussion_r123456', 'github', 42],
    ['https://github.com/org-2026/app-9/pull/42?tab=files', 'github', 42],
    ['https://dev.azure.com/org/project/_git/repo/pullrequest/42?view=discussion', 'azure-devops', 42],
    ['https://contoso.visualstudio.com/project/_git/repo/pullrequest/42#_a=overview', 'azure-devops', 42],
  ])('parses %s for %s', (input, provider, expected) => {
    expect(parsePullNumber(input, provider as Repository['provider'])).toBe(expected);
  });

  it.each([
    ['https://github.com/acme/app/issues/42', 'github'],
    ['https://github.com/acme/app/pull/not-a-number', 'github'],
    ['https://dev.azure.com/org/project/_git/repo/pulls/42', 'azure-devops'],
    ['discussion_r123456', 'github'],
    ['release-2026-09', 'github'],
  ])('rejects invalid input %s for %s', (input, provider) => {
    expect(parsePullNumber(input, provider as Repository['provider'])).toBeNull();
  });
});

describe('PrReviewPicker selection', () => {
  it('snapshots selected model, perspectives, instruction skills and business context for each bulk PR', async () => {
    const onConfirm = vi.fn();
    const client = {
      listRepoPulls: vi.fn().mockResolvedValue([]),
      getMetaModels: vi.fn().mockResolvedValue([{ id: 'named', name: 'Named model', enabled: true }]),
      listSkills: vi.fn().mockResolvedValue([
        { id: 'guide', name: 'Payments guide', kind: 'instruction' },
        { id: 'task', name: 'Not an instruction', kind: 'task-plan' },
      ]),
    };
    renderPicker(client as unknown as ApiClient, onConfirm);
    for (const number of ['41', '42']) {
      fireEvent.change(screen.getByLabelText('Add by PR number or URL'), { target: { value: number } });
      fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    }
    const details = screen.getByText(/Review setup/).closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await screen.findByRole('option', { name: 'Named model' });
    fireEvent.change(screen.getByLabelText('Import review model'), { target: { value: 'named' } });
    fireEvent.click(screen.getByLabelText('Security'));
    fireEvent.click(screen.getByLabelText('Payments guide'));
    expect(screen.queryByText('Not an instruction')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Import business context'), { target: { value: 'No duplicate payments.' } });
    fireEvent.click(screen.getByLabelText('Automatically review after import'));
    fireEvent.click(screen.getByRole('button', { name: /Import only; review later/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    const selected = onConfirm.mock.calls[0][0];
    expect(selected).toEqual([41, 42].map((number) => ({
      number, title: `PR #${number}`, importOptions: { autoReview: false, reviewOptions: {
        model: 'named', perspectiveIds: ['security'], skillIds: ['guide'], businessContext: 'No duplicate payments.',
      } },
    })));
    selected[0].importOptions.reviewOptions.skillIds.push('changed');
    expect(selected[1].importOptions.reviewOptions.skillIds).toEqual(['guide']);
  });

  it('allows import-only even when automation is unavailable', async () => {
    const onConfirm = vi.fn();
    const client = {
      listRepoPulls: vi.fn().mockResolvedValue([]),
      getProviderBootstrap: vi.fn().mockResolvedValue({
        defaultProvider: 'interactive', providers: [{ id: 'interactive', installed: true,
          automation: { supported: false, reason: 'Automation unavailable.' } }],
      }),
    } as unknown as ApiClient;
    render(<ApiProvider value={client}><AutomationReadinessProvider>
      <PrReviewPicker repo={repo} onClose={() => {}} onConfirm={onConfirm} />
    </AutomationReadinessProvider></ApiProvider>);
    await screen.findByText(/Automation unavailable\./);
    fireEvent.change(screen.getByLabelText('Add by PR number or URL'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    expect(screen.queryByLabelText('Automatically review after import')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Import only; review later/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith([{
      number: 42, title: 'PR #42', importOptions: { autoReview: false, reviewOptions: {} },
    }]));
  });
  it('hides unavailable review setup without blocking manual import', async () => {
    const onConfirm = vi.fn();
    const api = {
      getProviderBootstrap: vi.fn().mockResolvedValue({
        defaultProvider: 'interactive-cli', providers: [{ id: 'interactive-cli', installed: true,
          automation: { supported: false, reason: 'Review automation is blocked by provider policy.' } }],
      }),
      listRepoPulls: vi.fn().mockResolvedValue([]),
    } as unknown as ApiClient;
    render(<ApiProvider value={api}><AutomationReadinessProvider>
      <PrReviewPicker repo={repo} onClose={() => {}} onConfirm={onConfirm} />
    </AutomationReadinessProvider></ApiProvider>);
    await screen.findByText(/Review automation is blocked by provider policy/);
    fireEvent.change(screen.getByLabelText('Add by PR number or URL'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    expect(screen.queryByRole('button', { name: /Start review/ })).toBeNull();
    expect(screen.queryByText(/Review setup/)).toBeNull();
    expect(screen.getByRole('button', { name: /Import only; review later/ })).toBeEnabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    window.localStorage.clear();
    prImportStore.reset();
  });
  function renderPicker(
    client: Partial<ApiClient>,
    onConfirm: (pulls: { number: number; title: string }[]) => void | Promise<void>,
    provider = repo.provider,
  ) {
    return render(
      <ApiProvider value={client as ApiClient}>
        <PrReviewPicker
          repo={{ ...repo, provider }}
          onClose={() => {}}
          onConfirm={onConfirm}
        />
      </ApiProvider>,
    );
  }

  it('stages a GitHub PR URL by pathname and confirms the selection', async () => {
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue([]),
    };
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    renderPicker(client, onConfirm);

    fireEvent.change(await screen.findByLabelText('Add by PR number or URL'), {
      target: {
        value: 'https://github.com/acme/app/pull/42#discussion_r123456',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));

    fireEvent.click(screen.getByRole('button', { name: /Start review/ }));

    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(
        [{ number: 42, title: 'PR #42' }],
      ),
    );
  });

  it('rejects arbitrary trailing digits that are not valid PR URLs', async () => {
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue([]),
    };
    const onConfirm = vi.fn();
    renderPicker(client, onConfirm);

    fireEvent.change(await screen.findByLabelText('Add by PR number or URL'), {
      target: { value: 'release-2026-09' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));

    expect(
      await screen.findByText('Enter a valid pull request number or URL.'),
    ).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('stages multiple PRs from the list, caps at ten, and confirms them', async () => {
    const pulls = Array.from({ length: 12 }, (_, i) => ({
      number: i + 1,
      title: `PR ${i + 1}`,
      url: `https://github.com/acme/app/pull/${i + 1}`,
      sourceBranch: `feature/${i + 1}`,
      author: 'octocat',
    }));
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue(pulls),
    };
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    renderPicker(client, onConfirm);

    const choices = await screen.findAllByRole('button', { name: /^#\d+\D/ });
    expect(choices).toHaveLength(12);
    for (const choice of choices.slice(0, 10)) fireEvent.click(choice);
    expect(choices[10]).toBeDisabled();
    fireEvent.click(choices[10]);

    expect(screen.getByText('10 / 10')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Start review/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith(
      pulls.slice(0, 10).map(({ number, title }) => ({ number, title })),
    );
  });

  it('stays interactive while the hand-off is pending and ignores a second click', async () => {
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue([]),
    };
    let finish!: () => void;
    const onConfirm = vi.fn(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );
    renderPicker(client, onConfirm);
    fireEvent.change(await screen.findByLabelText('Add by PR number or URL'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    const start = screen.getByRole('button', { name: /Start review/ });
    fireEvent.click(start);
    fireEvent.click(start);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: /Start review/ })).toBeEnabled());
  });

  it('shows a hand-off failure and lets the user retry', async () => {
    const client: Partial<ApiClient> = { listRepoPulls: vi.fn().mockResolvedValue([]) };
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error('queue exploded')).mockResolvedValue(undefined);
    renderPicker(client, onConfirm);
    fireEvent.change(await screen.findByLabelText('Add by PR number or URL'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    fireEvent.click(screen.getByRole('button', { name: /Start review/ }));
    expect(await screen.findByText('queue exploded')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Start review/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
  });

  it('keeps pull requests that are already importing or imported out of the selection', async () => {
    const pulls = [
      { number: 1, title: 'Running', url: 'u1', sourceBranch: 'a', author: 'x' },
      { number: 2, title: 'Done', url: 'u2', sourceBranch: 'b', author: 'x' },
      { number: 3, title: 'Free', url: 'u3', sourceBranch: 'c', author: 'x' },
    ];
    const api = {
      createFeature: vi.fn(),
      createPrFeatureStreamed: vi
        .fn()
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValueOnce({ feature: { id: 'f2' }, alreadyImported: false }),
    };
    prImportStore.enqueue(api as never, {
      repo: { id: 'r1', name: 'acme/app' },
      pulls: [{ number: 1, title: 'Running' }, { number: 2, title: 'Done' }],
      batchName: 'b',
    });
    // Re-enqueue as two single imports so #2 can finish while #1 stays running.
    prImportStore.reset();
    prImportStore.enqueue(api as never, { repo: { id: 'r1', name: 'acme/app' }, pulls: [pulls[0]], batchName: 'b' });
    prImportStore.enqueue(api as never, { repo: { id: 'r1', name: 'acme/app' }, pulls: [pulls[1]], batchName: 'b' });
    const client: Partial<ApiClient> = { listRepoPulls: vi.fn().mockResolvedValue(pulls) };
    renderPicker(client, vi.fn());
    const items = await screen.findAllByRole('button', { name: /^#\d+\D/ });
    await waitFor(() => expect(items[1]).toHaveTextContent('Imported'));
    expect(items[0]).toBeDisabled();
    expect(items[0]).toHaveTextContent('Importing…');
    expect(items[1]).toBeDisabled();
    expect(items[2]).toBeEnabled();

    fireEvent.change(screen.getByLabelText('Add by PR number or URL'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    expect(screen.getByText('PR #1 is already imported or importing.')).toBeInTheDocument();
  });

  it('filters by saved team or individual login, keeps selections, and reflects team edits and deletion live', async () => {
    const teams = [
      { id: 'core', name: 'Core', members: ['alice', 'bob'] },
      { id: 'empty', name: 'Empty', members: [] },
    ];
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify(teams));
    const pulls = [
      { number: 1, title: 'Alice change', url: '', sourceBranch: 'a', author: 'Alice Doe', authorLogin: 'ALICE' },
      { number: 2, title: 'Bob change', url: '', sourceBranch: 'b', author: 'Bob Doe', authorLogin: 'bob' },
      { number: 3, title: 'Other change', url: '', sourceBranch: 'c', author: 'Other' },
    ];
    renderPicker({ listRepoPulls: vi.fn().mockResolvedValue(pulls) }, vi.fn());
    fireEvent.click(await screen.findByRole('tab', { name: /Team/ }));
    fireEvent.change(screen.getByLabelText('PR team'), { target: { value: 'core' } });
    expect(await screen.findByText('Alice change')).toBeInTheDocument();
    expect(screen.getByText('Bob change')).toBeInTheDocument();
    expect(screen.queryByText('Other change')).toBeNull();
    fireEvent.click(screen.getByText('Bob change'));
    fireEvent.change(screen.getByLabelText('PR team member'), { target: { value: 'alice' } });
    expect(screen.getByText('Alice change')).toBeInTheDocument();
    expect(screen.queryByText('Bob change', { selector: '.pr-title' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start review (1)' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('PR team'), { target: { value: 'empty' } });
    expect(screen.queryByText('Alice change')).toBeNull();
    expect(screen.queryByText('Other change')).toBeNull();
    fireEvent.change(screen.getByLabelText('PR team'), { target: { value: 'core' } });
    teams[0].members = ['bob'];
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify(teams));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_TEAMS_KEY })); });
    expect(screen.queryByText('Alice change')).toBeNull();
    window.localStorage.removeItem(SAVED_TEAMS_KEY);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_TEAMS_KEY })); });
    expect(screen.getByLabelText('PR team')).toHaveValue('my-team');
    expect(screen.getByText('Other change')).toBeInTheDocument();
  });

  it('groups open PRs by author in the Team tab', async () => {
    const pulls = [
      { number: 1, title: 'Add cache', url: 'https://github.com/acme/app/pull/1', sourceBranch: 'f/1', author: 'bianca' },
      { number: 2, title: 'Fix retry', url: 'https://github.com/acme/app/pull/2', sourceBranch: 'f/2', author: 'aaron' },
      { number: 3, title: 'Docs pass', url: 'https://github.com/acme/app/pull/3', sourceBranch: 'f/3', author: 'bianca' },
      { number: 4, title: 'Chore', url: 'https://github.com/acme/app/pull/4', sourceBranch: 'f/4', author: null },
    ];
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue(pulls),
    };
    renderPicker(client, vi.fn());

    fireEvent.click(await screen.findByRole('tab', { name: /Team/ }));

    // Three distinct authors: aaron, bianca, and the null-author bucket.
    const groupNames = screen
      .getAllByText(/PRs?$/)
      .map((el) => el.previousSibling?.textContent);
    expect(screen.getAllByText('aaron').length).toBeGreaterThan(0);
    expect(screen.getAllByText('bianca').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Unknown author').length).toBeGreaterThan(0);
    // bianca has two PRs grouped together.
    expect(screen.getByText('2 PRs')).toBeInTheDocument();
    expect(groupNames).toContain('aaron');
  });

  it('shows time-in-review badges and reorders by the sort control in the Team tab', async () => {
    const iso = (ms: number) => new Date(Date.now() - ms).toISOString();
    const DAY = 24 * 60 * 60 * 1000;
    const pulls = [
      { number: 1, title: 'Old one', url: 'https://github.com/acme/app/pull/1', sourceBranch: 'f/1', author: 'aaron', createdAt: iso(5 * DAY) },
      { number: 2, title: 'New one', url: 'https://github.com/acme/app/pull/2', sourceBranch: 'f/2', author: 'aaron', createdAt: iso(1 * DAY) },
    ];
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue(pulls),
    };
    renderPicker(client, vi.fn());

    fireEvent.click(await screen.findByRole('tab', { name: /Team/ }));

    // Both PRs render a compact age badge (default: longest-in-review first).
    expect(await screen.findByText('5d')).toBeInTheDocument();
    expect(screen.getByText('1d')).toBeInTheDocument();
    const longestOrder = screen
      .getAllByText(/^\dd$/)
      .map((el) => el.textContent);
    expect(longestOrder).toEqual(['5d', '1d']);

    // Switching to "Newest" reverses the order.
    fireEvent.click(screen.getByRole('button', { name: 'Newest' }));
    const newestOrder = screen
      .getAllByText(/^\dd$/)
      .map((el) => el.textContent);
    expect(newestOrder).toEqual(['1d', '5d']);
  });

  it('saves a team roster that filters the Team tab and persists to storage', async () => {
    const pulls = [
      { number: 1, title: 'Add cache', url: 'https://github.com/acme/app/pull/1', sourceBranch: 'f/1', author: 'bianca' },
      { number: 2, title: 'Fix retry', url: 'https://github.com/acme/app/pull/2', sourceBranch: 'f/2', author: 'aaron' },
      { number: 3, title: 'Docs pass', url: 'https://github.com/acme/app/pull/3', sourceBranch: 'f/3', author: 'bianca' },
    ];
    const client: Partial<ApiClient> = {
      listRepoPulls: vi.fn().mockResolvedValue(pulls),
    };
    renderPicker(client, vi.fn());

    fireEvent.click(await screen.findByRole('tab', { name: /Team/ }));
    // Both authors show before a roster is configured.
    expect(screen.getAllByText('aaron').length).toBeGreaterThan(0);
    expect(screen.getAllByText('bianca').length).toBeGreaterThan(0);

    // Add aaron to the team from his group header.
    fireEvent.click(screen.getByTitle('Add aaron to my team'));

    // The Team tab now shows only aaron; bianca is filtered out.
    expect(screen.getAllByText('aaron').length).toBeGreaterThan(0);
    expect(screen.queryByText('bianca')).not.toBeInTheDocument();
    // The roster persisted to localStorage for next time.
    expect(
      JSON.parse(window.localStorage.getItem(TEAM_ROSTER_STORAGE_KEY) ?? '[]'),
    ).toEqual(['aaron']);

    // Removing aaron via the roster chip restores the everyone view.
    fireEvent.click(screen.getByLabelText('Remove aaron from my team'));
    expect(screen.getAllByText('bianca').length).toBeGreaterThan(0);
    expect(
      JSON.parse(window.localStorage.getItem(TEAM_ROSTER_STORAGE_KEY) ?? '[]'),
    ).toEqual([]);
  });
});

describe('PrReviewPicker lists, team roster and setup', () => {
  beforeEach(() => {
    window.localStorage.clear();
    prImportStore.reset();
  });
  const pull = (number: number, author: string | null, extra: Record<string, unknown> = {}) => ({
    number, title: `Change ${number}`, url: `u${number}`, sourceBranch: `b${number}`, author, ...extra,
  });
  function renderWith(listRepoPulls: ReturnType<typeof vi.fn>, extra: Record<string, unknown> = {}, onConfirm = vi.fn()) {
    render(<ApiProvider value={{ listRepoPulls, ...extra } as unknown as ApiClient}>
      <PrReviewPicker repo={repo} onClose={() => {}} onConfirm={onConfirm} />
    </ApiProvider>);
    return onConfirm;
  }
  const manualInput = () => screen.getByLabelText('Add by PR number or URL');
  const openSetup = () => {
    const details = screen.getByText(/Review setup/).closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    return details;
  };

  it('rejects pull request numbers beyond the safe integer range', () => {
    expect(parsePullNumber('99999999999999999999', 'github')).toBeNull();
    expect(parsePullNumber('https://github.com/acme/app/pull/99999999999999999999', 'github')).toBeNull();
  });

  it('switches between my, assigned and all pull requests with their empty states and search', async () => {
    const listRepoPulls = vi.fn(async (_repo: string, scope: string) => scope === 'all'
      ? [pull(1, 'ann', { authorLogin: 'ann-login' }), pull(2, null)] : []);
    renderWith(listRepoPulls);
    fireEvent.click(await screen.findByRole('tab', { name: /My PRs/ }));
    expect(await screen.findByText('You have no open pull requests here.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /My PRs/ })).toHaveClass('is-active');
    fireEvent.click(screen.getByRole('tab', { name: /Assigned to me/ }));
    expect(screen.getByText('No pull requests are awaiting your review.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Assigned to me/ })).toHaveClass('is-active');
    fireEvent.click(screen.getByRole('tab', { name: /All PRs/ }));
    const search = await screen.findByLabelText('Search pull requests');
    fireEvent.change(search, { target: { value: 'ANN-LOGIN' } });
    expect(screen.getAllByRole('button', { name: /^#\d+\D/ })).toHaveLength(1);
    fireEvent.change(search, { target: { value: 'nothing' } });
    expect(screen.getByText('No pull requests match your search.')).toBeInTheDocument();
  });

  it('toggles listed pull requests, removes chips and adds known or duplicate numbers by keyboard', async () => {
    const onConfirm = renderWith(vi.fn().mockResolvedValue([pull(7, 'ann'), pull(8, 'bo')]));
    const first = await screen.findByRole('button', { name: /^#7/ });
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'false');
    fireEvent.change(manualInput(), { target: { value: '8' } });
    fireEvent.keyDown(manualInput(), { key: 'a' });
    fireEvent.keyDown(manualInput(), { key: 'Enter' });
    expect(screen.getByText('Change 8', { selector: '.pr-chip-title' })).toBeInTheDocument();
    fireEvent.change(manualInput(), { target: { value: '8' } });
    fireEvent.keyDown(manualInput(), { key: 'Enter' });
    expect(manualInput()).toHaveValue('');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove #8' }));
    expect(screen.queryByText('Selected pull requests')).toBeNull();
    fireEvent.click(first);
    onConfirm.mockRejectedValueOnce('offline');
    fireEvent.click(screen.getByRole('button', { name: /Start review/ }));
    expect(await screen.findByText('offline')).toBeInTheDocument();
  });

  it('builds a quick team from typed names and author toggles, and narrows by member', async () => {
    renderWith(vi.fn().mockResolvedValue([
      pull(1, 'Ann Lee', { authorLogin: 'ann' }), pull(2, 'Bo', { createdAt: undefined }),
    ]));
    fireEvent.click(await screen.findByRole('tab', { name: /Team/ }));
    fireEvent.change(screen.getByLabelText('PR team member'), { target: { value: 'Bo' } });
    expect(screen.queryByText('Change 1')).toBeNull();
    const draft = screen.getByLabelText('Add a teammate by git username or name');
    fireEvent.keyDown(draft, { key: 'Enter' });
    fireEvent.change(draft, { target: { value: 'ann' } });
    fireEvent.keyDown(draft, { key: 'Enter' });
    expect(screen.getByLabelText('PR team member')).toHaveValue('');
    expect(screen.getByText('Change 1')).toBeInTheDocument();
    expect(screen.queryByText('Change 2')).toBeNull();
    fireEvent.change(screen.getByLabelText('PR team member'), { target: { value: 'ann' } });
    fireEvent.change(screen.getByLabelText('PR team'), { target: { value: 'my-team' } });
    fireEvent.change(draft, { target: { value: 'carol' } });
    fireEvent.click(draft.closest('.pr-team-add-row')!.querySelector('button')!);
    expect(screen.getByLabelText('Remove carol from my team')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Remove Ann Lee from my team'));
    expect(screen.getByText('No matching open pull requests for the selected team or member.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Newest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Longest in review' }));
    expect(screen.getByRole('button', { name: 'Longest in review' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('PR team'), { target: { value: 'everyone' } });
    expect(screen.getByText('Everyone', { selector: '.pr-team-config-title' })).toBeInTheDocument();
    expect(screen.getByText('Change 2')).toBeInTheDocument();
    expect(screen.getByText('Change 2').closest('button')!.querySelector('.pr-review-age')).toBeNull();
  });

  it('shows an age without an opening time when only the age is known', async () => {
    renderWith(vi.fn().mockResolvedValue([pull(1, 'ann', { createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString() })]));
    fireEvent.click(await screen.findByRole('tab', { name: /Team/ }));
    expect(await screen.findByText('2d')).toHaveAttribute('title', expect.stringMatching(/^In review for 2d · opened /));
  });

  it('applies perspective presets and toggles review options, reporting setup load failures', async () => {
    let resolveModels!: (value: unknown) => void;
    const getMetaModels = vi.fn()
      .mockReturnValueOnce(new Promise((resolve) => { resolveModels = resolve; }))
      .mockRejectedValue(new Error('offline'));
    const listSkills = vi.fn().mockResolvedValue([{ id: 'guide', name: 'Guide', kind: 'instruction' }]);
    const onConfirm = renderWith(vi.fn().mockResolvedValue([]), { getMetaModels, listSkills });
    const details = openSetup();
    details.open = false;
    fireEvent(details, new Event('toggle'));
    await act(async () => { resolveModels([{ id: 'late', name: 'Late model', enabled: true }]); });
    expect(screen.queryByRole('option', { name: 'Late model' })).toBeNull();
    openSetup();
    expect(await screen.findByText('Some review options could not be loaded. Close and reopen setup to retry.')).toBeInTheDocument();
    const preset = screen.getByLabelText('Import perspective preset');
    fireEvent.change(preset, { target: { value: 'all' } });
    expect(preset).toHaveValue('all');
    expect(screen.getByLabelText('Testing')).toBeChecked();
    fireEvent.change(preset, { target: { value: 'security' } });
    expect(preset).toHaveValue('security');
    fireEvent.click(screen.getByLabelText('Testing'));
    expect(preset).toHaveValue('custom');
    fireEvent.click(screen.getByLabelText('Testing'));
    fireEvent.click(screen.getByLabelText('Security'));
    expect(preset).toHaveValue('automatic');
    fireEvent.change(preset, { target: { value: 'all' } });
    fireEvent.change(preset, { target: { value: 'automatic' } });
    expect(screen.getByLabelText('Security')).not.toBeChecked();
    fireEvent.click(await screen.findByLabelText('Guide'));
    fireEvent.click(screen.getByLabelText('Guide'));
    fireEvent.change(screen.getByLabelText('Import review model'), { target: { value: '' } });
    fireEvent.change(manualInput(), { target: { value: '3' } });
    fireEvent.keyDown(manualInput(), { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: /Start review/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith([{
      number: 3, title: 'PR #3', importOptions: { autoReview: true, reviewOptions: { skillIds: [] } },
    }]));
  });
});