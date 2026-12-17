import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RefineChatPanel } from './refine-chat-panel.js';
import { ApiError } from '../lib/api.js';

function setup(props: Partial<Parameters<typeof RefineChatPanel<string, string>>[0]> = {}) {
  const onSend = vi.fn();
  const onRevised = vi.fn();
  render(<RefineChatPanel<string, string> title="Refine plan" context="Feature X" hint="Ask for a change"
    placeholder="Message the planner" onSend={onSend} onRevised={onRevised} {...props} />);
  return { onSend, onRevised, input: () => screen.getByRole('textbox', { name: 'Message the planner' }) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('RefineChatPanel', () => {
  it('starts collapsed, sends trimmed turns with prior history and applies revisions automatically', async () => {
    const { onSend, onRevised, input } = setup();
    const toggle = screen.getByRole('button', { name: /Refine plan/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByText('Feature X')).toBeInTheDocument();
    expect(screen.getByText('Ask for a change')).toBeInTheDocument();
    const turn = deferred<{ reply: string; run: string }>();
    onSend.mockReturnValueOnce(turn.promise);
    fireEvent.submit(input().closest('form')!);
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(input(), { target: { value: '  add tests  ' } });
    fireEvent.submit(input().closest('form')!);
    expect(onSend).toHaveBeenCalledWith([], 'add tests');
    expect(screen.getByText('add tests')).toBeInTheDocument();
    expect(screen.getByText('…')).toBeInTheDocument();
    expect(input()).toBeDisabled();
    fireEvent.submit(input().closest('form')!);
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => turn.resolve({ reply: '**Done**', run: 'run-2' }));
    expect(screen.getByText('Done').tagName).toBe('STRONG');
    expect(onRevised).toHaveBeenCalledWith('run-2');
    onSend.mockRejectedValueOnce(new ApiError(503, 'Planner busy')).mockRejectedValueOnce(new Error('network'));
    fireEvent.change(input(), { target: { value: 'again' } });
    await act(async () => { fireEvent.submit(input().closest('form')!); });
    expect(onSend).toHaveBeenLastCalledWith([{ role: 'user', content: 'add tests' }, { role: 'assistant', content: '**Done**' }], 'again');
    expect(screen.getByRole('alert')).toHaveTextContent('Planner busy');
    fireEvent.change(input(), { target: { value: 'once more' } });
    await act(async () => { fireEvent.submit(input().closest('form')!); });
    expect(screen.getByRole('alert')).toHaveTextContent('The refine agent is unavailable.');
    fireEvent.click(toggle);
    expect(screen.queryByText('Feature X')).toBeNull();
  });

  it('holds proposals for consent and applies, retries or discards them', async () => {
    const onApply = vi.fn();
    const { onSend, onRevised, input } = setup({ onApply, defaultOpen: true });
    onSend.mockResolvedValueOnce({ reply: 'Proposal one', run: 'ignored', proposal: 'p1' })
      .mockResolvedValueOnce({ reply: 'Just an answer', run: 'ignored', proposal: null })
      .mockResolvedValueOnce({ reply: 'Proposal two', run: 'ignored', proposal: 'p2' });
    for (const message of ['first', 'question', 'second']) {
      fireEvent.change(input(), { target: { value: message } });
      await act(async () => { fireEvent.submit(input().closest('form')!); });
    }
    expect(onRevised).not.toHaveBeenCalled();
    expect(screen.getAllByText('The planner proposed a revised plan.')).toHaveLength(2);
    const [applyFirst, applySecond] = screen.getAllByRole('button', { name: 'Apply to plan' });

    const apply = deferred<string>();
    onApply.mockReturnValueOnce(apply.promise).mockRejectedValueOnce(new ApiError(409, 'Plan changed'))
      .mockRejectedValueOnce('opaque').mockResolvedValueOnce('run-p1');
    fireEvent.click(applyFirst);
    expect(screen.getAllByRole('button', { name: 'Discard' })[0]).toBeDisabled();
    await act(async () => apply.reject(new ApiError(500, 'Save failed')));
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Apply to plan' })[0]); });
    expect(screen.getByRole('alert')).toHaveTextContent('Plan changed');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Apply to plan' })[0]); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not apply the change.');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Apply to plan' })[0]); });
    expect(onApply).toHaveBeenLastCalledWith('p1');
    expect(onRevised).toHaveBeenCalledWith('run-p1');
    expect(screen.getByText('✓ Applied to the plan.')).toBeInTheDocument();
    expect(applySecond).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByText(/Change discarded/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply to plan' })).toBeNull();
  });
});
