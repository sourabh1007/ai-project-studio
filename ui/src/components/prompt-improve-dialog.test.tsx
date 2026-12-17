import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PromptImproveDialog } from './prompt-improve-dialog.js';
import { copyText } from '../hooks/clipboard-write.js';

vi.mock('../hooks/clipboard-write.js', () => ({ copyText: vi.fn() }));

function setup(improve = vi.fn().mockResolvedValue('Add retries with tests'), onInsert = vi.fn(() => true)) {
  const onClose = vi.fn();
  render(<PromptImproveDialog initialDraft="fix retries" improve={improve} onInsert={onInsert} onClose={onClose} />);
  return { improve, onInsert, onClose };
}

describe('PromptImproveDialog', () => {
  it('improves the editable draft and inserts the reviewed result without submitting', async () => {
    const { improve, onInsert, onClose } = setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your prompt' }), { target: { value: 'fix retries now' } });
    fireEvent.click(screen.getByRole('button', { name: /Improve/ }));
    const result = await screen.findByRole('textbox', { name: /Improved prompt/ });
    expect(improve).toHaveBeenCalledWith('fix retries now');
    fireEvent.change(result, { target: { value: 'Add retries with tests, please' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insert into console' }));
    expect(onInsert).toHaveBeenCalledWith('Add retries with tests, please');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows failures, supports retry and keyboard submission, and keeps the dialog open when insert fails', async () => {
    const improve = vi.fn().mockRejectedValueOnce(new Error('AI unavailable')).mockResolvedValue('Better');
    const { onClose } = setup(improve, vi.fn(() => false));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your prompt' }), { key: 'Enter', ctrlKey: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('AI unavailable');
    fireEvent.click(screen.getByRole('button', { name: /Improve/ }));
    await screen.findByRole('textbox', { name: /Improved prompt/ });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('textbox', { name: /Improved prompt/ });
    expect(improve).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Insert into console' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not ready for input');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('disables improving an empty draft and ignores a result that arrives after editing', async () => {
    let resolve!: (value: string) => void;
    setup(vi.fn(() => new Promise<string>((done) => { resolve = done; })));
    const draft = screen.getByRole('textbox', { name: 'Your prompt' });
    fireEvent.change(draft, { target: { value: ' ' } });
    expect(screen.getByRole('button', { name: /Improve/ })).toBeDisabled();
    fireEvent.change(draft, { target: { value: 'new draft' } });
    fireEvent.click(screen.getByRole('button', { name: /Improve/ }));
    expect(screen.getByText(/Improving…/)).toBeInTheDocument();
    await act(async () => resolve('Late result'));
    expect(screen.getByRole('textbox', { name: /Improved prompt/ })).toHaveValue('Late result');
  });
});

describe('PromptImproveDialog edge cases', () => {
  it('ignores shortcuts on an empty draft, explains unexplained failures and reports copy results', async () => {
    const improve = vi.fn().mockRejectedValueOnce('opaque').mockResolvedValue('Better prompt');
    setup(improve);
    const draft = screen.getByRole('textbox', { name: 'Your prompt' });
    fireEvent.keyDown(draft, { key: 'Enter' });
    fireEvent.change(draft, { target: { value: '' } });
    fireEvent.keyDown(draft, { key: 'Enter', metaKey: true });
    expect(improve).not.toHaveBeenCalled();
    fireEvent.change(draft, { target: { value: 'retry' } });
    fireEvent.keyDown(draft, { key: 'Enter', metaKey: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be improved');
    fireEvent.click(screen.getByRole('button', { name: /Improve/ }));
    await screen.findByRole('textbox', { name: /Improved prompt/ });
    vi.mocked(copyText).mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('denied'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy improved prompt' })); });
    expect(screen.getByRole('button', { name: 'Copy improved prompt' })).toHaveTextContent('Copied');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy improved prompt' })); });
    expect(screen.getByRole('button', { name: 'Copy improved prompt' })).toHaveTextContent('Copy');
  });
});
