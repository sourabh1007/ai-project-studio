import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import type { ChangeGraphNode, PrReview } from '../../lib/types.js';
import { PrReviewPage } from './pr-review-page.js';

const review: PrReview = {
  featureId: 'f1',
  repoId: 'r1',
  pull: { number: 7, title: 'Add approval', url: 'https://example.test/pr/7' },
  worktreePath: 'C:\\work\\pr-7',
  headSha: 'abc1234def5678',
  baseBranch: 'main',
  description: 'desc',
  problemStatement: {
    status: 'ready',
    metaSessionId: null,
    usage: null,
    failure: null,
    activity: [],
    generatedAt: null,
    content: 'Problem',
    sufficient: true,
  },
  changeGraph: {
    status: 'ready',
    metaSessionId: null,
    usage: null,
    failure: null,
    activity: [],
    generatedAt: null,
    projects: [],
    nodes: [],
    edges: [],
  },
  changedFiles: 0,
  timestamps: {
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
  },
};

function renderPage(client: Partial<ApiClient>, liveReview: PrReview = review) {
  return render(
    <ApiProvider value={client as ApiClient}>
      <PrReviewPage featureId="f1" liveReview={liveReview} />
    </ApiProvider>,
  );
}

describe('PrReviewPage approval', () => {
  it('approves the pull request and disables the button', async () => {
    const client: Partial<ApiClient> = {
      getPrReview: vi.fn().mockResolvedValue(review),
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      approvePrReview: vi.fn().mockResolvedValue({
        approved: true,
        state: 'approved',
      }),
    };
    renderPage(client);

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }));

    await waitFor(() =>
      expect(client.approvePrReview).toHaveBeenCalledWith('f1', { expectedHeadSha: review.headSha }),
    );
    expect(
      await screen.findByRole('button', { name: /Approved/ }),
    ).toBeDisabled();
  });

  it('shows an already-approved label when the reviewer had approved', async () => {
    const client: Partial<ApiClient> = {
      getPrReview: vi.fn().mockResolvedValue(review),
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      approvePrReview: vi.fn().mockResolvedValue({
        approved: true,
        state: 'approved',
        alreadyApproved: true,
      }),
    };
    renderPage(client);

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }));

    expect(
      await screen.findByRole('button', { name: /Already approved/ }),
    ).toBeDisabled();
  });

  it('surfaces approval failures inline', async () => {
    const client: Partial<ApiClient> = {
      getPrReview: vi.fn().mockResolvedValue(review),
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      approvePrReview: vi.fn().mockRejectedValue(new Error('approval failed')),
    };
    renderPage(client);

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }));

    expect(await screen.findByText('approval failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).not.toBeDisabled();
  });

  it('shows warm metasession token usage even when cost is unavailable', async () => {
    const client: Partial<ApiClient> = {
      getPrReview: vi.fn().mockResolvedValue({
        ...review,
        problemStatement: {
          ...review.problemStatement,
          usage: {
            sessionId: 'warm-1',
            inputTokens: 1200,
            outputTokens: 30,
            nanoAiu: null,
            credits: null,
          },
        },
      }),
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      approvePrReview: vi.fn(),
    };
    renderPage(client, {
      ...review,
      problemStatement: {
        ...review.problemStatement,
        usage: {
          sessionId: 'warm-1',
          inputTokens: 1200,
          outputTokens: 30,
          nanoAiu: null,
          credits: null,
        },
      },
    });

    expect(await screen.findByText((text) => text.includes('cost unavailable'))).toBeInTheDocument();
    expect(screen.getByText((text) => text.includes('1.2K in') && text.includes('30 out'))).toBeInTheDocument();
  });

  it('shows when warm metasession usage is entirely unavailable', async () => {
    const client: Partial<ApiClient> = {
      getPrReview: vi.fn().mockResolvedValue({
        ...review,
        problemStatement: {
          ...review.problemStatement,
          usage: {
            sessionId: 'warm-1',
            inputTokens: null,
            outputTokens: null,
            nanoAiu: null,
            credits: null,
          },
        },
      }),
      listPrReviewComments: vi.fn().mockResolvedValue([]),
      approvePrReview: vi.fn(),
    };
    renderPage(client, {
      ...review,
      problemStatement: {
        ...review.problemStatement,
        usage: {
          sessionId: 'warm-1',
          inputTokens: null,
          outputTokens: null,
          nanoAiu: null,
          credits: null,
        },
      },
    });

    expect(await screen.findByText((text) => text.includes('Usage unavailable'))).toBeInTheDocument();
  });
});

beforeAll(() => {
  // jsdom does not implement element scrolling.
  Element.prototype.scrollTo ??= () => undefined;
});

afterEach(() => {
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function graphNode(o: Partial<ChangeGraphNode> & { path: string }): ChangeGraphNode {
  return {
    projectId: 'p',
    module: null,
    category: 'code',
    kind: 'changed',
    changeKind: 'modified',
    diff: '@@ -1 +1 @@\n-old\n+new',
    whatItDoes: '',
    whatChanged: '',
    review: [],
    ...o,
  };
}

const graphReview: PrReview = {
  ...review,
  changeGraph: {
    ...review.changeGraph,
    projects: [{ id: 'p', name: 'App', path: null }],
    nodes: [
      graphNode({ path: 'src/A.cs' }),
      graphNode({ path: 'tests/ATest.cs', category: 'test' }),
    ],
  },
};

function baseClient(overrides: Partial<ApiClient> = {}): Partial<ApiClient> {
  return {
    getPrReview: vi.fn().mockResolvedValue(review),
    listPrReviewComments: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function page(client: Partial<ApiClient>, props: { featureId?: string; liveReview?: PrReview; focusFile?: { path: string } | null } = {}) {
  return (
    <ApiProvider value={client as ApiClient}>
      <PrReviewPage featureId={props.featureId ?? 'f1'} liveReview={props.liveReview} focusFile={props.focusFile} />
    </ApiProvider>
  );
}

describe('PrReviewPage loading', () => {
  it('shows a ticking loading indicator until the review arrives', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pending = deferred<PrReview>();
    const client = baseClient({ getPrReview: vi.fn().mockReturnValue(pending.promise) });
    render(page(client));
    expect(screen.getByText('Loading review…')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(screen.getByLabelText('Elapsed time')).toHaveTextContent('1:01');
    await act(async () => pending.resolve({ ...review, baseBranch: null, changedFiles: null }));
    expect(screen.getByRole('link', { name: '#7 Add approval' })).toBeInTheDocument();
    expect(screen.queryByText(/base /)).not.toBeInTheDocument();
    expect(screen.queryByText(/files changed/)).not.toBeInTheDocument();
    expect(screen.queryByText('Loading review…')).not.toBeInTheDocument();
  });

  it('keeps waiting quietly when the review does not exist yet', async () => {
    const client = baseClient({ getPrReview: vi.fn().mockRejectedValue(new ApiError(404, 'missing')) });
    render(page(client));
    await waitFor(() => expect(client.getPrReview).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText('missing')).not.toBeInTheDocument();
    expect(screen.getByText('Loading review…')).toBeInTheDocument();
  });

  it('surfaces other load failures', async () => {
    const client = baseClient({ getPrReview: vi.fn().mockRejectedValue(new Error('server error')) });
    const view = render(page(client));
    expect(await screen.findByText('server error')).toBeInTheDocument();
    expect(screen.queryByText('Loading review…')).not.toBeInTheDocument();
    view.unmount();
    render(page(baseClient({ getPrReview: vi.fn().mockRejectedValue('offline') })));
    expect(await screen.findByText('offline')).toBeInTheDocument();
  });

  it('ignores load results that arrive after unmount', async () => {
    const ok = deferred<PrReview>();
    const bad = deferred<PrReview>();
    const first = render(page(baseClient({ getPrReview: vi.fn().mockReturnValue(ok.promise) })));
    first.unmount();
    const second = render(page(baseClient({ getPrReview: vi.fn().mockReturnValue(bad.promise) })));
    second.unmount();
    await act(async () => {
      ok.resolve(review);
      bad.reject(new Error('late'));
    });
    expect(screen.queryByText('late')).not.toBeInTheDocument();
  });

  it('adopts live review updates pushed by the host', async () => {
    const client = baseClient();
    const view = render(page(client, { liveReview: review }));
    view.rerender(page(client, { liveReview: { ...review, problemStatement: { ...review.problemStatement, content: 'Live problem' } } }));
    expect(await screen.findByText('Live problem')).toBeInTheDocument();
  });
});

describe('PrReviewPage steps', () => {
  it('shows progress, activity and polls while steps are still running', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running: PrReview = {
      ...review,
      problemStatement: { ...review.problemStatement, status: 'pending', content: null, activity: [] },
      changeGraph: { ...review.changeGraph, status: 'generating', activity: ['Reading diff', 'Grouping files'] },
    };
    const done: PrReview = { ...review, problemStatement: { ...review.problemStatement, content: 'Polled problem' } };
    const getPrReview = vi
      .fn()
      .mockResolvedValueOnce(running)
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(done);
    const client = baseClient({ getPrReview });
    const view = render(page(client, { liveReview: running }));
    expect(screen.getByText('Queued…')).toBeInTheDocument();
    expect(screen.getByText('Analyzing…')).toBeInTheDocument();
    expect(screen.getByRole('log', { name: 'Metasession activity' })).toHaveTextContent('Grouping files');
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.queryByText('blip')).not.toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(await screen.findByText('Polled problem')).toBeInTheDocument();
    expect(getPrReview).toHaveBeenCalledTimes(3);
    view.unmount();
  });

  it('drops a poll response that arrives after the page stops polling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running: PrReview = {
      ...review,
      problemStatement: { ...review.problemStatement, status: 'generating', activity: [] },
    };
    const late = deferred<PrReview>();
    const getPrReview = vi.fn().mockResolvedValueOnce(running).mockReturnValueOnce(late.promise);
    const view = render(page(baseClient({ getPrReview }), { liveReview: running }));
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(getPrReview).toHaveBeenCalledTimes(2);
    view.unmount();
    await act(async () => late.resolve(review));
  });

  it('keeps the activity log pinned only while the reader is at the bottom', async () => {
    const withLines = (activity: string[]): PrReview => ({
      ...review,
      problemStatement: { ...review.problemStatement, status: 'failed', activity, content: null },
    });
    const client = baseClient({ getPrReview: vi.fn().mockReturnValue(new Promise(() => undefined)) });
    const view = render(page(client, { liveReview: withLines(['one']) }));
    const log = screen.getByRole('log');
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 500 });
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 });
    log.scrollTop = 0;
    fireEvent.scroll(log);
    view.rerender(page(client, { liveReview: withLines(['one', 'two']) }));
    expect(log.scrollTop).toBe(0);
    log.scrollTop = 400;
    fireEvent.scroll(log);
    view.rerender(page(client, { liveReview: withLines(['one', 'two', 'three']) }));
    expect(screen.getByRole('log')).toHaveTextContent('three');
    await act(async () => undefined);
  });

  it('reports failures and retries each step', async () => {
    const failed: PrReview = {
      ...review,
      problemStatement: {
        ...review.problemStatement,
        status: 'failed',
        failure: { message: 'Model timed out' } as PrReview['problemStatement']['failure'],
        content: null,
      },
      changeGraph: {
        ...review.changeGraph,
        status: 'failed',
        failure: { message: 'Diff too large' } as PrReview['changeGraph']['failure'],
      },
    };
    const retryStep = deferred<PrReview>();
    const client = baseClient({
      getPrReview: vi.fn().mockResolvedValue(failed),
      retryPrReviewStep: vi
        .fn()
        .mockReturnValueOnce(retryStep.promise)
        .mockRejectedValueOnce(new Error('retry failed'))
        .mockRejectedValueOnce('retry offline'),
    });
    render(page(client, { liveReview: failed }));
    expect(screen.getByText('Model timed out')).toBeInTheDocument();
    expect(screen.getByText('Diff too large')).toBeInTheDocument();
    const [problemRetry, graphRetry] = screen.getAllByRole('button', { name: /Retry/ });
    fireEvent.click(problemRetry);
    expect(screen.getByRole('button', { name: /Retrying…/ })).toBeDisabled();
    expect(client.retryPrReviewStep).toHaveBeenCalledWith('f1', 'problemStatement');
    await act(async () => retryStep.resolve({ ...failed, problemStatement: review.problemStatement }));
    expect(screen.queryByText('Model timed out')).not.toBeInTheDocument();
    fireEvent.click(graphRetry);
    expect(await screen.findByText('retry failed')).toBeInTheDocument();
    expect(client.retryPrReviewStep).toHaveBeenLastCalledWith('f1', 'changeGraph');
    fireEvent.click(graphRetry);
    expect(await screen.findByText('retry offline')).toBeInTheDocument();
  });

  it('notes an insufficient description and shows credit usage', async () => {
    const thin: PrReview = {
      ...review,
      problemStatement: {
        ...review.problemStatement,
        sufficient: false,
        content: null,
        usage: { sessionId: 's', inputTokens: 900, outputTokens: 12_345, nanoAiu: null, credits: 1.5 },
      },
    };
    render(page(baseClient(), { liveReview: thin }));
    expect(screen.getByRole('note')).toHaveTextContent(/didn't carry enough detail/);
    expect(screen.getByText((text) => text.includes('900 in') && text.includes('12.3K out'))).toBeInTheDocument();
    expect(screen.getByText((text) => text.includes('1.50 credits'))).toBeInTheDocument();
    await act(async () => undefined);
  });
});

describe('PrReviewPage actions', () => {
  it('re-runs the whole review and reports failures', async () => {
    const client = baseClient({
      refreshPrReview: vi
        .fn()
        .mockResolvedValueOnce({ ...review, problemStatement: { ...review.problemStatement, content: 'Fresh' } })
        .mockRejectedValueOnce(new Error('rerun failed'))
        .mockRejectedValueOnce('rerun offline'),
    });
    render(page(client, { liveReview: review }));
    const rerun = screen.getByRole('button', { name: /Re-run all/ });
    fireEvent.click(rerun);
    expect(screen.getByRole('button', { name: /Re-running…/ })).toBeDisabled();
    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    fireEvent.click(rerun);
    expect(await screen.findByText('rerun failed')).toBeInTheDocument();
    fireEvent.click(rerun);
    expect(await screen.findByText('rerun offline')).toBeInTheDocument();
  });

  it('adds the review to the PR description and reports failures', async () => {
    const exported = deferred<void>();
    const client = baseClient({
      exportPrReviewDescription: vi
        .fn()
        .mockReturnValueOnce(exported.promise)
        .mockRejectedValueOnce(new Error('export failed'))
        .mockRejectedValueOnce('export offline'),
    });
    render(page(client, { liveReview: review }));
    fireEvent.click(screen.getByRole('button', { name: /Add to PR description/ }));
    expect(screen.getByRole('button', { name: /Adding…/ })).toBeDisabled();
    await act(async () => exported.resolve());
    const done = screen.getByRole('button', { name: /Added to PR ✓/ });
    fireEvent.click(done);
    expect(await screen.findByText('export failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add to PR description/ }));
    expect(await screen.findByText('export offline')).toBeInTheDocument();
    expect(client.exportPrReviewDescription).toHaveBeenCalledWith('f1');
  });

  it('disables approval without a head SHA and resets it for another feature', async () => {
    const client = baseClient({
      approvePrReview: vi
        .fn()
        .mockRejectedValueOnce('denied')
        .mockResolvedValueOnce({ approved: true, state: 'approved' }),
    });
    const view = render(page(client, { liveReview: { ...review, headSha: null } }));
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    view.rerender(page(client, { liveReview: review }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('denied')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('button', { name: /Approved ✓/ })).toBeDisabled();
    view.rerender(page(client, { featureId: 'f2', liveReview: review }));
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeEnabled();
  });
});

describe('PrReviewPage change graph', () => {
  it('counts changed files per category and opens a focused file', async () => {
    const client = baseClient({ getPrReview: vi.fn().mockResolvedValue(graphReview) });
    render(page(client, { liveReview: graphReview, focusFile: { path: 'src/A.cs' } }));
    expect(screen.getByRole('heading', { name: /Code changes/ })).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: /Test changes/ })).toHaveTextContent('1');
    expect(await screen.findByRole('dialog', { name: 'A.cs details' })).toBeInTheDocument();
  });

  it('explains a clicked file and surfaces explanation failures', async () => {
    const explained = deferred<PrReview>();
    const client = baseClient({
      getPrReview: vi.fn().mockResolvedValue(graphReview),
      explainPrReviewFile: vi
        .fn()
        .mockReturnValueOnce(explained.promise)
        .mockRejectedValueOnce(new Error('explain failed'))
        .mockRejectedValueOnce('explain offline'),
    });
    const { container } = render(page(client, { liveReview: graphReview }));
    const openFile = (index: number) => {
      const box = container.querySelectorAll('.cg-box.cg-box-toggle')[index];
      fireEvent.click(box);
      fireEvent.click(container.querySelectorAll('.cg-filenode')[0]);
    };
    openFile(0);
    expect(client.explainPrReviewFile).toHaveBeenCalledWith('f1', 'src/A.cs');
    expect(await screen.findByText('Explaining this file…')).toBeInTheDocument();
    await act(async () =>
      explained.resolve({
        ...graphReview,
        changeGraph: {
          ...graphReview.changeGraph,
          nodes: [
            graphNode({ path: 'src/A.cs', whatItDoes: 'Parses input', whatChanged: 'Adds a guard' }),
            graphNode({ path: 'tests/ATest.cs', category: 'test' }),
          ],
        },
      }),
    );
    expect(screen.getByText('Parses input')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    const testBox = container.querySelectorAll('.cg-box.cg-box-toggle')[1];
    fireEvent.click(testBox);
    const testNode = [...container.querySelectorAll('.cg-filenode')].find((n) => n.textContent?.includes('ATest.cs'))!;
    fireEvent.click(testNode);
    expect(await screen.findByText('explain failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(testNode);
    expect(await screen.findByText('explain offline')).toBeInTheDocument();
  });

  it('routes the diagram chat for each category to the API', async () => {
    const client = baseClient({
      getPrReview: vi.fn().mockResolvedValue(graphReview),
      chatPrReviewGraph: vi.fn().mockResolvedValue({ answer: 'One module changed.' }),
    });
    render(page(client, { liveReview: graphReview }));
    const [codeExplain, testExplain] = screen.getAllByRole('button', { name: /Explain/ });
    fireEvent.click(codeExplain);
    expect(await screen.findByText('One module changed.')).toBeInTheDocument();
    expect(client.chatPrReviewGraph).toHaveBeenCalledWith('f1', 'code', expect.any(Array));
    fireEvent.click(testExplain);
    await waitFor(() =>
      expect(client.chatPrReviewGraph).toHaveBeenCalledWith('f1', 'test', expect.any(Array)),
    );
  });
});