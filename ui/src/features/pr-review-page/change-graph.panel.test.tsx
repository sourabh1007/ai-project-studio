import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type {
  ChangeGraphAnnotations,
  ChangeGraphNode,
  ChangeGraphStep,
  PrCommentThread,
} from '../../lib/types.js';
import { ChangeFileDetail, ChangeGraph } from './change-graph.js';
import type { PrCommentsController } from './pr-comments.js';

beforeAll(() => {
  // jsdom does not implement element scrolling.
  Element.prototype.scrollTo ??= () => undefined;
});

afterEach(() => {
  delete (Element.prototype as { setPointerCapture?: unknown }).setPointerCapture;
  delete (Element.prototype as { releasePointerCapture?: unknown }).releasePointerCapture;
});

function node(o: Partial<ChangeGraphNode> & { path: string; projectId: string }): ChangeGraphNode {
  return {
    module: 'App',
    category: 'code',
    kind: 'changed',
    changeKind: 'modified',
    diff: '',
    whatItDoes: 'x',
    whatChanged: 'y',
    review: ['z'],
    ...o,
  };
}

const base: ChangeGraphStep = {
  status: 'ready',
  metaSessionId: null,
  usage: null,
  failure: null,
  activity: [],
  generatedAt: null,
  projects: [{ id: 'p', name: 'App', path: null }],
  nodes: [],
  edges: [],
};

const CODE_DIFF = '@@ -1 +1,2 @@\n ctx\n+added';

const rich: ChangeGraphStep = {
  ...base,
  projects: [
    { id: 'p', name: 'App', path: null },
    { id: 'q', name: 'Lib', path: null },
    { id: 'b', name: 'Callers', path: null },
  ],
  nodes: [
    node({ path: 'src/A.cs', projectId: 'p', changeKind: 'added', whatItDoes: '', whatChanged: '', review: [], diff: CODE_DIFF }),
    node({
      path: 'src/B.cs',
      projectId: 'p',
      module: 'App.Core',
      whatItDoes: '- Parses input\n- Validates it',
      whatChanged: 'Adds a guard',
      review: ['- Missing null check'],
      diff: CODE_DIFF,
    }),
    node({ path: 'lib/C.cs', projectId: 'q', changeKind: 'deleted', module: null, review: [], diff: '' }),
    node({ path: 'callers/D.cs', projectId: 'b', kind: 'boundary', changeKind: null, module: 'Callers.Api', diff: '' }),
    node({ path: 'callers/E.cs', projectId: 'b', kind: 'boundary', changeKind: null, module: null, diff: '' }),
    node({ path: 'tests/T.cs', projectId: 'p', category: 'test', changeKind: 'renamed', diff: '' }),
  ],
  edges: [
    { from: 'src/A.cs', to: 'src/B.cs', calls: [{ symbol: 'B', caller: 'Run' }] },
    { from: 'src/B.cs', to: 'lib/C.cs', calls: [] },
    { from: 'callers/D.cs', to: 'src/A.cs', calls: [] },
    { from: 'callers/E.cs', to: 'src/A.cs' },
  ],
};

function controller(overrides: Partial<PrCommentsController> = {}): PrCommentsController {
  return {
    threads: [],
    loading: false,
    error: null,
    featureId: 'f1',
    reload: vi.fn(),
    add: vi.fn().mockResolvedValue({ id: 'n', path: 'src/B.cs', line: 2, status: 'active', comments: [] } as PrCommentThread),
    setStatus: vi.fn(),
    react: vi.fn(),
    ...overrides,
  };
}

function withApi(ui: React.ReactElement) {
  return <ApiProvider value={{} as ApiClient}>{ui}</ApiProvider>;
}

function boxNamed(container: HTMLElement, name: string): Element {
  return [...container.querySelectorAll('.cg-box')].find((b) =>
    b.querySelector('.cg-box-title')?.textContent?.includes(name),
  )!;
}

function fileNode(container: HTMLElement, label: string): Element {
  return [...container.querySelectorAll('.cg-svg .cg-filenode')].find((n) =>
    n.querySelector('.cg-filenode-label')?.textContent?.startsWith(label),
  )!;
}

function openFile(container: HTMLElement, box: string, label: string) {
  fireEvent.click(boxNamed(container, box));
  fireEvent.click(fileNode(container, label));
}

describe('ChangeGraph canvas', () => {
  it('shows an empty state per category and survives gaining files later', () => {
    const view = render(<ChangeGraph step={base} category="test" />);
    expect(screen.getByText('No test changes in this PR.')).toBeInTheDocument();
    expect(screen.getByText(/does not add or modify any test files/)).toBeInTheDocument();
    view.rerender(<ChangeGraph step={base} category="code" />);
    expect(screen.getByText(/does not change any production code files/)).toBeInTheDocument();
    view.rerender(<ChangeGraph step={rich} category="code" />);
    expect(screen.getByRole('application', { name: 'Changed files graph' })).toBeInTheDocument();
  });

  it('opens as collapsed modules with flow markers and a legend', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    const app = boxNamed(container, 'App');
    expect(app).toHaveClass('cg-box-collapsed', 'cg-flow-start', 'cg-box-changed');
    expect(app).toHaveTextContent('2 files — click to expand');
    expect(boxNamed(container, 'Lib')).toHaveTextContent('1 file — click');
    expect(boxNamed(container, 'Lib')).toHaveClass('cg-flow-end');
    expect(container.querySelector('.cg-flow-marker-start')).toBeInTheDocument();
    const legend = screen.getByLabelText('Legend');
    expect(legend).toHaveTextContent('Added');
    expect(legend).toHaveTextContent('Deleted');
    expect(legend).toHaveTextContent('Calls the change');
    expect(legend).toHaveTextContent('Flow start (entry)');
    expect(legend).toHaveTextContent('Flow end (leaf)');
  });

  it('omits the legend when nothing in it applies', () => {
    const plain = { ...base, nodes: [node({ path: 'src/A.cs', projectId: 'p', changeKind: null })] };
    render(<ChangeGraph step={plain} category="code" />);
    expect(screen.queryByLabelText('Legend')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Show external callers' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('title', 'No external callers were found for these changes');
  });

  it('expands and collapses modules with the keyboard', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    fireEvent.keyDown(boxNamed(container, 'App'), { key: 'a' });
    expect(container.querySelectorAll('.cg-svg .cg-filenode')).toHaveLength(0);
    fireEvent.keyDown(boxNamed(container, 'App'), { key: 'Enter' });
    expect(container.querySelectorAll('.cg-svg .cg-filenode')).toHaveLength(2);
    expect(boxNamed(container, 'App').querySelector('.cg-box-caret')).toHaveTextContent('▾');
    fireEvent.keyDown(boxNamed(container, 'App'), { key: ' ' });
    expect(container.querySelectorAll('.cg-svg .cg-filenode')).toHaveLength(0);
  });

  it('labels edges, marks flow roles on files and toggles external callers', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    fireEvent.click(boxNamed(container, 'App'));
    fireEvent.click(boxNamed(container, 'Lib'));
    expect(screen.getByText('Run() → B')).toHaveClass('cg-link-label-pr');
    expect(fileNode(container, 'A.cs')).toHaveClass('cg-flow-start');
    expect(fileNode(container, 'C.cs')).toHaveClass('cg-flow-end');
    const callers = screen.getByRole('button', { name: 'Show external callers' });
    expect(callers).toHaveAttribute('title', expect.stringMatching(/^Show external callers/));
    fireEvent.click(callers);
    const hide = screen.getByRole('button', { name: 'Hide callers' });
    expect(hide).toHaveAttribute('aria-pressed', 'true');
    expect(hide).toHaveAttribute('title', expect.stringMatching(/^Hide external callers/));
    expect(boxNamed(container, 'Callers')).not.toHaveClass('cg-box-changed');
    fireEvent.click(hide);
    expect(boxNamed(container, 'Callers')).toBeUndefined();
  });

  it('zooms, resets and enters and leaves full screen', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    const width = () => Number(document.querySelector('.cg-svg')!.getAttribute('width'));
    const start = width();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(width()).toBeCloseTo(start * 1.2);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(width()).toBeCloseTo(start * 0.8);
    const scroll = container.querySelector('.cg-scroll')!;
    fireEvent.wheel(scroll, { deltaY: 100 });
    expect(width()).toBeCloseTo(start * 0.8);
    fireEvent.wheel(scroll, { deltaY: -500, ctrlKey: true });
    expect(width()).toBeCloseTo(start * 1.4);
    fireEvent.wheel(scroll, { deltaY: 5000, metaKey: true });
    expect(width()).toBeCloseTo(start * 0.4);
    fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
    expect(width()).toBeCloseTo(start);

    fireEvent.click(screen.getByRole('button', { name: 'Open full screen' }));
    expect(screen.getByRole('dialog', { name: 'Change graph full screen' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByRole('dialog', { name: 'Change graph full screen' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Change graph full screen' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open full screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    expect(screen.queryByRole('dialog', { name: 'Change graph full screen' })).not.toBeInTheDocument();
  });

  it('drags a module without toggling it and ignores clicks that end a canvas pan', () => {
    const capture = vi.fn();
    const release = vi.fn();
    Element.prototype.setPointerCapture = capture;
    Element.prototype.releasePointerCapture = release;
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    const app = boxNamed(container, 'App');
    fireEvent.pointerMove(app, { clientX: 5, clientY: 5 });
    fireEvent.pointerUp(app);
    fireEvent.pointerDown(app, { clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(app, { clientX: 60, clientY: 30 });
    fireEvent.pointerUp(app, { pointerId: 1 });
    fireEvent.click(app);
    expect(capture).toHaveBeenCalledWith(1);
    expect(release).toHaveBeenCalledWith(1);
    expect(app.getAttribute('transform')).toBe('translate(60 30)');
    expect(container.querySelectorAll('.cg-svg .cg-filenode')).toHaveLength(0);

    // A tiny jitter still counts as a click; pointer cancel ends the drag.
    fireEvent.pointerDown(app, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(app, { clientX: 1, clientY: 1 });
    fireEvent.pointerCancel(app);
    fireEvent.click(app);
    expect(container.querySelectorAll('.cg-svg .cg-filenode')).toHaveLength(2);

    // Dragging a file node moves its whole module and does not open it.
    fireEvent.pointerDown(fileNode(container, 'A.cs'), { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(fileNode(container, 'A.cs'), { clientX: -400, clientY: -300 });
    fireEvent.pointerUp(fileNode(container, 'A.cs'));
    fireEvent.click(fileNode(container, 'A.cs'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // A still press clears the drag flag; a canvas pan then swallows the next click.
    fireEvent.pointerDown(boxNamed(container, 'Lib'), { clientX: 0, clientY: 0 });
    fireEvent.pointerUp(boxNamed(container, 'Lib'));
    const scroll = container.querySelector('.cg-scroll')!;
    fireEvent.pointerMove(scroll, { clientX: 10, clientY: 10 });
    fireEvent.pointerDown(scroll, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(scroll, { clientX: 2, clientY: 1 });
    fireEvent.pointerMove(scroll, { clientX: 30, clientY: 30 });
    fireEvent.pointerLeave(scroll);
    fireEvent.click(boxNamed(container, 'Lib'));
    expect(boxNamed(container, 'Lib')).toHaveClass('cg-box-collapsed');
    fireEvent.click(fileNode(container, 'B.cs'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('tolerates elements that reject pointer capture', () => {
    Element.prototype.setPointerCapture = () => {
      throw new Error('unsupported');
    };
    Element.prototype.releasePointerCapture = () => {
      throw new Error('unsupported');
    };
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    const app = boxNamed(container, 'App');
    expect(() => {
      fireEvent.pointerDown(app, { clientX: 0, clientY: 0 });
      fireEvent.pointerUp(app);
    }).not.toThrow();
  });

  it('hands file clicks to the host when it takes over selection', () => {
    const onSelectFile = vi.fn();
    const onExplainFile = vi.fn();
    const { container } = render(
      <ChangeGraph step={rich} category="code" onSelectFile={onSelectFile} onExplainFile={onExplainFile} focusPath="src/B.cs" />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(boxNamed(container, 'App'));
    fireEvent.keyDown(fileNode(container, 'B.cs'), { key: 'Enter' });
    fireEvent.keyDown(fileNode(container, 'A.cs'), { key: ' ' });
    fireEvent.keyDown(fileNode(container, 'A.cs'), { key: 'x' });
    expect(onSelectFile.mock.calls).toEqual([['src/B.cs'], ['src/A.cs']]);
    expect(onExplainFile).not.toHaveBeenCalled();
  });

  it('requests explanations only for changed files that still need one', () => {
    const onExplainFile = vi.fn();
    const view = render(
      <ChangeGraph step={rich} category="code" onExplainFile={onExplainFile} explaining={new Set(['src/A.cs'])} />,
    );
    openFile(view.container, 'App', 'A.cs');
    expect(screen.getByText('Explaining this file…')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(fileNode(view.container, 'B.cs'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show external callers' }));
    fireEvent.click(boxNamed(view.container, 'Callers'));
    fireEvent.click(fileNode(view.container, 'D.cs'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onExplainFile).not.toHaveBeenCalled();

    view.rerender(<ChangeGraph step={rich} category="code" onExplainFile={onExplainFile} />);
    fireEvent.click(fileNode(view.container, 'A.cs'));
    expect(onExplainFile).toHaveBeenCalledWith('src/A.cs');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    view.rerender(<ChangeGraph step={rich} category="code" />);
    fireEvent.click(fileNode(view.container, 'A.cs'));
    expect(onExplainFile).toHaveBeenCalledTimes(1);
  });

  it('opens a focused file once and ignores focus paths from another category', () => {
    const view = render(<ChangeGraph step={rich} category="code" focusPath="src/B.cs" />);
    expect(screen.getByRole('dialog', { name: 'B.cs details' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    view.rerender(<ChangeGraph step={{ ...rich }} category="code" focusPath="src/B.cs" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.rerender(<ChangeGraph step={rich} category="code" focusPath="tests/T.cs" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.rerender(<ChangeGraph step={rich} category="code" focusPath={null} />);
    view.rerender(<ChangeGraph step={rich} category="code" focusPath="src/B.cs" />);
    expect(screen.getByRole('dialog', { name: 'B.cs details' })).toBeInTheDocument();
  });

  it('shows linked review group counts on demand', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" concerns={{ 'src/B.cs': 2 }} />);
    fireEvent.click(boxNamed(container, 'App'));
    expect(fileNode(container, 'B.cs').querySelector('title')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Linked review groups/ }));
    expect(fileNode(container, 'B.cs')).toHaveTextContent('B.cs [2]');
    expect(fileNode(container, 'A.cs')).toHaveTextContent('A.cs [0]');
    expect(fileNode(container, 'A.cs').querySelector('title')).toHaveTextContent('0 linked unique groups');
    expect(fileNode(container, 'B.cs').querySelector('rect')).toHaveStyle({ strokeWidth: '3' });
    expect(fileNode(container, 'A.cs').querySelector('rect')?.getAttribute('style')).toBeNull();
  });

  it('applies and clears diagram annotations from the explain chat', async () => {
    const annotations: ChangeGraphAnnotations = {
      highlight: ['src/A.cs'],
      focusFlow: ['src/A.cs', 'src/B.cs'],
      notes: [{ path: 'src/B.cs', text: 'Hot path' }],
    };
    const onChat = vi.fn().mockResolvedValue({ answer: 'Overview', annotations });
    const { container } = render(<ChangeGraph step={rich} category="code" onChat={onChat} />);
    fireEvent.click(boxNamed(container, 'App'));
    const explain = screen.getByRole('button', { name: /Explain/ });
    fireEvent.click(explain);
    expect(explain).toHaveAttribute('aria-pressed', 'true');
    await screen.findByText('Overview');
    expect(fileNode(container, 'A.cs')).toHaveClass('cg-filenode-spotlight');
    expect(fileNode(container, 'B.cs').querySelector('.cg-note')).toHaveTextContent('Hot path');
    expect(container.querySelector('.cg-link-flow')).toHaveAttribute('marker-end', 'url(#cg-arrow-flow)');
    fireEvent.click(screen.getByRole('button', { name: 'Clear highlights' }));
    expect(container.querySelector('.cg-link-flow')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear highlights' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close chat' }));
    expect(screen.queryByRole('dialog', { name: /Explain the code/ })).not.toBeInTheDocument();
  });
});

describe('ChangeGraph file panel', () => {
  it('explains a file with bullets, findings and a commentable diff', async () => {
    const comments = controller();
    const onChat = vi.fn().mockResolvedValue({ answer: 'Discussed' });
    const { container } = render(withApi(<ChangeGraph step={rich} category="code" comments={comments} onChat={onChat} />));
    openFile(container, 'App', 'B.cs');
    const panel = screen.getByRole('dialog', { name: 'B.cs details' });
    expect(within(panel).getByText('Modified')).toBeInTheDocument();
    expect(within(panel).getByText('Module: App.Core')).toBeInTheDocument();
    expect(within(panel).getByText('Parses input').tagName).toBe('LI');
    expect(within(panel).getByText('Adds a guard').tagName).toBe('P');
    expect(within(panel).getByText('What this change means')).toBeInTheDocument();
    expect(within(panel).getByText('Code diff — click a line to comment')).toBeInTheDocument();
    expect(within(panel).getByLabelText('Comment on line 2')).toBeInTheDocument();

    const ai = within(panel).getByRole('button', { name: 'Discuss this finding with AI' });
    fireEvent.click(ai);
    expect(ai).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Discussed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Comment on PR' }));
    await waitFor(() =>
      expect(comments.add).toHaveBeenCalledWith({ path: 'src/B.cs', line: 2, body: 'Missing null check' }),
    );
    expect(await screen.findByRole('button', { name: '✓ Commented on PR' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close discussion' }));
    expect(ai).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(ai);
    fireEvent.click(ai);
    expect(screen.queryByRole('dialog', { name: /Discuss finding/ })).not.toBeInTheDocument();
  });

  it('reports a failed finding comment and anchors on context lines', async () => {
    const comments = controller({ add: vi.fn().mockResolvedValue(null) });
    const contextOnly: ChangeGraphStep = {
      ...rich,
      nodes: rich.nodes.map((n) => (n.path === 'src/B.cs' ? { ...n, diff: '@@ -4 +4 @@\n ctx' } : n)),
    };
    const { container } = render(
      withApi(<ChangeGraph step={contextOnly} category="code" comments={comments} onChat={vi.fn().mockResolvedValue({ answer: 'ok' })} />),
    );
    openFile(container, 'App', 'B.cs');
    fireEvent.click(screen.getByRole('button', { name: 'Discuss this finding with AI' }));
    await screen.findByText('ok');
    fireEvent.click(screen.getByRole('button', { name: 'Comment on PR' }));
    expect(await screen.findByText('Could not post the comment on the pull request.')).toBeInTheDocument();
    expect(comments.add).toHaveBeenCalledWith({ path: 'src/B.cs', line: 4, body: 'Missing null check' });
  });

  it('hides the comment action when the diff has no anchorable line', async () => {
    const noLines: ChangeGraphStep = {
      ...rich,
      nodes: rich.nodes.map((n) => (n.path === 'src/B.cs' ? { ...n, diff: 'binary file' } : n)),
    };
    const { container } = render(
      withApi(<ChangeGraph step={noLines} category="code" comments={controller()} onChat={vi.fn().mockResolvedValue({ answer: 'ok' })} />),
    );
    openFile(container, 'App', 'B.cs');
    fireEvent.click(screen.getByRole('button', { name: 'Discuss this finding with AI' }));
    await screen.findByText('ok');
    expect(screen.queryByRole('button', { name: 'Comment on PR' })).not.toBeInTheDocument();
  });

  it('hides the comment action for findings on a file without a diff', async () => {
    const noDiff: ChangeGraphStep = {
      ...rich,
      nodes: rich.nodes.map((n) => (n.path === 'src/B.cs' ? { ...n, diff: '' } : n)),
    };
    const { container } = render(
      withApi(<ChangeGraph step={noDiff} category="code" comments={controller()} onChat={vi.fn().mockResolvedValue({ answer: 'ok' })} />),
    );
    openFile(container, 'App', 'B.cs');
    fireEvent.click(screen.getByRole('button', { name: 'Discuss this finding with AI' }));
    await screen.findByText('ok');
    expect(screen.queryByRole('button', { name: 'Comment on PR' })).not.toBeInTheDocument();
  });

  it('shows a plain diff, a clean review and no AI actions without comments or chat', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    openFile(container, 'App', 'A.cs');
    const panel = screen.getByRole('dialog', { name: 'A.cs details' });
    expect(within(panel).getByText('Added')).toBeInTheDocument();
    expect(within(panel).getByText('✓ Syntactically the file is looking fine.')).toBeInTheDocument();
    const diff = panel.querySelector('pre.cg-diff')!;
    expect(diff.querySelector('.cg-diff-hunk')).toHaveTextContent('@@ -1 +1,2 @@');
    expect(diff.querySelector('.cg-diff-ctx')).toHaveTextContent('ctx');
    expect(diff.querySelector('.cg-diff-add')).toHaveTextContent('added');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(fileNode(container, 'B.cs'));
    expect(screen.queryByRole('button', { name: 'Discuss this finding with AI' })).not.toBeInTheDocument();
    expect(screen.getByText('Missing null check')).toBeInTheDocument();
  });

  it('colours every kind of unified diff line', () => {
    const fullDiff = ['diff --git a/x b/x', 'index 1..2', '--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@', '-old', '+new', '', ' same'].join('\n');
    const withFull: ChangeGraphStep = {
      ...rich,
      nodes: rich.nodes.map((n) => (n.path === 'src/A.cs' ? { ...n, diff: `${fullDiff}\n` } : n)),
    };
    const { container } = render(<ChangeGraph step={withFull} category="code" />);
    openFile(container, 'App', 'A.cs');
    const diff = document.querySelector('.cg-panel pre.cg-diff')!;
    expect(diff.querySelectorAll('.cg-diff-meta')).toHaveLength(4);
    expect(diff.querySelector('.cg-diff-del')).toHaveTextContent('old');
    expect(diff.querySelectorAll('.cg-diff-ctx')).toHaveLength(2);
  });

  it('describes boundary callers and missing diffs, and closes from the overlay or Escape', () => {
    const { container } = render(<ChangeGraph step={rich} category="code" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show external callers' }));
    openFile(container, 'Callers', 'D.cs');
    const caller = screen.getByRole('dialog', { name: 'D.cs details' });
    expect(within(caller).getByText('Caller')).toBeInTheDocument();
    expect(within(caller).getByText('Module: Callers.Api')).toBeInTheDocument();
    fireEvent.click(caller);
    expect(screen.getByRole('dialog', { name: 'D.cs details' })).toBeInTheDocument();
    fireEvent.click(document.querySelector('.cg-modal-overlay')!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(fileNode(container, 'E.cs'));
    expect(screen.queryByText(/^Module:/)).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.getByRole('dialog', { name: 'E.cs details' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(boxNamed(container, 'Lib'));
    fireEvent.click(fileNode(container, 'C.cs'));
    expect(screen.getByText(/No diff is available for this file/)).toBeInTheDocument();
    expect(screen.queryByText(/^Module:/)).not.toBeInTheDocument();
  });

  it('renders inline as a page without closing on Escape', () => {
    const onClose = vi.fn();
    const target = rich.nodes.find((n) => n.path === 'src/B.cs')!;
    render(<ChangeFileDetail step={rich} node={{ ...target, changeKind: null }} category="code" explaining={false} onClose={onClose} />);
    const region = screen.getByRole('region', { name: 'B.cs details' });
    expect(region).toHaveClass('cg-panel-inline');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(within(region).queryByText('Modified')).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});

const TEST_DIFF = [
  '@@ -1,6 +1,8 @@',
  " import { x } from './x';",
  " it('adds numbers', () => {",
  '-  expect(1).toBe(1);',
  '+  expect(add(1, 1)).toBe(2);',
  ' });',
  " it('stays the same', () => {",
  '   expect(true).toBe(true);',
  ' });',
].join('\n');

function testStep(): ChangeGraphStep {
  return {
    ...base,
    nodes: [
      node({
        path: 'tests/math.test.ts',
        projectId: 'p',
        category: 'test',
        changeKind: 'added',
        diff: TEST_DIFF,
        testMethods: [{ name: 'adds numbers', whatChanged: 'Now checks real addition' }],
      }),
      node({ path: 'tests/legacy.test.ts', projectId: 'p', category: 'test', diff: '@@ -1 +1 @@\n-a\n+b' }),
    ],
  };
}

describe('ChangeGraph test diffs', () => {
  it('groups a test diff by method with explanations', () => {
    const { container } = render(<ChangeGraph step={testStep()} category="test" />);
    openFile(container, 'App', 'math.test.ts');
    const panel = screen.getByRole('dialog', { name: 'math.test.ts details' });
    expect(within(panel).getByText('New test')).toBeInTheDocument();
    expect(within(panel).getByText('What this test change means')).toBeInTheDocument();
    expect(within(panel).getByText(/grouped by test method/)).toBeInTheDocument();
    expect(within(panel).getByText('File setup')).toBeInTheDocument();
    expect(within(panel).getByText('Now checks real addition')).toBeInTheDocument();
    const methods = panel.querySelectorAll('.cg-test-method');
    expect(methods[1]).toHaveClass('cg-test-method-changed');
    expect(methods[2]).not.toHaveClass('cg-test-method-changed');
    expect(within(panel).getAllByText('Changed')).toHaveLength(1);
    expect(within(panel).getByText('No direct file connections were found for this file.')).toBeInTheDocument();
  });

  it('falls back to a single diff when a test file has no methods', () => {
    const { container } = render(<ChangeGraph step={testStep()} category="test" />);
    openFile(container, 'App', 'legacy.test.ts');
    const panel = screen.getByRole('dialog', { name: 'legacy.test.ts details' });
    expect(panel.querySelector('.cg-test-methods')).toBeNull();
    expect(panel.querySelector('pre.cg-diff')).toBeInTheDocument();
  });

  it('makes grouped test methods commentable with file-level threads above', () => {
    const comments = controller({
      threads: [{ id: 't', path: 'tests/math.test.ts', line: null, status: 'active', comments: [] } as PrCommentThread],
    });
    const { container } = render(withApi(<ChangeGraph step={testStep()} category="test" comments={comments} />));
    openFile(container, 'App', 'math.test.ts');
    const panel = screen.getByRole('dialog', { name: 'math.test.ts details' });
    expect(panel.querySelector('.pr-comment-anchor')).toHaveTextContent('math.test.ts');
    expect(within(panel).getByText('Now checks real addition')).toBeInTheDocument();
    expect(within(panel).getAllByText('Changed')).toHaveLength(1);
    expect(within(panel).getByText('File setup')).toBeInTheDocument();
    fireEvent.click(within(panel).getByLabelText('Comment on line 3'));
    expect(within(panel).getByLabelText('Comment body')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(fileNode(container, 'legacy.test.ts'));
    const legacy = screen.getByRole('dialog', { name: 'legacy.test.ts details' });
    expect(legacy.querySelector('.cg-test-methods')).toBeNull();
    expect(within(legacy).getByLabelText('Comment on line 1')).toBeInTheDocument();
  });
});

describe('ChangeGraph focused diagram', () => {
  function openB() {
    const view = render(<ChangeGraph step={rich} category="code" />);
    openFile(view.container, 'App', 'B.cs');
    const panel = screen.getByRole('dialog', { name: 'B.cs details' });
    const focused = within(panel).getByRole('img', { name: 'Focused file connection graph' });
    return { ...view, panel, focused };
  }

  it('shows neighbours with labelled edges and navigates to them', () => {
    const { panel, focused } = openB();
    expect(within(focused).getByText('Run() → B')).toHaveClass('cg-link-label-pr');
    expect(focused.querySelector('.cg-filenode-selected')).toHaveTextContent('B.cs');
    expect(focused.querySelector('.cg-flow-marker-start')).toBeInTheDocument();
    expect(focused.querySelector('.cg-flow-marker-end')).toBeInTheDocument();
    const toC = within(panel).getByRole('button', { name: 'Open C.cs' });
    fireEvent.keyDown(toC, { key: 'x' });
    expect(screen.getByRole('dialog', { name: 'B.cs details' })).toBeInTheDocument();
    fireEvent.keyDown(toC, { key: 'Enter' });
    const c = screen.getByRole('dialog', { name: 'C.cs details' });
    fireEvent.click(within(c).getByRole('button', { name: 'Open B.cs' }));
    const b = screen.getByRole('dialog', { name: 'B.cs details' });
    fireEvent.keyDown(within(b).getByRole('button', { name: 'Open A.cs' }), { key: ' ' });
    expect(screen.getByRole('dialog', { name: 'A.cs details' })).toBeInTheDocument();
  });

  it('drags focused nodes without navigating, pans and resets the view', () => {
    const { panel } = openB();
    const toA = within(panel).getByRole('button', { name: 'Open A.cs' });
    const before = toA.getAttribute('transform');
    fireEvent.pointerDown(toA, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(toA, { clientX: -300, clientY: -200 });
    fireEvent.pointerUp(toA);
    fireEvent.click(toA);
    expect(screen.getByRole('dialog', { name: 'B.cs details' })).toBeInTheDocument();
    expect(toA.getAttribute('transform')).not.toBe(before);
    const scroll = panel.querySelector('.cg-focused-wrap .cg-scroll')!;
    fireEvent.pointerMove(scroll, { clientX: 1, clientY: 1 });
    fireEvent.pointerDown(scroll, { clientX: 0, clientY: 0 });
    fireEvent.pointerMove(scroll, { clientX: 20, clientY: 20 });
    fireEvent.pointerUp(scroll);
    const controls = within(panel.querySelector('.cg-focused-wrap') as HTMLElement);
    const svg = panel.querySelector('.cg-focused-svg')!;
    const start = Number(svg.getAttribute('width'));
    fireEvent.click(controls.getByRole('button', { name: 'Zoom in' }));
    expect(Number(svg.getAttribute('width'))).toBeCloseTo(start * 1.2);
    fireEvent.click(controls.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(controls.getByRole('button', { name: 'Zoom out' }));
    expect(Number(svg.getAttribute('width'))).toBeCloseTo(start * 0.8);
    fireEvent.wheel(scroll, { deltaY: 10 });
    fireEvent.wheel(scroll, { deltaY: -100, ctrlKey: true });
    fireEvent.wheel(scroll, { deltaY: 100, metaKey: true });
    expect(Number(svg.getAttribute('width'))).toBeCloseTo(start * 0.8);
    fireEvent.click(controls.getByRole('button', { name: 'Reset view' }));
    expect(toA.getAttribute('transform')).toBe(before);
  });

  it('toggles external callers, full screen and the explain chat', async () => {
    const view = render(<ChangeGraph step={rich} category="code" onChat={vi.fn().mockResolvedValue({ answer: 'Focused overview' })} />);
    openFile(view.container, 'App', 'A.cs');
    const panel = screen.getByRole('dialog', { name: 'A.cs details' });
    const wrap = () => within(document.querySelector('.cg-focused-wrap') as HTMLElement);
    expect(within(panel).queryByRole('button', { name: 'Open D.cs' })).not.toBeInTheDocument();
    const show = wrap().getByRole('button', { name: 'Show external callers' });
    expect(show).toHaveAttribute('title', expect.stringMatching(/^Show external callers/));
    fireEvent.click(show);
    expect(wrap().getByRole('button', { name: 'Hide callers' })).toHaveAttribute('title', expect.stringMatching(/^Hide/));
    expect(within(panel).getByRole('button', { name: 'Open D.cs' })).toBeInTheDocument();
    fireEvent.click(wrap().getByRole('button', { name: 'Hide callers' }));

    const explain = wrap().getByRole('button', { name: /Explain/ });
    fireEvent.click(explain);
    expect(explain).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('Focused overview')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close chat' }));
    expect(explain).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(wrap().getByRole('button', { name: 'Open full screen' }));
    expect(screen.getByRole('dialog', { name: 'Focused file diagram full screen' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'x' });
    expect(screen.getByRole('dialog', { name: 'Focused file diagram full screen' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Focused file diagram full screen' })).not.toBeInTheDocument();
    // Escape also dismisses the file popup underneath, so reopen it.
    fireEvent.click(fileNode(view.container, 'A.cs'));
    fireEvent.click(wrap().getByRole('button', { name: 'Open full screen' }));
    fireEvent.click(wrap().getByRole('button', { name: 'Exit full screen' }));
    expect(screen.queryByRole('dialog', { name: 'Focused file diagram full screen' })).not.toBeInTheDocument();
  });

  it('disables the callers toggle and hides navigation when nothing applies', () => {
    const target = rich.nodes.find((n) => n.path === 'src/B.cs')!;
    const noCallers = { ...rich, nodes: rich.nodes.filter((n) => n.kind !== 'boundary') };
    render(<ChangeFileDetail step={noCallers} node={target} category="code" explaining={false} onClose={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Show external callers' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('title', 'No external callers were found for these changes');
    expect(screen.queryByRole('button', { name: /^Open .*\.cs$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Explain/ })).not.toBeInTheDocument();
  });
});
