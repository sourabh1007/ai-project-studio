import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_MODULES, getAgentModule } from './agent-registry.js';
import { AgentIcon } from './agent-icon.js';
import type { AgentUiContext } from './agent-ui-contract.js';
import type { Feature } from '../lib/types.js';

vi.mock('../features/review-board-page/review-board-page.js', () => ({
  ReviewBoardPage: ({ featureId, onOpenSessionBeside }: { featureId: string; onOpenSessionBeside?: unknown }) =>
    <p>review board {featureId} {onOpenSessionBeside ? 'beside' : 'no-beside'}</p>,
}));
vi.mock('../features/new-task-page/new-task-page.js', () => ({
  NewTaskPage: ({ feature, attachmentId, openSession, planStudio }: { feature: Feature; attachmentId: string; openSession?: unknown; planStudio?: boolean }) =>
    <p>new task {feature.id} {attachmentId} {openSession ? 'open' : 'no-open'} {planStudio ? 'studio' : ''}</p>,
}));
vi.mock('../features/bug-bash-page/bug-bash-page.js', () => ({
  BugBashPage: ({ feature, attachmentId }: { feature: Feature; attachmentId: string }) =>
    <p>bug bash {feature.id} {attachmentId}</p>,
}));

const ctx = (agentId: string): AgentUiContext => ({
  feature: { id: 'f1' } as Feature,
  attachmentId: 'att-1',
  agentId,
  openSession: vi.fn(),
  openSessionBeside: vi.fn(),
});

describe('agent registry', () => {
  it('looks agents up by id', () => {
    expect(AGENT_MODULES.map((module) => module.id)).toEqual(['review-board', 'new-task', 'bug-bash']);
    expect(getAgentModule('new-task')?.title).toBe('New Task');
    expect(getAgentModule('missing')).toBeUndefined();
  });

  it.each([
    ['review-board', 'review board f1 beside'],
    ['new-task', 'new task f1 att-1 open studio'],
    ['bug-bash', 'bug bash f1 att-1'],
  ])('renders the %s tab through the injected host context', async (id, text) => {
    const Component = getAgentModule(id)!.component;
    render(<Suspense fallback="loading"><Component ctx={ctx(id)} /></Suspense>);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('renders a glyph for every manifest icon, falling back for unknown agents', () => {
    const { container } = render(<>
      {['review-board', 'new-task', 'bug-bash', 'mystery'].map((icon) => <AgentIcon key={icon} icon={icon} size={12} />)}
      <AgentIcon icon="mystery" />
    </>);
    expect(container.querySelectorAll('svg')).toHaveLength(5);
  });
});
