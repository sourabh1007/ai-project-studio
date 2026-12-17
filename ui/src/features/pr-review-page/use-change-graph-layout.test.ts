import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeLayout } from '../../lib/change-graph-worker-protocol.js';
import type { ChangeGraphNode, ChangeGraphStep } from '../../lib/types.js';
import { useChangeGraphLayout, type LayoutSpec } from './use-change-graph-layout.js';

function node(path: string, projectId: string): ChangeGraphNode {
  return {
    path,
    projectId,
    module: projectId,
    category: 'code',
    kind: 'changed',
    changeKind: 'modified',
    diff: '',
    whatItDoes: 'x',
    whatChanged: 'y',
    review: [],
  };
}

const step: ChangeGraphStep = {
  status: 'ready',
  metaSessionId: null,
  usage: null,
  failure: null,
  activity: [],
  generatedAt: null,
  projects: [
    { id: 'p', name: 'App', path: null },
    { id: 'q', name: 'Lib', path: null },
  ],
  nodes: [node('src/A.cs', 'p'), node('src/B.cs', 'q')],
  edges: [{ from: 'src/A.cs', to: 'src/B.cs', calls: [] }],
};

const collapsedSpec: LayoutSpec = { kind: 'full', step, category: 'code', collapsed: ['p', 'q'] };
const expandedSpec: LayoutSpec = { kind: 'full', step, category: 'code', collapsed: [] };
const focusedSpec: LayoutSpec = { kind: 'focused', step, category: 'code', focusPath: 'src/A.cs' };

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.instances.push(this);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWorker.instances = [];
});

describe('useChangeGraphLayout', () => {
  it('computes the first layout synchronously and recomputes on the main thread without workers', () => {
    vi.stubGlobal('Worker', undefined);
    const { result, rerender } = renderHook((spec: LayoutSpec) => useChangeGraphLayout(spec), {
      initialProps: collapsedSpec as LayoutSpec,
    });
    expect(result.current.nodes).toHaveLength(0);
    expect(result.current.boxes).toHaveLength(2);
    rerender(expandedSpec);
    expect(result.current.nodes).toHaveLength(2);
    rerender(focusedSpec);
    expect(result.current.boxes).toHaveLength(0);
    expect(result.current.nodes.map((n) => n.path)).toEqual(['src/A.cs', 'src/B.cs']);
  });

  it('falls back to the main thread when a worker cannot be constructed', () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('blocked');
        }
      },
    );
    const { result, rerender } = renderHook((spec: LayoutSpec) => useChangeGraphLayout(spec), {
      initialProps: collapsedSpec as LayoutSpec,
    });
    rerender(expandedSpec);
    expect(result.current.nodes).toHaveLength(2);
  });

  it('posts recomputes to the worker and applies only the newest reply', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { result, rerender, unmount } = renderHook(
      (spec: LayoutSpec) => useChangeGraphLayout(spec),
      { initialProps: collapsedSpec as LayoutSpec },
    );
    const worker = FakeWorker.instances[0];
    expect(worker.postMessage).not.toHaveBeenCalled();

    rerender(expandedSpec);
    rerender(focusedSpec);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    const [stale, latest] = worker.postMessage.mock.calls.map(([request]) => request);

    act(() => {
      worker.onmessage?.({ data: { id: stale.id, layout: computeLayout(stale) } } as MessageEvent);
    });
    expect(result.current.nodes).toHaveLength(0);
    act(() => {
      worker.onmessage?.({ data: { id: latest.id, layout: computeLayout(latest) } } as MessageEvent);
    });
    expect(result.current.boxes).toHaveLength(0);
    expect(result.current.nodes).toHaveLength(2);

    unmount();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('recomputes on the main thread when the worker fails after construction', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { result, rerender } = renderHook((spec: LayoutSpec) => useChangeGraphLayout(spec), {
      initialProps: collapsedSpec as LayoutSpec,
    });
    const worker = FakeWorker.instances[0];
    // An early failure with nothing in flight just drops the worker.
    act(() => worker.onerror?.());
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(result.current.nodes).toHaveLength(0);
    rerender(expandedSpec);
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(result.current.nodes).toHaveLength(2);
  });

  it('applies the in-flight request when the worker errors mid-request', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { result, rerender, unmount } = renderHook(
      (spec: LayoutSpec) => useChangeGraphLayout(spec),
      { initialProps: collapsedSpec as LayoutSpec },
    );
    const worker = FakeWorker.instances[0];
    rerender(expandedSpec);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(result.current.nodes).toHaveLength(0);
    act(() => worker.onerror?.());
    expect(result.current.nodes).toHaveLength(2);
    unmount();
  });

  it('ignores a worker error reported after unmount', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { unmount } = renderHook(() => useChangeGraphLayout(collapsedSpec));
    const worker = FakeWorker.instances[0];
    unmount();
    expect(() => worker.onerror?.()).not.toThrow();
    expect(worker.terminate).toHaveBeenCalledTimes(2);
  });
});

describe('change-graph worker', () => {
  it('answers each layout request with its computed response', async () => {
    let listener: ((event: { data: unknown }) => void) | undefined;
    const add = vi.spyOn(self, 'addEventListener').mockImplementation(((
      type: string,
      fn: (event: { data: unknown }) => void,
    ) => {
      if (type === 'message') listener = fn;
    }) as typeof self.addEventListener);
    const post = vi.spyOn(self, 'postMessage').mockImplementation(() => undefined);
    vi.resetModules();
    await import('./change-graph.worker.js');
    const request = { ...collapsedSpec, id: 4 };
    listener?.({ data: request });
    expect(post).toHaveBeenCalledWith({ id: 4, layout: computeLayout(request) });
    add.mockRestore();
    post.mockRestore();
  });
});
