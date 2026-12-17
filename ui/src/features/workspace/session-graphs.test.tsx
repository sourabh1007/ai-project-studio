import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { ChangeGraphNode, ImpactProject, Session, SessionChangeGraph, SessionCodeGraph } from '../../lib/types.js';
import { ChangeGraphPane, CodeGraphPane } from './session-graphs-panel.js';
import { SessionChangeGraphView, SessionCodeGraphView } from './session-graphs-view.js';

const node = (path: string, overrides: Partial<ChangeGraphNode> = {}): ChangeGraphNode => ({
  path, projectId: 'core', module: null, category: 'code', kind: 'changed', changeKind: 'modified', diff: '+x',
  whatItDoes: 'No description was produced for this file.', whatChanged: 'No change summary was produced.', review: [], ...overrides,
});

const changeGraph = (overrides: Partial<SessionChangeGraph> = {}): SessionChangeGraph => ({
  root: 'C:/repo', branch: 'users/me/fix', base: 'origin/main',
  projects: [{ id: 'core', name: 'Core', path: 'src/Core' }, { id: 'tests', name: 'Core.Tests', path: 'test/Core.Tests' }],
  nodes: [
    node('src/Core/Thing.cs'),
    node('src/Core/New.cs', { changeKind: 'added' }),
    node('src/Core/Old.cs', { changeKind: 'renamed' }),
    node('test/Core.Tests/ThingTests.cs', { projectId: 'tests', category: 'test' }),
    node('src/Other/Caller.cs', { kind: 'boundary', changeKind: null }),
  ],
  edges: [{ from: 'src/Core/New.cs', to: 'src/Core/Thing.cs', calls: [] }],
  ...overrides,
});

const project = (id: string, depth: number, overrides: Partial<ImpactProject> = {}): ImpactProject => ({
  id, name: id.split('/').pop()!.replace('.csproj', ''), role: depth === 0 ? 'changed' : 'impacted', depth, via: null, test: false,
  changedFiles: [], dependents: 2, uses: ['Thing'], usageFiles: 1, ...overrides,
});

const codeGraph = (overrides: Partial<SessionCodeGraph> = {}): SessionCodeGraph => ({
  root: 'C:/repo', branch: 'users/me/fix', base: 'origin/main',
  projects: [
    project('src/Core/Core.csproj', 0, { changedFiles: ['src/Core/a.cs', 'src/Core/b.cs', 'src/Core/c.cs', 'src/Core/d.cs', 'src/Core/e.cs', 'src/Core/f.cs'] }),
    project('src/Api/Api.csproj', 1, { via: 'src/Core/Core.csproj' }),
    project('test/Api.Tests/Api.Tests.csproj', 2, { via: 'src/Api/Api.csproj', test: true }),
  ],
  edges: [
    { from: 'src/Api/Api.csproj', to: 'src/Core/Core.csproj' },
    { from: 'test/Api.Tests/Api.Tests.csproj', to: 'src/Api/Api.csproj' },
  ],
  totalProjects: 40, hiddenImpacted: 2, unmappedFiles: ['docs/readme.md'], symbols: ['Thing', 'A', 'B', 'C', 'D', 'E', 'F'],
  ...overrides,
});

function client(overrides: Record<string, ReturnType<typeof vi.fn>> = {}) {
  return {
    getSessionChangeGraph: vi.fn().mockResolvedValue(changeGraph()),
    explainSessionChange: vi.fn().mockResolvedValue({ path: 'test/Core.Tests/ThingTests.cs', whatItDoes: ['Tests the thing'], whatChanged: ['Covers retries'] }),
    getSessionCodeGraph: vi.fn().mockResolvedValue(codeGraph()),
    explainSessionImpact: vi.fn().mockResolvedValue({ projectId: 'src/Api/Api.csproj', impact: ['Api calls the new overload'], risks: ['Serialization may change'], verify: [] }),
    ...overrides,
  } as Record<string, ReturnType<typeof vi.fn>>;
}

const wrap = (api: Record<string, ReturnType<typeof vi.fn>>, element: JSX.Element) => <ApiProvider value={api as unknown as ApiClient}>{element}</ApiProvider>;
const session = { id: 's1', featureId: 'f1' } as Session;

describe('session graph panes', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('lists Change graph blocks by project and opens the diagram focused on one', async () => {
    const api = client();
    const onOpen = vi.fn();
    render(wrap(api, <ChangeGraphPane sessionId="s1" active onOpen={onOpen} />));
    expect(await screen.findByText('4 changed files · 2 projects · 1 link')).toBeInTheDocument();
    const core = screen.getByRole('region', { name: 'Core' });
    expect(within(core).getAllByRole('button').map((button) => button.textContent)).toEqual(['MModified: Thing.cs', 'AAdded: New.cs', 'MModified: Old.cs']);
    expect(within(screen.getByRole('region', { name: 'Core.Tests' })).getByText('test')).toBeInTheDocument();
    fireEvent.click(within(core).getByText('New.cs'));
    expect(onOpen).toHaveBeenCalledWith('src/Core/New.cs');
    fireEvent.click(screen.getByRole('button', { name: 'Open the Change graph diagram' }));
    expect(onOpen).toHaveBeenCalledWith(null);
    api.getSessionChangeGraph.mockRejectedValue(new Error('worker crashed'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Change graph' }));
    expect(await screen.findByText('Showing the last result: worker crashed')).toBeInTheDocument();
  });

  it('shows Change graph loading failures and an empty change', async () => {
    const api = client({ getSessionChangeGraph: vi.fn().mockRejectedValueOnce(new Error('no checkout')).mockResolvedValue(changeGraph({ nodes: [], edges: [] })) });
    render(wrap(api, <ChangeGraphPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('no checkout')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No changes yet/)).toBeInTheDocument();
  });

  it('lists changed and affected projects by level with notes, and opens one', async () => {
    const api = client();
    const onOpen = vi.fn();
    render(wrap(api, <CodeGraphPane sessionId="s1" active onOpen={onOpen} />));
    expect(await screen.findByText('1 changed project · 4 use the change')).toBeInTheDocument();
    expect(screen.getByText('Changed code: Thing, A, B, C, D, E +1')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Changed projects (1)' })).getByText('6 changed files')).toBeInTheDocument();
    const indirect = screen.getByRole('region', { name: 'Use the changed code (2)' });
    expect(within(indirect).getAllByText('uses Thing · 1 file')).toHaveLength(2);
    expect(within(indirect).getByText('test')).toBeInTheDocument();
    expect(screen.getByText('+2 more projects using the change not shown.')).toBeInTheDocument();
    expect(screen.getByText(/1 changed file outside any project/)).toBeInTheDocument();
    fireEvent.click(within(indirect).getByText('Api.Tests'));
    expect(onOpen).toHaveBeenCalledWith('test/Api.Tests/Api.Tests.csproj');
    fireEvent.click(screen.getByRole('button', { name: 'Open the Code graph diagram' }));
    expect(onOpen).toHaveBeenCalledWith(null);
    api.getSessionCodeGraph.mockRejectedValue(new Error('scan failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Code graph' }));
    expect(await screen.findByText('Showing the last result: scan failed')).toBeInTheDocument();
  });

  it('explains repositories without projects or without affected projects', async () => {
    const api = client({ getSessionCodeGraph: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(codeGraph({ projects: [], edges: [], totalProjects: 0, hiddenImpacted: 0, unmappedFiles: [] })) });
    const view = render(wrap(api, <CodeGraphPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No .NET projects/)).toBeInTheDocument();
    view.unmount();
    render(wrap(client({ getSessionCodeGraph: vi.fn().mockResolvedValue(codeGraph({ projects: [], edges: [], hiddenImpacted: 0, unmappedFiles: [] })) }),
      <CodeGraphPane sessionId="s2" active onOpen={vi.fn()} />));
    expect(await screen.findByText(/No project is affected yet/)).toBeInTheDocument();
  });

  it('says when no other project uses the changed types', async () => {
    const only = [project('src/Core/Core.csproj', 0)];
    const api = client({ getSessionCodeGraph: vi.fn().mockResolvedValue(codeGraph({ projects: only, edges: [], hiddenImpacted: 0, unmappedFiles: [], symbols: ['Thing'] })) });
    const view = render(wrap(api, <CodeGraphPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('No other project uses the changed code.')).toBeInTheDocument();
    view.unmount();
    api.getSessionCodeGraph.mockResolvedValue(codeGraph({ projects: only, edges: [], hiddenImpacted: 0, unmappedFiles: [], symbols: [] }));
    render(wrap(api, <CodeGraphPane sessionId="s2" active onOpen={vi.fn()} />));
    expect(await screen.findByText('No public code changed, so no other project can use it.')).toBeInTheDocument();
  });
});

describe('session graph diagrams', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('draws the Code graph, highlights how the change reaches a project and explains its impact', async () => {
    const api = client();
    const onSelect = vi.fn();
    const view = render(wrap(api, <SessionCodeGraphView session={session} focusId={null} onSelect={onSelect} />));
    const api_ = await screen.findByRole('button', { name: 'Api, affected, level 1' });
    expect(screen.getByRole('button', { name: 'Core, changed' })).toBeInTheDocument();
    expect(screen.getByText('test · uses Thing')).toBeInTheDocument();
    expect(screen.getByText(/2 more using the change not shown/)).toBeInTheDocument();
    fireEvent.click(api_);
    expect(onSelect).toHaveBeenCalledWith('src/Api/Api.csproj');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Core, changed' }), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('src/Core/Core.csproj');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Core, changed' }), { key: 'a' });

    view.rerender(wrap(api, <SessionCodeGraphView session={session} focusId="test/Api.Tests/Api.Tests.csproj" onSelect={onSelect} />));
    const detail = await screen.findByRole('complementary', { name: 'Api.Tests impact' });
    expect(within(detail).getByText('Reached through Core → Api → Api.Tests')).toBeInTheDocument();
    expect(within(detail).getByText('Uses Thing in 1 file.')).toBeInTheDocument();
    expect(within(detail).getByText('Test project: run it to confirm the change.')).toBeInTheDocument();
    expect(await within(detail).findByText('Api calls the new overload')).toBeInTheDocument();
    expect(within(detail).getByText('Risks')).toBeInTheDocument();
    expect(within(detail).queryByText('What to check')).toBeNull();
    expect(api.explainSessionImpact).toHaveBeenCalledWith('s1', 'test/Api.Tests/Api.Tests.csproj');
    expect(view.container.querySelectorAll('.code-graph-edge.is-path')).toHaveLength(2);
    fireEvent.click(within(detail).getByRole('button', { name: 'Close impact details' }));
    expect(onSelect).toHaveBeenLastCalledWith(null);

    api.explainSessionImpact.mockRejectedValueOnce(new Error('model busy'));
    view.rerender(wrap(api, <SessionCodeGraphView session={session} focusId="src/Core/Core.csproj" onSelect={onSelect} />));
    const core = await screen.findByRole('complementary', { name: 'Core impact' });
    expect(within(core).getByText(/6 changed files: a\.cs, b\.cs, c\.cs, d\.cs, e\.cs, …/)).toBeInTheDocument();
    expect(await within(core).findByText('Could not explain the impact: model busy')).toBeInTheDocument();
    fireEvent.click(within(core).getByRole('button', { name: 'Retry' }));
    expect(await within(core).findByText('Api calls the new overload')).toBeInTheDocument();
  });

  it('shows Code graph empty states and load failures', async () => {
    const api = client({ getSessionCodeGraph: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(codeGraph({ projects: [], edges: [], totalProjects: 0, hiddenImpacted: 0 })) });
    const view = render(wrap(api, <SessionCodeGraphView session={session} focusId={null} onSelect={vi.fn()} />));
    expect(await screen.findByText('offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No .NET projects/)).toBeInTheDocument();
    api.getSessionCodeGraph.mockResolvedValue(codeGraph({ projects: [], edges: [], hiddenImpacted: 0 }));
    view.rerender(wrap(api, <SessionCodeGraphView session={{ ...session, id: 's2' }} focusId={null} onSelect={vi.fn()} />));
    expect(await screen.findByText(/No project is affected yet/)).toBeInTheDocument();
    api.getSessionCodeGraph.mockRejectedValue(new Error('flaky'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Code graph' }));
    expect(await screen.findByText('Showing the last result: flaky')).toBeInTheDocument();
  });

  it('loads a picked block as a page in the tab (no popup) and goes back to the diagram', async () => {
    const api = client();
    const onFocus = vi.fn();
    render(wrap(api, <SessionChangeGraphView session={session} focusPath="test/Core.Tests/ThingTests.cs" onFocus={onFocus} />));
    const page = await screen.findByRole('region', { name: 'ThingTests.cs details' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.explainSessionChange).toHaveBeenCalledWith('s1', 'test/Core.Tests/ThingTests.cs'));
    expect(await within(page).findByText('Tests the thing')).toBeInTheDocument();
    expect(within(page).getByText('Covers retries').closest('ul')).toHaveClass('cg-bullets');
    fireEvent.click(screen.getByRole('button', { name: '← Change graph' }));
    expect(onFocus).toHaveBeenCalledWith(null);
    fireEvent.click(within(page).getByRole('button', { name: 'Close' }));
    expect(onFocus).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onFocus).toHaveBeenCalledTimes(2);
  });
  it('hides tests from the Change graph and the Code graph when Tests is off', async () => {
    const api = client();
    const pane = render(wrap(api, <ChangeGraphPane sessionId="s1" active onOpen={vi.fn()} />));
    const toggle = await screen.findByRole('switch', { name: 'Tests' });
    fireEvent.click(toggle);
    expect(screen.getByRole('switch', { name: 'Tests, 1 hidden' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('region', { name: 'Core.Tests' })).toBeNull();
    pane.unmount();

    const view = render(wrap(api, <SessionChangeGraphView session={session} focusPath={null} onFocus={vi.fn()} />));
    expect(await screen.findByRole('radio', { name: 'Code 3' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('radio', { name: /Tests/ })).toBeNull();
    view.unmount();

    render(wrap(api, <SessionCodeGraphView session={session} focusId={null} onSelect={vi.fn()} />));
    expect(await screen.findByRole('button', { name: 'Api, affected, level 1' })).toBeInTheDocument();
    expect(screen.queryByText('test · uses Thing')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Tests, 1 hidden' }));
    expect(await screen.findByText('test · uses Thing')).toBeInTheDocument();
  });

  it('reports explanation failures, empty categories and load failures', async () => {
    const api = client({
      explainSessionChange: vi.fn().mockRejectedValue(new Error('model busy')),
      getSessionChangeGraph: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(changeGraph({ nodes: [node('src/Core/Thing.cs')] })),
    });
    const view = render(wrap(api, <SessionChangeGraphView session={session} focusPath="src/Core/Thing.cs" onFocus={vi.fn()} />));
    expect(await screen.findByText('offline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Could not explain Thing.cs: model busy')).toBeInTheDocument();
    view.rerender(wrap(api, <SessionChangeGraphView session={session} focusPath={null} onFocus={vi.fn()} />));
    fireEvent.click(screen.getByRole('radio', { name: 'Tests 0' }));
    expect(screen.getByText('No test changes yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Code 1' }));
    api.getSessionChangeGraph.mockRejectedValue(new Error('flaky'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Change graph' }));
    expect(await screen.findByText('Showing the last result: flaky')).toBeInTheDocument();
  });
});

describe('session graph edge cases', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('says when only tests changed and lists blocks without a project path or change kind', async () => {
    localStorage.setItem('cw-include-tests', JSON.stringify(false));
    const tests = changeGraph({ nodes: [node('test/Core.Tests/ThingTests.cs', { projectId: 'tests', category: 'test' })], edges: [] });
    const api = client({ getSessionChangeGraph: vi.fn().mockResolvedValue(tests) });
    const view = render(wrap(api, <ChangeGraphPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByText('Only test files changed. Turn on Tests to see them.')).toBeInTheDocument();
    view.unmount();
    localStorage.clear();
    api.getSessionChangeGraph.mockResolvedValue(changeGraph({
      projects: [{ id: 'core', name: 'Core', path: null }], nodes: [node('src/Core/Odd.cs', { changeKind: null })], edges: [],
    }));
    render(wrap(api, <ChangeGraphPane sessionId="s2" active onOpen={vi.fn()} />));
    const core = await screen.findByRole('region', { name: 'Core' });
    expect(within(core).getByRole('heading')).not.toHaveAttribute('title');
    expect(within(core).getByRole('button')).toHaveTextContent('MModified: Odd.cs');
  });

  it('lists the Code graph without test projects when Tests is off', async () => {
    localStorage.setItem('cw-include-tests', JSON.stringify(false));
    render(wrap(client(), <CodeGraphPane sessionId="s1" active onOpen={vi.fn()} />));
    expect(await screen.findByRole('switch', { name: 'Tests, 1 hidden' })).toBeInTheDocument();
    expect(screen.queryByText('Api.Tests')).toBeNull();
  });

  it('says when no code changed and shortens long project names in the diagram', async () => {
    const api = client({ getSessionChangeGraph: vi.fn().mockResolvedValue(changeGraph({ nodes: [node('test/Core.Tests/ThingTests.cs', { projectId: 'tests', category: 'test' })], edges: [] })) });
    const view = render(wrap(api, <SessionChangeGraphView session={session} focusPath={null} onFocus={vi.fn()} />));
    fireEvent.click(await screen.findByRole('radio', { name: 'Code 0' }));
    expect(screen.getByText('No code changes yet.')).toBeInTheDocument();
    view.unmount();
    const long = 'src/Contoso.Platform.Infrastructure.Messaging/Contoso.Platform.Infrastructure.Messaging.csproj';
    api.getSessionCodeGraph.mockResolvedValue(codeGraph({
      projects: [project(long, 0, { changedFiles: ['src/a.cs', 'src/b.cs'] })], edges: [], hiddenImpacted: 0,
    }));
    render(wrap(api, <SessionCodeGraphView session={session} focusId={long} onSelect={vi.fn()} />));
    expect(await screen.findByText('Contoso.Platform.Infrastruc…')).toBeInTheDocument();
    expect(screen.getByText(/2 changed files: a\.cs, b\.cs$/)).toBeInTheDocument();
  });
});