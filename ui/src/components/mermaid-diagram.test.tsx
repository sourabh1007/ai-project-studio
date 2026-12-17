import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import { MermaidDiagram } from './mermaid-diagram.js';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  vi.clearAllMocks();
});

describe('MermaidDiagram', () => {
  it('renders the diagram as SVG in strict mode with the current theme', async () => {
    mermaid.render.mockResolvedValue({ svg: '<svg data-testid="svg"></svg>' });
    render(<MermaidDiagram code={'flowchart LR\n A-->B'} label="Plan flow" />);
    expect(screen.getByText('Rendering diagram…')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Plan flow' })).toContainElement(screen.getByTestId('svg'));
    expect(mermaid.initialize).toHaveBeenCalledWith({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
    expect(mermaid.render).toHaveBeenCalledWith(expect.stringMatching(/^mermaid-/), 'flowchart LR\n A-->B');
  });

  it('uses the light theme and shows the source when the diagram is invalid', async () => {
    document.documentElement.setAttribute('data-theme', 'light');
    mermaid.render.mockRejectedValue(new Error('Parse error'));
    render(<MermaidDiagram code="not a diagram" />);
    expect(await screen.findByLabelText('Diagram (source)')).toHaveTextContent('not a diagram');
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ theme: 'default' }));
  });

  it('ignores a render that finishes after the diagram changed or unmounted', async () => {
    let finish!: (value: { svg: string }) => void;
    mermaid.render.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    mermaid.render.mockResolvedValueOnce({ svg: '<svg data-testid="second"></svg>' });
    const view = render(<MermaidDiagram code="graph A" />);
    await vi.waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1));
    view.rerender(<MermaidDiagram code="graph B" />);
    expect(await screen.findByTestId('second')).toBeInTheDocument();
    finish({ svg: '<svg data-testid="stale"></svg>' });
    await Promise.resolve();
    expect(screen.queryByTestId('stale')).not.toBeInTheDocument();
    mermaid.render.mockRejectedValueOnce(new Error('late'));
    view.rerender(<MermaidDiagram code="graph C" />);
    view.unmount();
  });

  it('shows the source when the diagram engine fails to load, and retries the load next time', async () => {
    vi.resetModules();
    vi.doMock('mermaid', () => { throw new Error('chunk failed'); });
    const failing = await import('./mermaid-diagram.js');
    const first = render(<failing.MermaidDiagram code="graph X" />);
    expect(await screen.findByLabelText('Diagram (source)')).toHaveTextContent('graph X');
    first.unmount();
    vi.doMock('mermaid', () => ({ default: mermaid }));
    mermaid.render.mockResolvedValue({ svg: '<svg data-testid="loaded"></svg>' });
    render(<failing.MermaidDiagram code="graph Y" />);
    expect(await screen.findByTestId('loaded')).toBeInTheDocument();
    vi.doUnmock('mermaid');
  });
});
