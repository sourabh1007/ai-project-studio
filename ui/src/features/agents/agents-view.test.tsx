import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import { PageCacheProvider } from '../../app/page-cache.js';
import type { AgentCatalogItem, AgentPromptField, ConfigResponse } from '../../lib/types.js';
import { AgentsView } from './agents-view.js';

vi.mock('../settings/prompts-commands-section.js', () => ({
  PromptFieldEditor: ({ field, onSaved }: { field: AgentPromptField; onSaved: () => void }) =>
    <button type="button" onClick={onSaved}>Save {field.label}</button>,
}));
vi.mock('../meta-operations/operation-insights.js', () => ({
  OperationInsights: ({ scope }: { scope: { agentId: string } }) => <p>Operations for {scope.agentId}</p>,
}));

const field = (key: string, values: Partial<AgentPromptField> = {}): AgentPromptField => ({
  namespace: 'review', key, label: key, description: '', ...values,
});
const fields = [
  field('commonReviewGuidance', { group: 'Foundation' }),
  field('securityFocus', { group: 'Review perspectives', subgroup: 'Security' }),
  field('securityIssueFormat', { group: 'Review perspectives', subgroup: 'Security' }),
  field('diffSummary', { group: 'PR analysis' }),
  field('loose'),
  field('extra', { group: 'Misc' }),
];
const config: ConfigResponse = {
  namespaces: ['review'],
  defaults: { review: { commonReviewGuidance: 'a', securityFocus: 'b', securityIssueFormat: 3, diffSummary: null, loose: 'x', extra: 'y' } },
  current: { review: { commonReviewGuidance: 'a', securityFocus: 'b', securityIssueFormat: 3, diffSummary: null, loose: 'changed', extra: 'y' } },
  overrides: { review: { securityFocus: 'edited' } },
};
const item = (id: string, values: Partial<AgentCatalogItem> = {}, promptFields = fields): AgentCatalogItem => ({
  manifest: { id, title: `${id} agent`, description: `${id} description`, icon: 'review', allowMultiplePerFeature: id === 'bug-bash',
    prerequisiteLabel: 'Repository', usageLabel: id, promptFields },
  usage: { totalCredits: 3, runs: 2, averageCredits: 1.5 },
  attachmentCount: 4,
  ...values,
});

function mount(api: Partial<ApiClient>) {
  return render(<ApiProvider value={api as ApiClient}><AgentsView /></ApiProvider>);
}

describe('Agents view', () => {
  it('lists agents with cost and reach and opens a detail page with a prompt tree', async () => {
    const getConfig = vi.fn().mockResolvedValue(config);
    mount({
      listAgents: vi.fn().mockResolvedValue([item('review-board'), item('bug-bash', { usage: { totalCredits: null, runs: 0, averageCredits: null } }, [])]),
      getConfig,
    });
    expect(screen.getByText('Loading agents…')).toBeInTheDocument();
    const card = await screen.findByRole('button', { name: /review-board agent/ });
    expect(card).toHaveTextContent('1.50 AIC / run');
    expect(card).toHaveTextContent('4 attached');
    expect(screen.getByRole('button', { name: /bug-bash agent/ })).toHaveTextContent('— AIC / run');
    fireEvent.click(card);
    expect(screen.getByRole('heading', { name: 'review-board agent' })).toBeInTheDocument();
    expect(screen.getByText('No')).toBeInTheDocument();
    expect(screen.getByText('Repository')).toBeInTheDocument();
    const tree = await screen.findByRole('tree');
    const group = (name: string) => within(tree).getByRole('button', { name: new RegExp(`^${name}`) });
    expect(group('Review perspectives')).toHaveTextContent('2');
    expect(group('Review perspectives')).toHaveTextContent('1 modified');
    expect(group('Prompts')).toHaveTextContent('1 modified');
    fireEvent.click(group('Foundation'));
    fireEvent.click(within(tree).getByRole('button', { name: 'commonReviewGuidance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save commonReviewGuidance' }));
    await waitFor(() => expect(getConfig).toHaveBeenCalledTimes(2));
    fireEvent.click(within(tree).getByRole('button', { name: 'commonReviewGuidance' }));
    expect(screen.queryByRole('button', { name: 'Save commonReviewGuidance' })).toBeNull();
    fireEvent.click(group('Foundation'));
    fireEvent.click(group('Review perspectives'));
    fireEvent.click(within(tree).getByRole('button', { name: /^Security/ }));
    expect(within(tree).getByRole('button', { name: /^Security/ })).toHaveTextContent('1 modified');
    fireEvent.click(within(tree).getByRole('button', { name: /securityFocus/ }));
    expect(screen.getByRole('button', { name: 'Save securityFocus' })).toBeInTheDocument();
    fireEvent.click(within(tree).getByRole('button', { name: /securityIssueFormat/ }));
    fireEvent.click(within(tree).getByRole('button', { name: /^Security/ }));
    fireEvent.click(group('PR analysis'));
    fireEvent.click(group('Misc'));
    expect(within(tree).getByRole('button', { name: 'extra' })).toBeInTheDocument();
    const details = screen.getByText('Recorded execution insights').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByText('Operations for review-board')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '← All agents' }));
    fireEvent.click(screen.getByRole('button', { name: /bug-bash agent/ }));
    expect(await screen.findByText('This agent exposes no editable prompts.')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
  });

  it('explains an empty catalog and failures to load agents', async () => {
    const listAgents = vi.fn().mockRejectedValueOnce(null).mockRejectedValueOnce(new ApiError(503, 'Agents offline')).mockResolvedValueOnce([]);
    const first = mount({ listAgents, getConfig: vi.fn() });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    first.unmount();
    mount({ listAgents, getConfig: vi.fn() });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No agents installed.')).toBeInTheDocument();
  });
  it('treats a missing catalog as no installed agents and offers a refresh', async () => {
    const listAgents = vi.fn().mockResolvedValue(null);
    mount({ listAgents, getConfig: vi.fn() });
    expect(await screen.findByText('No agents installed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(listAgents).toHaveBeenCalledTimes(2));
  });

  it('keeps cached agents and settings visible while refreshing and when refresh fails', async () => {
    const scope = {};
    const listAgents = vi.fn().mockResolvedValueOnce([item('review-board')]).mockRejectedValueOnce(null).mockRejectedValueOnce(new ApiError(503, 'Agents offline'));
    const getConfig = vi.fn().mockResolvedValueOnce(config).mockRejectedValueOnce(null).mockRejectedValue(new ApiError(503, 'Config offline'));
    const page = (show: boolean) => <PageCacheProvider scope={scope}><ApiProvider value={{ listAgents, getConfig } as unknown as ApiClient}>{show && <AgentsView />}</ApiProvider></PageCacheProvider>;
    const view = render(page(true));
    fireEvent.click(await screen.findByRole('button', { name: /review-board agent/ }));
    await screen.findByRole('tree');
    view.rerender(page(false));
    view.rerender(page(true));
    expect(screen.getByTitle('Refreshing agents; showing saved snapshot')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /review-board agent/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /review-board agent/ }));
    expect(screen.getByTitle('Refreshing agent settings; showing saved snapshot')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('tree')).toBeInTheDocument();
  });

  it('shows a settings load failure on the detail page', async () => {
    mount({ listAgents: vi.fn().mockResolvedValue([item('review-board')]), getConfig: vi.fn().mockRejectedValue(new ApiError(503, 'Config offline')) });
    fireEvent.click(await screen.findByRole('button', { name: /review-board agent/ }));
    expect(screen.getByText('Loading settings…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('tree')).toBeNull();
  });
});