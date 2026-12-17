import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { PrCommentThread } from '../../lib/types.js';
import {
  CommentableDiff,
  PrCommentsPanel,
  usePrComments,
  type PrCommentsController,
} from './pr-comments.js';

function thread(overrides: Partial<PrCommentThread> & { id: string }): PrCommentThread {
  return {
    path: 'src/a.cs',
    line: 3,
    status: 'active',
    comments: [{ id: `${overrides.id}-c`, author: 'alice', authorAvatarUrl: null, body: 'nit', createdAt: null, reactions: [] }],
    ...overrides,
  };
}

/** Renders a child that consumes the controller so the hook can be exercised. */
function Harness({
  client,
  featureId = 'f1',
  children,
}: {
  client: Partial<ApiClient>;
  featureId?: string;
  children: (c: PrCommentsController) => React.ReactNode;
}) {
  function Inner() {
    const controller = usePrComments(featureId);
    return <>{children(controller)}</>;
  }
  return (
    <ApiProvider value={client as unknown as ApiClient}>
      <Inner />
    </ApiProvider>
  );
}

describe('PrCommentsPanel', () => {
  it('lists loaded threads and the open count', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi
        .fn()
        .mockResolvedValue([
          thread({ id: 't1' }),
          thread({ id: 't2', line: 9, status: 'resolved' }),
        ]),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    expect(await screen.findByText('a.cs:3')).toBeInTheDocument();
    expect(screen.getByText('1 open')).toBeInTheDocument();
  });

  it('renders comment bodies as sanitized Markdown and HTML', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([
        thread({
          id: 't1',
          comments: [
            {
              id: 'c1',
              author: 'alice',
              authorAvatarUrl: null,
              body: [
                '## Violation',
                '',
                '**bold** [docs](https://example.test)',
                '',
                '<details><summary>More</summary><table><tr><td>x</td></tr></table></details>',
                '<script>alert(1)</script>',
              ].join('\n'),
              createdAt: null,
              reactions: [],
            },
          ],
        }),
      ]),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Violation' }),
    ).toBeInTheDocument();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('More').tagName).toBe('SUMMARY');
    expect(document.querySelector('.pr-comment-body script')).toBeNull();
  });

  it('shows an empty state when there are no threads', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    expect(
      await screen.findByText('No comments on this PR yet.'),
    ).toBeInTheDocument();
  });

  it('resolves a thread and reflects the new status', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([thread({ id: 't1' })]),
      setPrReviewCommentStatus: vi
        .fn()
        .mockResolvedValue(thread({ id: 't1', status: 'resolved' })),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resolve' }));
    await waitFor(() =>
      expect(client.setPrReviewCommentStatus).toHaveBeenCalledWith(
        'f1',
        't1',
        'resolved',
      ),
    );
    expect(await screen.findByText('0 open')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reopen' }),
    ).toBeInTheDocument();
  });

  it('adds and toggles an emoji reaction on a comment', async () => {
    const reacted = {
      id: 't1-c', author: null, authorAvatarUrl: null, body: '', createdAt: null,
      reactions: [{ content: 'THUMBS_UP' as const, count: 1, viewerReacted: true }],
    };
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([
        thread({
          id: 't1',
          comments: [{
            id: 't1-c', author: 'alice', authorAvatarUrl: null, body: 'nit',
            createdAt: null, reactions: [],
          }],
        }),
      ]),
      reactPrReviewComment: vi.fn().mockResolvedValue(reacted),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a reaction' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'thumbs up' }));
    await waitFor(() =>
      expect(client.reactPrReviewComment).toHaveBeenCalledWith(
        'f1', 't1', 't1-c', 'THUMBS_UP', true,
      ),
    );
    // The returned reaction now renders as a highlighted pill.
    expect(await screen.findByRole('button', { pressed: true })).toHaveTextContent('👍');
  });

  it('surfaces a load error', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockRejectedValue(new Error('nope')),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    expect(await screen.findByText('nope')).toBeInTheDocument();
  });

  it('surfaces a non-Error load failure as text', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockRejectedValue('service down'),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    expect(await screen.findByText('service down')).toBeInTheDocument();
  });
});

const DIFF = ['@@ -1,1 +1,2 @@', ' ctx', '+added'].join('\n');

describe('CommentableDiff', () => {
  it('posts a comment on the clicked line in place', async () => {
    const created = thread({ id: 'new', line: 2, comments: [] });
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      addPrReviewComment: vi.fn().mockResolvedValue(created),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    // Click the added line (new-side line 2) to open the in-place composer.
    fireEvent.click(await screen.findByLabelText('Comment on line 2'));
    fireEvent.change(screen.getByLabelText('Comment body'), {
      target: { value: 'looks good' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() =>
      expect(client.addPrReviewComment).toHaveBeenCalledWith('f1', {
        path: 'src/a.cs',
        line: 2,
        body: 'looks good',
      }),
    );
  });

  it('closes the composer when Cancel is clicked', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByLabelText('Comment on line 1'));
    expect(screen.getByLabelText('Comment body')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Comment body')).not.toBeInTheDocument();
  });

  it('renders an existing thread inline at its line and loose threads above', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi
        .fn()
        .mockResolvedValue([
          thread({ id: 't1', path: 'src/a.cs', line: 2 }),
          thread({ id: 't2', path: 'src/a.cs', line: 99 }),
          thread({ id: 't3', path: 'src/other.cs', line: 2 }),
        ]),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    // Inline thread on line 2 and the off-diff thread on line 99 both show; the
    // other file's thread does not.
    expect(await screen.findByText('a.cs:2')).toBeInTheDocument();
    expect(screen.getByText('a.cs:99')).toBeInTheDocument();
    expect(screen.queryByText('other.cs:2')).not.toBeInTheDocument();
  });

  it('minimizes an inline thread to an author avatar bubble and expands it back', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi
        .fn()
        .mockResolvedValue([thread({ id: 't1', path: 'src/a.cs', line: 2 })]),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    // The inline thread renders expanded with a Minimize control.
    const minimize = await screen.findByRole('button', {
      name: 'Minimize comment',
    });
    fireEvent.click(minimize);
    // Collapsed: the anchor label is gone, replaced by an avatar bubble.
    expect(screen.queryByText('a.cs:2')).not.toBeInTheDocument();
    const bubble = screen.getByRole('button', {
      name: 'Expand comment from alice',
    });
    fireEvent.click(bubble);
    expect(screen.getByText('a.cs:2')).toBeInTheDocument();
  });

  it('reports when there is no diff to comment on', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff="" />}
      </Harness>,
    );
    expect(
      await screen.findByText(/No diff is available/),
    ).toBeInTheDocument();
  });

  it('shows the full file and lets you comment on a line outside the diff', async () => {
    const created = thread({ id: 'n', path: 'src/a.cs', line: 3, comments: [] });
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      getPrReviewFileContent: vi
        .fn()
        .mockResolvedValue({ path: 'src/a.cs', content: 'ctx\nadded\ntrailer' }),
      addPrReviewComment: vi.fn().mockResolvedValue(created),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Full file' }));
    // Line 3 (trailer) is not part of the bounded diff, but the full-file view
    // makes every line commentable.
    fireEvent.click(await screen.findByLabelText('Comment on line 3'));
    fireEvent.change(screen.getByLabelText('Comment body'), {
      target: { value: 'whole-file note' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() =>
      expect(client.addPrReviewComment).toHaveBeenCalledWith('f1', {
        path: 'src/a.cs',
        line: 3,
        body: 'whole-file note',
      }),
    );
    expect(client.getPrReviewFileContent).toHaveBeenCalledWith('f1', 'src/a.cs');
  });

  it('shows existing threads inline in the full-file view', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi
        .fn()
        .mockResolvedValue([thread({ id: 't1', path: 'src/a.cs', line: 3 })]),
      getPrReviewFileContent: vi
        .fn()
        .mockResolvedValue({ path: 'src/a.cs', content: 'ctx\nadded\ntrailer' }),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Full file' }));
    expect(await screen.findByText('a.cs:3')).toBeInTheDocument();
  });

  it('shows additions and deletions in full context without shifting comment anchors', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      getPrReviewFileContent: vi.fn().mockResolvedValue({
        path: 'src/a.cs', content: 'before\nnew\nafter',
      }),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={'@@ -2 +2 @@\n-old\n+new'} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Full file' }));
    const added = await screen.findByLabelText('Comment on line 2');
    expect(added).toHaveClass('cg-diff-add');
    expect(added.querySelector('.cg-diff-marker')).toHaveTextContent('+');
    const removed = screen.getByText('old').closest('.cg-diff-line');
    expect(removed).toHaveClass('cg-diff-del');
    expect(removed).not.toHaveAttribute('role', 'button');
    expect(removed?.querySelector('.cg-diff-marker')).toHaveTextContent('−');
    expect(screen.getByLabelText('Comment on line 1')).toHaveClass('cg-diff-ctx');
    expect(screen.getByLabelText('Comment on line 3')).toHaveTextContent('after');
    fireEvent.click(screen.getByLabelText('Comment on line 3'));
    expect(screen.getByRole('form', { name: 'Comment on line 3' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Diff' }));
    expect(screen.queryByText('before')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Full file' }));
    expect(screen.getByText('before')).toBeInTheDocument();
    expect(client.getPrReviewFileContent).toHaveBeenCalledTimes(1);
  });

  it('reports when the full file cannot be read', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      getPrReviewFileContent: vi
        .fn()
        .mockResolvedValue({ path: 'src/a.cs', content: null }),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Full file' }));
    expect(
      await screen.findByText(/full file couldn.t be read/i),
    ).toBeInTheDocument();
  });

  it('shows an error and retries loading the full file', async () => {
    const getContent = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ path: 'src/a.cs', content: 'a\nb' });
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      getPrReviewFileContent: getContent,
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Full file' }));
    expect(await screen.findByText('boom')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Comment on line 1')).toBeInTheDocument();
    expect(getContent).toHaveBeenCalledTimes(2);
  });
});

describe('usePrComments mutations', () => {
  it('appends a created thread and reports add failures', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([thread({ id: 't1' })]),
      addPrReviewComment: vi
        .fn()
        .mockResolvedValueOnce(thread({ id: 't2', path: null, line: null }))
        .mockRejectedValueOnce(new Error('denied'))
        .mockRejectedValueOnce('offline'),
    };
    const results: Array<PrCommentThread | null> = [];
    render(
      <Harness client={client}>
        {(c) => (
          <>
            <PrCommentsPanel comments={c} />
            <button type="button" onClick={() => void c.add({ body: 'hi' }).then((r) => results.push(r))}>
              add
            </button>
          </>
        )}
      </Harness>,
    );
    await screen.findByText('a.cs:3');
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    expect(await screen.findByText('PR discussion')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    expect(await screen.findByText('denied')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    expect(await screen.findByText('offline')).toBeInTheDocument();
    expect(results.map((r) => r?.id ?? null)).toEqual(['t2', null, null]);
  });

  it('updates only the targeted thread and reports status failures', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi
        .fn()
        .mockResolvedValue([thread({ id: 't1' }), thread({ id: 't2', line: null, status: 'resolved' })]),
      setPrReviewCommentStatus: vi
        .fn()
        .mockResolvedValueOnce(thread({ id: 't2', line: null, status: 'active' }))
        .mockRejectedValueOnce(new Error('locked'))
        .mockRejectedValueOnce('gone'),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen' }));
    expect(await screen.findByText('2 open')).toBeInTheDocument();
    expect(screen.getByText('a.cs')).toBeInTheDocument();
    const [first] = screen.getAllByRole('button', { name: 'Resolve' });
    fireEvent.click(first);
    expect(await screen.findByText('locked')).toBeInTheDocument();
    fireEvent.click(first);
    expect(await screen.findByText('gone')).toBeInTheDocument();
  });

  it('toggles existing reactions on the right comment and reports failures', async () => {
    const comment = (id: string, reactions: PrCommentThread['comments'][number]['reactions'] = []) => ({
      id, author: null, authorAvatarUrl: null, body: id, createdAt: null, reactions,
    });
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([
        thread({
          id: 't1',
          comments: [
            comment('c1', [{ content: 'HEART', count: 2, viewerReacted: true }]),
            comment('c2'),
          ],
        }),
        thread({ id: 't2', line: 8, comments: [comment('c3')] }),
      ]),
      reactPrReviewComment: vi
        .fn()
        .mockResolvedValueOnce(comment('c1', [{ content: 'HEART', count: 1, viewerReacted: false }]))
        .mockResolvedValueOnce(comment('c1', []))
        .mockRejectedValueOnce(new Error('rate limited'))
        .mockRejectedValueOnce('nope'),
    };
    render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    expect(await screen.findAllByText('Someone')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: /❤/, pressed: true }));
    await waitFor(() =>
      expect(client.reactPrReviewComment).toHaveBeenCalledWith('f1', 't1', 'c1', 'HEART', false),
    );
    expect(await screen.findByRole('button', { name: /❤/, pressed: false })).toHaveTextContent('1');
    const [firstAdd] = screen.getAllByRole('button', { name: 'Add a reaction' });
    fireEvent.click(firstAdd);
    fireEvent.click(screen.getByRole('menuitem', { name: 'heart' }));
    await waitFor(() =>
      expect(client.reactPrReviewComment).toHaveBeenLastCalledWith('f1', 't1', 'c1', 'HEART', true),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: /❤/ })).not.toBeInTheDocument());
    fireEvent.click(firstAdd);
    fireEvent.click(screen.getByRole('menuitem', { name: 'eyes' }));
    expect(await screen.findByText('rate limited')).toBeInTheDocument();
    fireEvent.click(firstAdd);
    fireEvent.click(screen.getByRole('menuitem', { name: 'rocket' }));
    expect(await screen.findByText('nope')).toBeInTheDocument();
  });

  it('ignores a list response that arrives after unmount', async () => {
    let reject!: (err: unknown) => void;
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockReturnValue(new Promise((_, rej) => { reject = rej; })),
    };
    const view = render(
      <Harness client={client}>
        {(c) => <PrCommentsPanel comments={c} />}
      </Harness>,
    );
    expect(screen.getByText('Loading comments…')).toBeInTheDocument();
    view.unmount();
    reject(new Error('late'));
    await Promise.resolve();
    expect(screen.queryByText('late')).not.toBeInTheDocument();
  });
});

describe('CommentableDiff interactions', () => {
  const MULTI = ['@@ -1,3 +1,3 @@', ' first', '-gone', '+', '+third'].join('\n');

  it('toggles the composer with the keyboard and by clicking the same line', async () => {
    const client: Partial<ApiClient> = { listPrReviewComments: vi.fn().mockResolvedValue([]) };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={MULTI} focusLine={2} />}
      </Harness>,
    );
    const line = await screen.findByLabelText('Comment on line 2');
    expect(line).toHaveClass('cg-diff-focus');
    expect(line.querySelector('.cg-diff-code')).toHaveTextContent('');
    fireEvent.keyDown(line, { key: 'a' });
    expect(screen.queryByLabelText('Comment body')).not.toBeInTheDocument();
    fireEvent.keyDown(line, { key: 'Enter' });
    expect(screen.getByLabelText('Comment body')).toBeInTheDocument();
    fireEvent.keyDown(line, { key: ' ' });
    expect(screen.queryByLabelText('Comment body')).not.toBeInTheDocument();
    fireEvent.click(line);
    fireEvent.click(line);
    expect(screen.queryByLabelText('Comment body')).not.toBeInTheDocument();
  });

  it('scrolls the focused line into view when supported', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const client: Partial<ApiClient> = { listPrReviewComments: vi.fn().mockResolvedValue([]) };
      render(
        <Harness client={client}>
          {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={MULTI} focusLine={3} />}
        </Harness>,
      );
      await screen.findByLabelText('Comment on line 3');
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('keeps the composer open when posting fails and ignores empty shortcut submits', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      addPrReviewComment: vi.fn().mockRejectedValue(new Error('cannot post')),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByLabelText('Comment on line 2'));
    const body = screen.getByLabelText('Comment body');
    fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true });
    expect(client.addPrReviewComment).not.toHaveBeenCalled();
    fireEvent.change(body, { target: { value: 'note' } });
    fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true });
    expect(await screen.findByText('cannot post')).toBeInTheDocument();
    expect(screen.getByLabelText('Comment body')).toHaveValue('note');
  });

  it('acts on inline and file-level threads and collapses multi-comment threads', async () => {
    const two = [
      { id: 'a', author: null, authorAvatarUrl: null, body: '', createdAt: null, reactions: [] },
      { id: 'b', author: 'bob', authorAvatarUrl: null, body: 'second', createdAt: null, reactions: [] },
    ];
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([
        thread({ id: 'inline1', line: 2, comments: two }),
        thread({ id: 'inline2', line: 2 }),
        thread({ id: 'empty', line: 1, comments: [] }),
        thread({ id: 'file', line: null }),
      ]),
      setPrReviewCommentStatus: vi
        .fn()
        .mockImplementation((_f: string, id: string, status: PrCommentThread['status']) =>
          Promise.resolve(thread({ id, line: id === 'file' ? null : 2, status })),
        ),
      reactPrReviewComment: vi.fn().mockResolvedValue({
        id: 'x', author: null, authorAvatarUrl: null, body: '', createdAt: null, reactions: [],
      }),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    expect(await screen.findByText('a.cs')).toBeInTheDocument();
    expect(screen.getAllByText('a.cs:2')).toHaveLength(2);
    const resolves = screen.getAllByRole('button', { name: 'Resolve' });
    fireEvent.click(resolves[0]);
    await waitFor(() =>
      expect(client.setPrReviewCommentStatus).toHaveBeenCalledWith('f1', 'file', 'resolved'),
    );
    fireEvent.click(resolves[3]);
    await waitFor(() =>
      expect(client.setPrReviewCommentStatus).toHaveBeenCalledWith('f1', 'inline2', 'resolved'),
    );
    const adds = screen.getAllByRole('button', { name: 'Add a reaction' });
    fireEvent.click(adds[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'laugh' }));
    fireEvent.click(adds[adds.length - 1]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'hooray' }));
    await waitFor(() => expect(client.reactPrReviewComment).toHaveBeenCalledTimes(2));

    const minimize = screen.getAllByRole('button', { name: 'Minimize comment' });
    fireEvent.click(minimize[0]);
    fireEvent.click(minimize[1]);
    const someone = screen.getAllByRole('button', { name: 'Expand comment from Someone' });
    expect(someone[0]).toHaveAttribute('title', 'Someone');
    expect(someone[1]).toHaveAttribute('title', 'Someone');
    expect(someone[1]).toHaveTextContent('2');
  });

  it('loads the full file only once even when the tab is clicked again mid-load', async () => {
    let resolve!: (v: { path: string; content: string | null }) => void;
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      getPrReviewFileContent: vi.fn().mockReturnValue(new Promise((r) => { resolve = r; })),
    };
    render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    const tab = await screen.findByRole('tab', { name: 'Full file' });
    fireEvent.click(tab);
    fireEvent.click(tab);
    expect(screen.getByText('Loading full file…')).toBeInTheDocument();
    resolve({ path: 'src/a.cs', content: '' });
    expect(await screen.findByText('This file is empty.')).toBeInTheDocument();
    expect(client.getPrReviewFileContent).toHaveBeenCalledTimes(1);
  });

  it('reports non-Error full-file failures and hides the mode switch without a feature id', async () => {
    const client: Partial<ApiClient> = {
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      getPrReviewFileContent: vi.fn().mockRejectedValue('unreadable'),
    };
    const view = render(
      <Harness client={client}>
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Full file' }));
    expect(await screen.findByText('unreadable')).toBeInTheDocument();
    view.unmount();

    render(
      <Harness client={client} featureId="">
        {(c) => <CommentableDiff comments={c} path="src/a.cs" diff={DIFF} />}
      </Harness>,
    );
    expect(await screen.findByLabelText('Comment on line 2')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });
});