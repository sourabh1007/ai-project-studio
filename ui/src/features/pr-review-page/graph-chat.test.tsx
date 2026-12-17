import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChangeGraphAnnotations } from '../../lib/types.js';
import { FindingChat, GraphChat, type GraphChatReply } from './graph-chat.js';

beforeAll(() => {
  // jsdom does not implement element scrolling.
  Element.prototype.scrollTo ??= () => undefined;
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const annotations: ChangeGraphAnnotations = {
  highlight: ['src/A.cs'],
  focusFlow: [],
  notes: [],
};

describe('GraphChat', () => {
  it('asks for an overview once on open and renders the markdown answer', async () => {
    const onSend = vi.fn().mockResolvedValue({ answer: '**Two** modules changed.', annotations });
    const onAnnotations = vi.fn();
    render(
      <StrictMode>
        <GraphChat category="code" onSend={onSend} onAnnotations={onAnnotations} onClose={vi.fn()} />
      </StrictMode>,
    );
    expect(screen.getByRole('dialog', { name: 'Explain the code change graph' })).toBeInTheDocument();
    expect(await screen.findByText('Two')).toHaveProperty('tagName', 'STRONG');
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toEqual([
      { role: 'user', content: expect.stringContaining('brief overview') },
    ]);
    expect(onAnnotations).toHaveBeenCalledWith(annotations);
  });

  it('sends follow-up questions with the running conversation', async () => {
    const onSend = vi
      .fn()
      .mockResolvedValueOnce({ answer: 'Overview' })
      .mockResolvedValueOnce({ answer: 'Because of X' });
    const onAnnotations = vi.fn();
    render(<GraphChat category="test" onSend={onSend} onAnnotations={onAnnotations} onClose={vi.fn()} />);
    await screen.findByText('Overview');
    expect(onAnnotations).toHaveBeenLastCalledWith(null);
    const input = screen.getByLabelText('Ask a question about this diagram');
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: ' Why? ' } });
    fireEvent.click(send);
    expect(input).toHaveValue('');
    expect(await screen.findByText('Because of X')).toBeInTheDocument();
    expect(screen.getByText('Why?')).toBeInTheDocument();
    expect(onSend.mock.calls[1][0]).toEqual([
      { role: 'user', content: expect.any(String) },
      { role: 'assistant', content: 'Overview' },
      { role: 'user', content: 'Why?' },
    ]);
  });

  it('ignores submissions while a reply is pending', async () => {
    const pending = deferred<GraphChatReply>();
    const onSend = vi.fn().mockReturnValue(pending.promise);
    const { container } = render(<GraphChat category="code" onSend={onSend} onClose={vi.fn()} />);
    expect(container.querySelector('.cg-chat-typing')).toBeInTheDocument();
    const input = screen.getByLabelText('Ask a question about this diagram');
    fireEvent.change(input, { target: { value: 'Too soon' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ answer: 'Done' }));
    expect(container.querySelector('.cg-chat-typing')).not.toBeInTheDocument();
  });

  it('shows errors and drops the unanswered question', async () => {
    const onSend = vi
      .fn()
      .mockRejectedValueOnce(new Error('model offline'))
      .mockRejectedValueOnce('rate limited');
    render(<GraphChat category="code" onSend={onSend} onClose={vi.fn()} />);
    expect(await screen.findByText('model offline')).toBeInTheDocument();
    expect(screen.queryByText(/brief overview/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Ask a question about this diagram'), {
      target: { value: 'Retry?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('rate limited')).toBeInTheDocument();
    expect(screen.queryByText('Retry?')).not.toBeInTheDocument();
  });

  it('closes from the header button', async () => {
    const onClose = vi.fn();
    render(<GraphChat category="code" onSend={vi.fn().mockResolvedValue({ answer: 'a' })} onClose={onClose} />);
    await screen.findByText('a');
    fireEvent.click(screen.getByRole('button', { name: 'Close chat' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('FindingChat', () => {
  function renderFinding(props: Partial<Parameters<typeof FindingChat>[0]> = {}) {
    const onSend = vi.fn().mockResolvedValue({ answer: 'It leaks a handle.' });
    const onClose = vi.fn();
    render(
      <StrictMode>
        <FindingChat
          finding="Stream is never disposed"
          filePath="src/A.cs"
          category="code"
          onSend={onSend}
          onClose={onClose}
          {...props}
        />
      </StrictMode>,
    );
    return { onSend, onClose };
  }

  it('explains the finding on open and supports follow-ups and fixes', async () => {
    const onSend = vi
      .fn()
      .mockResolvedValueOnce({ answer: 'It leaks a handle.' })
      .mockResolvedValueOnce({ answer: 'Wrap it in using.' })
      .mockResolvedValueOnce({ answer: 'Only on errors.' });
    const { onClose } = renderFinding({ onSend });
    expect(screen.getByRole('dialog', { name: 'Discuss finding in code review' })).toBeInTheDocument();
    expect(await screen.findByText('It leaks a handle.')).toBeInTheDocument();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0][0].content).toContain('`src/A.cs`');
    expect(onSend.mock.calls[0][0][0].content).toContain('"Stream is never disposed"');
    expect(screen.queryByRole('button', { name: 'Comment on PR' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ask AI to fix' }));
    expect(await screen.findByText('Wrap it in using.')).toBeInTheDocument();
    expect(onSend.mock.calls[1][0].at(-1).content).toMatch(/Propose a concrete fix/);

    const input = screen.getByLabelText('Ask a question about this finding');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.change(input, { target: { value: 'Always?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Only on errors.')).toBeInTheDocument();
    expect(onSend).toHaveBeenCalledTimes(3);

    fireEvent.click(screen.getByRole('button', { name: 'Close discussion' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('ignores submissions while busy and reports send failures', async () => {
    const pending = deferred<GraphChatReply>();
    const onSend = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('nope'))
      .mockRejectedValueOnce('denied');
    renderFinding({ onSend });
    const input = screen.getByLabelText('Ask a question about this finding');
    fireEvent.change(input, { target: { value: 'Wait' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ answer: 'First' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI to fix' }));
    expect(await screen.findByText('nope')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'Again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('denied')).toBeInTheDocument();
    expect(screen.getByText('First')).toBeInTheDocument();
  });

  it('posts the finding as a PR comment', async () => {
    const pending = deferred<boolean>();
    const onComment = vi.fn().mockReturnValue(pending.promise);
    renderFinding({ onComment });
    await screen.findByText('It leaks a handle.');
    fireEvent.click(screen.getByRole('button', { name: 'Comment on PR' }));
    expect(screen.getByRole('button', { name: 'Posting…' })).toBeDisabled();
    await act(async () => pending.resolve(true));
    expect(screen.getByRole('button', { name: '✓ Commented on PR' })).toBeDisabled();
    expect(onComment).toHaveBeenCalledWith('Stream is never disposed');
  });

  it('reports when the comment could not be posted', async () => {
    const onComment = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('forbidden'))
      .mockRejectedValueOnce('offline');
    renderFinding({ onComment });
    await screen.findByText('It leaks a handle.');
    const button = screen.getByRole('button', { name: 'Comment on PR' });
    fireEvent.click(button);
    expect(await screen.findByText('Could not post the comment on the pull request.')).toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText('forbidden')).toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText('offline')).toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
  });
});
