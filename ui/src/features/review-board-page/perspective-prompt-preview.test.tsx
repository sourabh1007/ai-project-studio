import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { ConfigResponse } from '../../lib/types.js';
import { OPEN_PROMPT_SETTINGS_EVENT } from '../settings/prompts-nav.js';
import { PerspectivePromptPreview } from './perspective-prompt-preview.js';

function config(current: Record<string, unknown>, overrides: Record<string, unknown> = {}): ConfigResponse {
  return {
    current: { reviewBoard: current },
    overrides: { reviewBoard: overrides },
  } as unknown as ConfigResponse;
}

function renderPreview(getConfig: ApiClient['getConfig'], perspectiveId = 'security') {
  return render(
    <ApiProvider value={{ getConfig } as unknown as ApiClient}>
      <div>
        <span>Outside</span>
        <PerspectivePromptPreview perspectiveId={perspectiveId} perspectiveName="Security" />
      </div>
    </ApiProvider>,
  );
}

const toggle = () => screen.getByRole('button', { name: 'View analysis prompt' });

describe('PerspectivePromptPreview', () => {
  it('loads the generic template once, preferring a saved override', async () => {
    const getConfig = vi.fn().mockResolvedValue(config(
      { perspectivePromptTemplate: 'Startup template' },
      { perspectivePromptTemplate: 'Saved override {{diff}}' },
    ));
    renderPreview(getConfig);
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Loading prompt…')).toBeInTheDocument();
    await act(async () => {});
    expect(screen.getByText('Saved override {{diff}}')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Analysis prompt' })).toHaveTextContent('Prompt · Security');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(toggle());
    expect(screen.getByText('Saved override {{diff}}')).toBeInTheDocument();
    expect(getConfig).toHaveBeenCalledOnce();
    fireEvent.click(toggle());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('uses the dedicated problem/solution template for that perspective', async () => {
    renderPreview(vi.fn().mockResolvedValue(config({ problemSolutionPromptTemplate: 'Problem template' })), 'problem-solution');
    fireEvent.click(toggle());
    await act(async () => {});
    expect(screen.getByText('Problem template')).toBeInTheDocument();
  });

  it('renders an empty template when the namespace has no string value', async () => {
    const getConfig = vi.fn().mockResolvedValue({ current: {}, overrides: {} } as unknown as ConfigResponse);
    const { container } = renderPreview(getConfig);
    fireEvent.click(toggle());
    await act(async () => {});
    expect(container.querySelector('.rb-prompt-pop-body')).toHaveTextContent('');
    const numeric = vi.fn().mockResolvedValue(config({ perspectivePromptTemplate: 42 }));
    renderPreview(numeric);
    fireEvent.click(screen.getAllByRole('button', { name: 'View analysis prompt' })[1]);
    await act(async () => {});
    expect(container.ownerDocument.querySelectorAll('.rb-prompt-pop-body')[1]).toHaveTextContent('');
  });

  it('shows load failures and retries after reopening', async () => {
    const getConfig = vi.fn()
      .mockRejectedValueOnce(new Error('config offline'))
      .mockRejectedValueOnce('plain failure');
    renderPreview(getConfig);
    fireEvent.click(toggle());
    await act(async () => {});
    expect(screen.getByText('config offline')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(toggle());
    await act(async () => {});
    expect(screen.getByText('plain failure')).toBeInTheDocument();
  });

  it('closes on outside clicks and ignores results after closing', async () => {
    let resolve!: (value: ConfigResponse) => void;
    const getConfig = vi.fn(() => new Promise<ConfigResponse>((r) => { resolve = r; }));
    renderPreview(getConfig);
    fireEvent.click(toggle());
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByText('Outside'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => { resolve(config({ perspectivePromptTemplate: 'Late' })); });
    expect(screen.queryByText('Late')).not.toBeInTheDocument();
  });

  it('ignores failures after closing', async () => {
    let reject!: (reason: unknown) => void;
    const getConfig = vi.fn(() => new Promise<ConfigResponse>((_, r) => { reject = r; }));
    renderPreview(getConfig);
    fireEvent.click(toggle());
    fireEvent.keyDown(window, { key: 'Escape' });
    await act(async () => { reject(new Error('late failure')); });
    fireEvent.click(toggle());
    expect(screen.queryByText('late failure')).not.toBeInTheDocument();
  });

  it('deep-links to the matching prompt in Settings', async () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_PROMPT_SETTINGS_EVENT, listener);
    renderPreview(vi.fn().mockResolvedValue(config({})), 'problem-solution');
    fireEvent.click(toggle());
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Edit in Settings/ }));
    expect(listener).toHaveBeenCalledOnce();
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
      anchorId: 'prompt-entry-reviewBoard-problemSolutionPromptTemplate',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    window.removeEventListener(OPEN_PROMPT_SETTINGS_EVENT, listener);
  });
});
