import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Feature, Session, TreeGroup } from '../../lib/types.js';
import {
  ExplorerRevealContext,
  FeatureTree,
  NodeDragStoreProvider,
  buildFeatureTreeIndex,
  orderedChildren,
  useFeatureTreeIndex,
} from './feature-tree.js';

function session(overrides: Partial<Session> & { id: string }): Session {
  return {
    featureId: 'f1',
    name: null,
    provider: 'copilot',
    requestedModel: 'gpt-5.4',
    resolvedModel: null,
    status: 'created',
    kind: 'dev',
    prompt: 'p',
    usageFilePath: '/tmp/u',
    createdAt: '2025-01-01T00:00:00Z',
    startedAt: null,
    endedAt: null,
    exitCode: null,
    groupId: null,
    orderIndex: 0,
    ...overrides,
  };
}

function group(overrides: Partial<TreeGroup> & { id: string }): TreeGroup {
  return {
    featureId: 'f1',
    parentGroupId: null,
    kind: 'subcategory',
    name: 'Group',
    prNumber: null,
    prUrl: null,
    orderIndex: 0,
    createdAt: '2025-01-01T00:00:00Z',
    ...overrides,
  };
}

function noop() {
  /* intentionally empty */
}

function renderTree(props: {
  groups: TreeGroup[];
  sessions: Session[];
  onMove?: (input: unknown) => void;
}) {
  const ordinals = new Map(props.sessions.map((s, i) => [s.id, i + 1]));
  return render(
    <FeatureTree
      featureId="f1"
      groups={props.groups}
      sessions={props.sessions}
      ordinals={ordinals}
      onMove={props.onMove ?? noop}
      onAddSubcategory={noop}
      onAttachPr={noop}
      onRenameGroup={noop}
      onDeleteGroup={noop}
      renderSession={(s) => <div data-testid={`row-${s.id}`}>{s.id}</div>}
    />,
  );
}

describe('orderedChildren', () => {
  it('interleaves and sorts groups and sessions by order, then createdAt', () => {
    const groups = [
      group({ id: 'g1', orderIndex: 2 }),
      group({ id: 'g2', parentGroupId: 'g1', orderIndex: 0 }),
    ];
    const sessions = [
      session({ id: 's1', orderIndex: 1 }),
      session({ id: 's2', orderIndex: 1, createdAt: '2025-01-02T00:00:00Z' }),
      session({ id: 's3', groupId: 'g1', orderIndex: 0 }),
    ];
    const root = orderedChildren(groups, sessions, null);
    expect(root.map((c) => c.group?.id ?? c.session?.id)).toEqual([
      's1',
      's2',
      'g1',
    ]);
    const inside = orderedChildren(groups, sessions, 'g1');
    expect(inside.map((c) => c.group?.id ?? c.session?.id)).toEqual([
      'g2',
      's3',
    ]);
  });

  it('treats a missing orderIndex as zero', () => {
    const sessions = [
      session({ id: 's1', orderIndex: undefined }),
      session({ id: 's2', orderIndex: 5 }),
    ];
    const root = orderedChildren([], sessions, null);
    expect(root[0].session?.id).toBe('s1');
  });
});

describe('FeatureTree', () => {
  it('renders sessions and nested group labels', () => {
    renderTree({
      groups: [group({ id: 'g1', name: 'Docs' })],
      sessions: [session({ id: 's1' }), session({ id: 's2', groupId: 'g1' })],
    });
    expect(screen.getByTestId('row-s1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Docs' })).toBeInTheDocument();
    expect(screen.getByTestId('row-s2')).toBeInTheDocument();
  });

  it('renders a PR group as a link to the pull request', () => {
    renderTree({
      groups: [
        group({
          id: 'g1',
          kind: 'pr',
          name: 'Fix bug',
          prNumber: 42,
          prUrl: 'https://github.com/o/r/pull/42',
        }),
      ],
      sessions: [],
    });
    const link = screen.getByRole('link', { name: /#42 Fix bug/ });
    expect(link).toHaveAttribute('href', 'https://github.com/o/r/pull/42');
  });

  it('places the group add and overflow actions in the hover trail', () => {
    renderTree({
      groups: [group({ id: 'g1', name: 'Docs' })],
      sessions: [],
    });
    const add = screen.getByRole('button', {
      name: 'Add subcategory in Docs',
    });
    const overflow = screen.getByRole('button', { name: 'Actions for Docs' });
    const trail = add.closest('.tree-branch-trail');
    expect(trail).not.toBeNull();
    // Both trailing actions share the one collapsible hover trail so the label
    // keeps the full row width at rest.
    expect(trail).toBe(overflow.closest('.tree-branch-trail'));
    // The label sits outside the trail so it is never collapsed.
    expect(
      screen.getByRole('button', { name: 'Docs' }).closest('.tree-branch-trail'),
    ).toBeNull();
  });

  it('pins the group trail open while a delete is being confirmed', () => {
    renderTree({
      groups: [group({ id: 'g1', name: 'Docs' })],
      sessions: [],
    });
    const header = screen
      .getByRole('button', { name: 'Docs' })
      .closest('.tree-group-header') as HTMLElement;
    expect(header.classList.contains('is-actions-open')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete group/ }));
    expect(header.classList.contains('is-actions-open')).toBe(true);
    // The confirm affordance is inside the (now-pinned) trail.
    const confirm = screen.getByRole('button', {
      name: 'Confirm delete Docs',
    });
    expect(confirm.closest('.tree-branch-trail')).not.toBeNull();
  });

  it('moves a dragged session into a target index via drop slots', () => {
    const onMove = vi.fn();
    renderTree({
      groups: [],
      sessions: [
        session({ id: 's1', orderIndex: 0 }),
        session({ id: 's2', orderIndex: 1 }),
      ],
      onMove,
    });
    const draggable = screen.getByTestId('row-s1').parentElement as HTMLElement;
    fireEvent.dragStart(draggable);
    // Drop slots only render while a drag is active.
    const slots = document.querySelectorAll('.tree-drop-slot');
    expect(slots.length).toBeGreaterThan(0);
    const last = slots[slots.length - 1];
    fireEvent.dragOver(last);
    fireEvent.drop(last);
    expect(onMove).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session', id: 's1', targetFeatureId: 'f1' }),
    );
  });

  it('moves a node into a group when dropped on its header', () => {
    const onMove = vi.fn();
    renderTree({
      groups: [group({ id: 'g1', name: 'Docs' })],
      sessions: [session({ id: 's1' })],
      onMove,
    });
    const draggable = screen.getByTestId('row-s1').parentElement as HTMLElement;
    fireEvent.dragStart(draggable);
    const header = screen
      .getByRole('button', { name: 'Docs' })
      .closest('.tree-group-header') as HTMLElement;
    fireEvent.dragOver(header);
    fireEvent.drop(header);
    expect(onMove).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session',
        id: 's1',
        targetParentGroupId: 'g1',
      }),
    );
  });

  it('moves a node into a group when dropped on the folder body', () => {
    const onMove = vi.fn();
    renderTree({
      groups: [group({ id: 'g1', name: 'Backlog' })],
      sessions: [session({ id: 's1' }), session({ id: 's2', groupId: 'g1' })],
      onMove,
    });
    const draggable = screen.getByTestId('row-s1').parentElement as HTMLElement;
    fireEvent.dragStart(draggable);
    const body = screen
      .getByRole('button', { name: 'Backlog' })
      .closest('.tree-group')!
      .querySelector('.tree-group-children') as HTMLElement;
    expect(body).toBeTruthy();
    fireEvent.dragOver(body);
    fireEvent.drop(body);
    expect(onMove).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session',
        id: 's1',
        targetParentGroupId: 'g1',
      }),
    );
  });

  it('clears the folder-body highlight when the drag leaves it', () => {
    renderTree({
      groups: [group({ id: 'g1', name: 'Backlog' })],
      sessions: [session({ id: 's1' })],
    });
    const draggable = screen.getByTestId('row-s1').parentElement as HTMLElement;
    fireEvent.dragStart(draggable);
    const body = screen
      .getByRole('button', { name: 'Backlog' })
      .closest('.tree-group')!
      .querySelector('.tree-group-children') as HTMLElement;
    fireEvent.dragOver(body);
    expect(body.classList.contains('is-drop-target')).toBe(true);
    // Leaving to an element outside the body clears the highlight.
    fireEvent.dragLeave(body, { relatedTarget: document.body });
    expect(body.classList.contains('is-drop-target')).toBe(false);
  });

  it('carries a drag across trees when a shared drag store wraps them', () => {
    const onMoveA = vi.fn();
    const onMoveB = vi.fn();
    render(
      <NodeDragStoreProvider>
        <FeatureTree
          featureId="fA"
          groups={[]}
          sessions={[session({ id: 'sa', featureId: 'fA', orderIndex: 0 })]}
          ordinals={new Map([['sa', 1]])}
          onMove={onMoveA}
          onAddSubcategory={noop}
          onAttachPr={noop}
          onRenameGroup={noop}
          onDeleteGroup={noop}
          renderSession={(s) => <div data-testid={`row-${s.id}`}>{s.id}</div>}
        />
        <FeatureTree
          featureId="fB"
          groups={[]}
          sessions={[session({ id: 'sb', featureId: 'fB', orderIndex: 0 })]}
          ordinals={new Map([['sb', 1]])}
          onMove={onMoveB}
          onAddSubcategory={noop}
          onAttachPr={noop}
          onRenameGroup={noop}
          onDeleteGroup={noop}
          renderSession={(s) => <div data-testid={`row-${s.id}`}>{s.id}</div>}
        />
      </NodeDragStoreProvider>,
    );
    const draggable = screen.getByTestId('row-sa').parentElement as HTMLElement;
    fireEvent.dragStart(draggable);
    // Because the drag store is shared, the second tree also renders drop slots.
    const slots = document.querySelectorAll('.tree-drop-slot');
    expect(slots.length).toBeGreaterThan(1);
    const last = slots[slots.length - 1];
    fireEvent.dragOver(last);
    fireEvent.drop(last);
    expect(onMoveB).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session', id: 'sa', targetFeatureId: 'fB' }),
    );
    expect(onMoveA).not.toHaveBeenCalled();
  });
});

describe('FeatureTree group interactions', () => {
  function renderFull(overrides: Partial<Parameters<typeof FeatureTree>[0]> = {}) {
    const props = {
      featureId: 'f1',
      groups: [group({ id: 'g1', name: 'Docs' })],
      sessions: [session({ id: 's1' })],
      ordinals: new Map<string, number>(),
      onMove: vi.fn(),
      onAddSubcategory: vi.fn(),
      onAttachPr: vi.fn(),
      onRenameGroup: vi.fn(),
      onDeleteGroup: vi.fn(),
      renderSession: (s: Session, ordinal: number) => <div data-testid={`row-${s.id}`}>{`${s.id}#${ordinal}`}</div>,
      ...overrides,
    };
    render(<FeatureTree {...props} />);
    return props;
  }
  const header = () => screen.getByRole('button', { name: 'Docs' }).closest('.tree-group-header') as HTMLElement;

  it('numbers sessions by position when no ordinal is known', () => {
    renderFull({ groups: [], sessions: [session({ id: 's1' }), session({ id: 's2', orderIndex: 1 })] });
    expect(screen.getByTestId('row-s2')).toHaveTextContent('s2#2');
  });

  it('renames a group by double click or menu, committing only real changes', () => {
    localStorage.clear();
    const props = renderFull();
    const row = header();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Docs' }));
    const input = screen.getByRole('textbox', { name: 'Group name' });
    expect(row).toHaveAttribute('draggable', 'false');
    fireEvent.change(input, { target: { value: '  Guides ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onRenameGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'g1' }), 'Guides');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), { target: { value: 'Draft' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Group name' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Group name' })).toBeNull();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Docs' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Group name' }), { key: 'a' });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Group name' }));
    expect(props.onRenameGroup).toHaveBeenCalledTimes(1);
  });

  it('adds subcategories, collapses, and confirms or cancels deletion', () => {
    localStorage.clear();
    const props = renderFull({ sessions: [session({ id: 's1', groupId: 'g1' })] });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Docs' }));
    expect(screen.queryByTestId('row-s1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add subcategory in Docs' }));
    expect(props.onAddSubcategory).toHaveBeenCalledWith('g1');
    expect(screen.getByTestId('row-s1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Docs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Add subcategory/ }));
    expect(props.onAddSubcategory).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('row-s1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete group/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel delete' }));
    expect(props.onDeleteGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete group/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Docs' }));
    expect(props.onDeleteGroup).toHaveBeenCalledWith(expect.objectContaining({ id: 'g1' }));
  });

  it('drags groups and sessions with move effects and clears targets on leave', () => {
    localStorage.clear();
    const props = renderFull();
    const dataTransfer = { effectAllowed: '', dropEffect: 'move' };
    fireEvent.dragOver(header());
    expect(header()).not.toHaveClass('is-drop-target');
    const body = header().parentElement!.querySelector('.tree-group-children') as HTMLElement;
    fireEvent.dragOver(body);
    expect(body).not.toHaveClass('is-drop-target');
    fireEvent.drop(header());
    expect(props.onMove).not.toHaveBeenCalled();

    fireEvent.dragStart(header(), { dataTransfer });
    expect(dataTransfer.effectAllowed).toBe('move');
    fireEvent.dragOver(header());
    expect(header()).toHaveClass('is-drop-target');
    fireEvent.dragLeave(header());
    expect(header()).not.toHaveClass('is-drop-target');
    const slot = document.querySelector('.tree-drop-slot') as HTMLElement;
    fireEvent.dragOver(slot);
    expect(slot).toHaveClass('is-over');
    fireEvent.dragLeave(slot);
    expect(slot).not.toHaveClass('is-over');
    fireEvent.dragEnd(header(), { dataTransfer });
    expect(document.querySelector('.tree-drop-slot')).toBeNull();

    const row = screen.getByTestId('row-s1').parentElement as HTMLElement;
    const sessionTransfer = { effectAllowed: '', dropEffect: 'none' };
    fireEvent.dragStart(row, { dataTransfer: sessionTransfer });
    expect(sessionTransfer.effectAllowed).toBe('move');
    fireEvent.dragEnd(row, { dataTransfer: sessionTransfer });
    expect(row).toHaveClass('drag-cancel');
    expect(document.querySelector('.tree-drop-slot')).toBeNull();
  });

  it('nests a dragged feature into a folder when allowed', () => {
    localStorage.clear();
    const moved = { id: 'f2', name: 'Moved' } as Feature;
    const onMoveFeatureIntoGroup = vi.fn();
    const props = renderFull({ draggingFeature: moved, onMoveFeatureIntoGroup });
    fireEvent.dragOver(header());
    expect(header()).toHaveClass('is-drop-target');
    fireEvent.drop(header());
    expect(onMoveFeatureIntoGroup).toHaveBeenCalledWith(moved, 'g1');
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it('refuses to nest a feature where the cycle guard forbids it', () => {
    localStorage.clear();
    const onMoveFeatureIntoGroup = vi.fn();
    const canNestInto = vi.fn(() => false);
    renderFull({ draggingFeature: { id: 'f2' } as Feature, onMoveFeatureIntoGroup, canNestInto });
    fireEvent.dragOver(header());
    expect(header()).not.toHaveClass('is-drop-target');
    fireEvent.drop(header());
    expect(canNestInto).toHaveBeenCalledWith('f1');
    expect(onMoveFeatureIntoGroup).not.toHaveBeenCalled();
  });

  it('offers new features, pull requests, usage and nested features on folders and reveals collapsed ones', () => {
    localStorage.setItem('explorer.group.g1.expanded', 'false');
    const onNewFeature = vi.fn();
    const props = renderFull({
      onNewFeature,
      renderGroupUsage: (g) => <span>usage {g.id}</span>,
      renderGroupFeatures: (id) => <span>features in {id}</span>,
    });
    expect(screen.getByText('usage g1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /New feature/ }));
    expect(onNewFeature).toHaveBeenCalledWith('g1');
    expect(screen.getByText('features in g1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Docs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Docs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Open Pull Request/ }));
    expect(props.onAttachPr).toHaveBeenCalledWith('g1');
    expect(screen.getByText('features in g1')).toBeInTheDocument();
  });

  it('expands a collapsed folder when the explorer reveals it', () => {
    localStorage.setItem('explorer.group.g1.expanded', 'false');
    const reveal = (groupIds: string[]) => ({ nonce: 1, repoId: null, featureIds: [], groupIds, target: 's1' });
    const props = {
      featureId: 'f1', groups: [group({ id: 'g1', name: 'Docs' })], sessions: [session({ id: 's1', groupId: 'g1' })],
      ordinals: new Map<string, number>(), onMove: noop, onAddSubcategory: noop, onAttachPr: noop, onRenameGroup: noop, onDeleteGroup: noop,
      renderSession: (s: Session) => <div data-testid={`row-${s.id}`}>{s.id}</div>,
    };
    const view = render(<ExplorerRevealContext.Provider value={reveal(['other'])}><FeatureTree {...props} /></ExplorerRevealContext.Provider>);
    expect(screen.queryByTestId('row-s1')).toBeNull();
    view.rerender(<ExplorerRevealContext.Provider value={reveal(['g1'])}><FeatureTree {...props} /></ExplorerRevealContext.Provider>);
    expect(screen.getByTestId('row-s1')).toBeInTheDocument();
  });
});
describe('feature tree index', () => {
  const feature = (id: string, extra: Partial<Feature> = {}) =>
    ({ id, createdAt: `2025-01-0${id.length}T00:00:00Z`, ...extra }) as Feature;

  it('nests children and folder members, keeps dangling children at the top level and orders folders', () => {
    const index = buildFeatureTreeIndex([
      feature('parent'),
      feature('child', { parentFeatureId: 'parent' }),
      feature('orphan', { parentFeatureId: 'missing' }),
      feature('b', { parentGroupId: 'g', orderIndex: 2 }),
      feature('a', { parentGroupId: 'g', orderIndex: 1 }),
      feature('aa', { parentGroupId: 'g', orderIndex: 1 }),
      feature('z', { parentGroupId: 'g' }),
    ]);
    expect(index.topFeatures.map((f) => f.id)).toEqual(['parent', 'orphan']);
    expect(index.childrenByParent.get('parent')!.map((f) => f.id)).toEqual(['child']);
    expect(index.membersByGroup.get('g')!.map((f) => f.id)).toEqual(['z', 'a', 'aa', 'b']);
  });

  it('derives the index once per feature list instead of on every render', () => {
    const features = [feature('one'), feature('two', { parentFeatureId: 'one' })];
    const { result, rerender } = renderHook(({ list }) => useFeatureTreeIndex(list), { initialProps: { list: features } });
    const first = result.current;
    for (let i = 0; i < 5; i++) rerender({ list: features });
    // Before memoization each of those 6 renders rebuilt all three indexes.
    expect(result.current).toBe(first);
    rerender({ list: [...features] });
    expect(result.current).not.toBe(first);
  });
});
