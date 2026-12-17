import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Disclosure } from './disclosure.js';
import { ErrorState } from './error-state.js';
import { ShortcutsSheet } from './shortcuts-sheet.js';
import { SelfHealButton } from './self-heal-button.js';
import { FeatureAgentUsage, AgentUsageValue } from './feature-agent-usage.js';
import { ViewSkeleton } from './view-skeleton.js';

vi.mock('../hooks/use-agent-usage.js', () => ({
  useAgentUsage: () => ({ aic: 1.5, operations: 1, unknownOperations: 0, running: false, loading: true }),
}));

describe('Disclosure', () => {
  it('toggles its region with the summary and keeps hidden content inert', () => {
    render(<Disclosure summary="Details" className="extra"><button>Inner</button></Disclosure>);
    const summary = screen.getByText('Details');
    const region = document.getElementById(summary.getAttribute('aria-controls')!)!;
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(region).toHaveAttribute('inert');
    fireEvent.click(summary);
    expect(summary).toHaveAttribute('aria-expanded', 'true');
    expect(region).not.toHaveAttribute('inert');
    expect(region).toHaveClass('is-open');
    expect(summary.closest('details')).toHaveClass('disclosure extra');
  });

  it('works without extra classes', () => {
    render(<Disclosure summary="Plain">Body</Disclosure>);
    expect(screen.getByText('Plain').closest('details')).toHaveAttribute('class', 'disclosure ');
  });
});

describe('ErrorState', () => {
  it('classifies raw errors and offers retry only for retryable failures', () => {
    const retry = vi.fn();
    const { rerender } = render(<ErrorState error={new TypeError('Failed to fetch')} onRetry={retry} browserOnline={false} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    rerender(<ErrorState error={{ category: 'x', title: 'Already classified', message: 'Model text', severity: 'warning', retryable: false }} onRetry={retry} className="inline" />);
    expect(screen.getByText('Already classified')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveClass('error-state--warning', 'inline');
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<ErrorState error="plain failure" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});

describe('ShortcutsSheet', () => {
  const bindings = [{ id: 'palette', title: 'Open command palette', key: 'k', mod: true }];

  it('lists shortcuts and closes on Escape or an outside click only', () => {
    const close = vi.fn();
    const { rerender } = render(<ShortcutsSheet open={false} bindings={bindings} onClose={close} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<ShortcutsSheet open bindings={bindings} onClose={close} />);
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(screen.getByText('Open command palette')).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'a' });
    fireEvent.mouseDown(dialog);
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.mouseDown(dialog.parentElement!);
    expect(close).toHaveBeenCalledTimes(2);
  });
});

class FakeSource {
  static last: FakeSource;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) { FakeSource.last = this; }
  send(data: unknown) { act(() => this.onmessage?.(new MessageEvent('message', { data: typeof data === 'string' ? data : JSON.stringify(data) }))); }
}

describe('SelfHealButton', () => {
  beforeEach(() => vi.stubGlobal('EventSource', FakeSource));
  afterEach(() => vi.unstubAllGlobals());

  it('streams progress and logs and reports a confirmed fix', () => {
    const healed = vi.fn();
    const { unmount } = render(<SelfHealButton target="github-cli" label="Install GitHub CLI" onHealed={healed} />);
    fireEvent.click(screen.getByRole('button', { name: 'Install GitHub CLI' }));
    const source = FakeSource.last;
    expect(source.url).toMatch(/\/self-heal\/github-cli\/run$/);
    expect(screen.getByText('Install GitHub CLI').closest('button')).toBeDisabled();
    source.send('not json');
    source.send({ kind: 'phase', phase: 'healing' });
    expect(screen.getByRole('button', { name: /Fixing…/ })).toBeDisabled();
    source.send({ kind: 'log', line: 'downloading' });
    expect(screen.getByText('downloading')).toBeInTheDocument();
    source.send({ kind: 'done', healed: true, message: 'Installed' });
    expect(healed).toHaveBeenCalledOnce();
    expect(source.close).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    unmount();
  });

  it('stops on a reported error, an unhealed result or a lost connection', () => {
    render(<SelfHealButton target="model" label="Fix model" />);
    fireEvent.click(screen.getByRole('button', { name: 'Fix model' }));
    FakeSource.last.send({ kind: 'error', message: 'No permission' });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    FakeSource.last.send({ kind: 'done', healed: false, message: 'Still broken' });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    act(() => FakeSource.last.onerror?.());
    expect(FakeSource.last.close).toHaveBeenCalled();
    expect(screen.getByText(/Lost connection while fixing/)).toBeInTheDocument();
  });
});

describe('FeatureAgentUsage', () => {
  it('shows the feature total with its loading, failure and running states', () => {
    render(<FeatureAgentUsage featureId="f" usageLabel="Review board" />);
    expect(screen.getByLabelText('Agent AI credits')).toHaveTextContent('1.5 AIC · loading');
    const { rerender } = render(<AgentUsageValue usage={{ aic: 1, operations: 1, unknownOperations: 0, running: false, error: true }} />);
    expect(screen.getAllByLabelText('Agent AI credits')[1]).toHaveTextContent('1 AIC · refresh failed');
    rerender(<AgentUsageValue usage={{ aic: 1, operations: 1, unknownOperations: 0, running: true, incompleteFeatures: 0 }} />);
    expect(screen.getAllByLabelText('Agent AI credits')[1]).toHaveTextContent('1 AIC · so far');
    rerender(<AgentUsageValue usage={{ aic: 1, operations: 1, unknownOperations: 0, running: false, incompleteFeatures: 2 }} />);
    expect(screen.getAllByLabelText('Agent AI credits')[1]).toHaveTextContent('1 AIC · partial');
  });
});

describe('ViewSkeleton', () => {
  it('names the view being loaded', () => {
    const { rerender } = render(<ViewSkeleton label="Settings" />);
    expect(screen.getByText('Loading Settings')).toBeInTheDocument();
    rerender(<ViewSkeleton />);
    expect(screen.getByText('Loading')).toBeInTheDocument();
  });
});

describe('icons', () => {
  it('picks a provider glyph and rotates the chevron when open', async () => {
    const { ProviderIcon, ChevronIcon } = await import('./icons.js');
    const { container } = render(<>
      <ProviderIcon providerId="copilot" /><ProviderIcon providerId="claude" size={12} /><ProviderIcon providerId="agency" />
      <ChevronIcon open /><ChevronIcon />
    </>);
    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(5);
    expect(svgs[3]).toHaveStyle({ transform: 'rotate(90deg)' });
    expect(svgs[4]).toHaveStyle({ transform: 'none' });
  });
});
