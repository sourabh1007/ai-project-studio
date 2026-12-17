import { describe, expect, it } from 'vitest';
import type { AttachedAgent, Feature, Repository, Session } from '../../lib/types.js';
import {
  closeWorkspaceTab,
  closeAllWorkspaceTabs,
  closeWorkspaceTabsToLeft,
  closeWorkspaceTabsToRight,
  emptyWorkspaceTabsState,
  featureSubtreeIds,
  groupWorkspaceTabs,
  normalizeWorkspaceTabsState,
  openWorkspaceTab,
  openWorkspaceTabBeside,
  activateWorkspaceTab,
  reconcileWorkspaceTabsState,
  removeFeatureWorkspaceTabs,
  removeSessionWorkspaceTabs,
  removeRepoWorkspaceTabs,
  removeAgentWorkspaceTabs,
  setWorkspaceSplit,
  fileTabId,
  fileTabLabel,
  changesTabId,
  changesTabLabel,
  sessionViewLabel,
  isWorkspaceTabsState,
  type WorkspaceTab,
} from './workspace-tabs.js';

it('groups only matching review kinds and keeps a stable first-appearance order without mutating saved tabs', () => {
  const item = feature({ id: 'f' });
  const reviews: WorkspaceTab[] = [
    { kind: 'review-board', id: 'r1', label: 'One', feature: item },
    { kind: 'feature', id: 'f', label: 'Feature', feature: item },
    { kind: 'agent', id: 'r2', label: 'Two', agentId: 'review-board', attachmentId: 'a', feature: item },
    { kind: 'pr-review-tracker', id: 'b1', label: 'Batch', feature: item, prs: [] },
    { kind: 'agent', id: 'other', label: 'Other', agentId: 'new-task', attachmentId: 'b', feature: item },
  ];
  expect(groupWorkspaceTabs(reviews).map((group) => [group.label, group.tabs.map((tab) => tab.id)])).toEqual([
    ['Reviews', ['r1', 'r2']], [null, ['f']], ['Review batches', ['b1']], [null, ['other']],
  ]);
  expect(reviews.map((tab) => tab.id)).toEqual(['r1', 'f', 'r2', 'b1', 'other']);
  expect(groupWorkspaceTabs([])).toEqual([]);
});

function feature(overrides: Partial<Feature> & { id: string }): Feature {
  return {
    name: 'Feature',
    description: 'desc',
    createdAt: '2026-01-01T00:00:00.000Z',
    summary: null,
    repoId: 'r1',
    checkoutPath: null,
    parentFeatureId: null,
    orderIndex: 0,
    ...overrides,
  };
}

function session(overrides: Partial<Session> & { id: string }): Session {
  return {
    featureId: 'f1',
    name: null,
    provider: 'copilot',
    requestedModel: 'gpt-5.5',
    resolvedModel: null,
    status: 'created',
    kind: 'dev',
    prompt: 'prompt',
    usageFilePath: 'C:\\usage.json',
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    endedAt: null,
    exitCode: null,
    groupId: null,
    orderIndex: 0,
    ...overrides,
  };
}

function repo(overrides: Partial<Repository> & { id: string }): Repository {
  return {
    provider: 'github',
    remoteUrl: 'https://github.com/acme/app',
    name: 'acme/app',
    localPath: 'C:\\repo',
    defaultBranch: 'main',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function featureTab(value: Feature): WorkspaceTab {
  return {
    kind: 'feature',
    id: `feature:${value.id}`,
    label: value.name,
    feature: value,
  };
}

function sessionTab(value: Session, label = 'Session 1'): WorkspaceTab {
  return { kind: 'session', id: value.id, label, session: value };
}

describe('changes tabs', () => {
  const s1 = session({ id: 's1', name: 'Fix parser' });
  const changes: WorkspaceTab = { kind: 'changes', id: changesTabId('s1'), label: 'Changes', session: s1, path: 'src/a.ts' };

  it('validates persisted Changes tabs', () => {
    expect(changesTabId('s1')).toBe('changes:s1');
    expect(isWorkspaceTabsState({ tabs: [changes], activeId: 'changes:s1', splitId: null })).toBe(true);
    expect(isWorkspaceTabsState({ tabs: [{ ...changes, path: null }], activeId: null })).toBe(true);
    expect(isWorkspaceTabsState({ tabs: [{ ...changes, path: 7 }], activeId: null })).toBe(false);
  });

  it('closes with its session or feature and follows session renames', () => {
    const state = openWorkspaceTab(openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(s1)), changes);
    expect(removeSessionWorkspaceTabs(state, 's1').tabs).toEqual([]);
    expect(removeFeatureWorkspaceTabs(state, 'f1').tabs).toEqual([]);
    const renamed = reconcileWorkspaceTabsState(state, {
      sessionsByFeature: new Map([['f1', new Map([['s1', { ...s1, name: 'Parser v2' }]])]]),
    });
    expect(renamed.tabs[1]).toMatchObject({ kind: 'changes', label: 'Changes · Parser v2', path: 'src/a.ts' });
    expect(changesTabLabel(null, 'Changes')).toBe('Changes');
  });

  it('opens a PR preview beside the active console without changing the active tab', () => {
    const preview: WorkspaceTab = { ...changes, id: changesTabId('s1', 'preview'), mode: 'preview', path: 'a.ts' };
    const consoleOpen = openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(s1));
    const beside = openWorkspaceTabBeside(consoleOpen, preview);
    expect(beside).toMatchObject({ activeId: 's1', splitId: 'preview:s1' });
    const updated = openWorkspaceTabBeside(beside, { ...preview, path: 'b.ts' });
    expect(updated.tabs).toHaveLength(2);
    expect(updated.tabs[1]).toMatchObject({ path: 'b.ts' });
    expect(updated).toMatchObject({ activeId: 's1', splitId: 'preview:s1' });
    expect(openWorkspaceTabBeside(emptyWorkspaceTabsState(), preview)).toMatchObject({ activeId: 'preview:s1', splitId: null });
    const previewActive = openWorkspaceTab(consoleOpen, preview);
    expect(openWorkspaceTabBeside(previewActive, { ...preview, path: 'c.ts' })).toMatchObject({ activeId: 'preview:s1' });
  });

  it('anchors a PR preview to its console, reopening the console and never hiding it', () => {
    const preview: WorkspaceTab = { ...changes, id: changesTabId('s1', 'preview'), mode: 'preview', path: 'a.ts' };
    const other = feature({ id: 'other' });
    const elsewhere = openWorkspaceTab(emptyWorkspaceTabsState(), { kind: 'feature', id: 'feature:other', label: 'Other', feature: other });
    const anchored = openWorkspaceTabBeside(elsewhere, preview, sessionTab(s1, 'Console'));
    expect(anchored).toMatchObject({ activeId: 's1', splitId: 'preview:s1' });
    expect(anchored.tabs.map((tab) => tab.id)).toEqual(['feature:other', 's1', 'preview:s1']);
    const kept = openWorkspaceTabBeside(anchored, { ...preview, path: 'b.ts' }, sessionTab(s1, 'Stale label'));
    expect(kept.tabs.find((tab) => tab.id === 's1')?.label).toBe('Console');
    expect(openWorkspaceTabBeside(anchored, preview, preview)).toMatchObject({ activeId: 's1', splitId: 'preview:s1' });

    const elsewhereActive = activateWorkspaceTab(anchored, 'feature:other');
    expect(elsewhereActive).toMatchObject({ activeId: 'feature:other', splitId: 'preview:s1' });
    expect(activateWorkspaceTab(elsewhereActive, 'preview:s1')).toMatchObject({ activeId: 's1', splitId: 'preview:s1' });
    const withoutConsole = closeWorkspaceTab(anchored, 's1');
    expect(activateWorkspaceTab(withoutConsole, 'preview:s1')).toMatchObject({ activeId: 'preview:s1' });
  });

  it('keeps a separate PR preview tab per session', () => {
    const graphs: WorkspaceTab[] = (['change-graph', 'code-graph'] as const).map((mode) => ({ ...changes, id: changesTabId('s1', mode), mode, path: null }));
    expect(graphs.map((tab) => tab.id)).toEqual(['change-graph:s1', 'code-graph:s1']);
    expect(isWorkspaceTabsState({ tabs: graphs, activeId: null })).toBe(true);
    expect(isWorkspaceTabsState({ tabs: [{ ...graphs[0], mode: 'toString' }], activeId: null })).toBe(false);
    expect(changesTabLabel('Fix', 'x', 'code-graph')).toBe('Code graph · Fix');
    expect(sessionViewLabel('change-graph')).toBe('Change graph');
    expect(sessionViewLabel()).toBe('Changes');
    const consoleOpen = openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(s1));
    const opened = openWorkspaceTabBeside(consoleOpen, graphs[1], sessionTab(s1));
    expect(activateWorkspaceTab(opened, 'code-graph:s1')).toMatchObject({ activeId: 's1', splitId: 'code-graph:s1' });
    const preview: WorkspaceTab = { ...changes, id: changesTabId('s1', 'preview'), mode: 'preview' };
    expect(preview.id).toBe('preview:s1');
    expect(isWorkspaceTabsState({ tabs: [changes, preview], activeId: 'preview:s1' })).toBe(true);
    expect(isWorkspaceTabsState({ tabs: [{ ...preview, mode: 'other' }], activeId: null })).toBe(false);
    const renamed = reconcileWorkspaceTabsState(openWorkspaceTab(emptyWorkspaceTabsState(), preview), {
      sessionsByFeature: new Map([['f1', new Map([['s1', { ...s1, name: 'Parser v2' }]])]]),
    });
    expect(renamed.tabs[0]).toMatchObject({ mode: 'preview', label: 'Preview · Parser v2' });
  });
});

describe('workspace-tabs', () => {
  it('opens, dedupes, closes and re-selects tabs predictably', () => {
    const f1 = feature({ id: 'f1', name: 'One' });
    const s1 = session({ id: 's1' });
    let state = emptyWorkspaceTabsState();
    state = openWorkspaceTab(state, featureTab(f1));
    state = openWorkspaceTab(state, sessionTab(s1));
    state = openWorkspaceTab(state, featureTab({ ...f1, name: 'One v2' }));
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[0].label).toBe('One v2');
    expect(state.activeId).toBe('feature:f1');

    state = closeWorkspaceTab(state, 'feature:f1');
    expect(state.tabs.map((tab) => tab.id)).toEqual(['s1']);
    expect(state.activeId).toBe('s1');
  });

  it('prunes deleted tabs only when authoritative data is available', () => {
    const f1 = feature({ id: 'f1', name: 'One' });
    const f2 = feature({ id: 'f2', name: 'Two' });
    const s1 = session({ id: 's1', featureId: 'f1' });
    const state = normalizeWorkspaceTabsState({
      tabs: [featureTab(f1), sessionTab(s1), featureTab(f2)],
      activeId: 'feature:f2',
      splitId: null,
    });

    expect(
      reconcileWorkspaceTabsState(state, {
        features: null,
        sessionsByFeature: new Map([['f1', null]]),
      }),
    ).toBe(state);

    const reconciled = reconcileWorkspaceTabsState(state, {
      features: new Map([[f1.id, f1]]),
      sessionsByFeature: new Map([
        ['f1', new Map()],
        ['f2', new Map()],
      ]),
    });
    expect(reconciled.tabs.map((tab) => tab.id)).toEqual(['feature:f1']);
    expect(reconciled.activeId).toBe('feature:f1');
  });

  it('updates restored repo and session payloads while pruning removed features', () => {
    const f1 = feature({ id: 'f1', name: 'Old feature' });
    const s1 = session({ id: 's1', featureId: 'f1', name: 'Old session' });
    const r1 = repo({ id: 'r1', name: 'old/repo' });
    const state = {
      tabs: [
        featureTab(f1),
        sessionTab(s1, 'Old session'),
        { kind: 'repo', id: 'repo:r1', label: r1.name, repo: r1 } as WorkspaceTab,
      ],
      activeId: 'repo:r1',
      splitId: null,
    };

    const next = reconcileWorkspaceTabsState(state, {
      features: new Map([[f1.id, feature({ id: 'f1', name: 'New feature' })]]),
      repos: new Map([[r1.id, repo({ id: 'r1', name: 'new/repo' })]]),
      sessionsByFeature: new Map([
        [
          'f1',
          new Map([
            ['s1', session({ id: 's1', featureId: 'f1', name: 'New session' })],
          ]),
        ],
      ]),
    });

    expect(next.tabs.map((tab) => tab.label)).toEqual([
      'New feature',
      'New session',
      'new/repo',
    ]);
    expect(next.activeId).toBe('repo:r1');
  });

  it('removes all tabs for a deleted feature', () => {
    const f1 = feature({ id: 'f1' });
    const tabs = {
      tabs: [
        featureTab(f1),
        { kind: 'review-board', id: 'review-board:f1', label: 'Review Board · Feature', feature: f1 } as WorkspaceTab,
        sessionTab(session({ id: 's1', featureId: 'f1' })),
      ],
      activeId: 'review-board:f1',
      splitId: null,
    };
    const next = removeFeatureWorkspaceTabs(tabs, 'f1');
    expect(next).toEqual({ tabs: [], activeId: null, splitId: null });
  });

  it('removes deep descendants even when their ancestors have no open tabs', () => {
    const root = feature({ id: 'root' });
    const child = feature({ id: 'child', parentFeatureId: root.id });
    const leaf = feature({ id: 'leaf', parentFeatureId: child.id });
    const other = feature({ id: 'other' });
    const tabs: WorkspaceTab[] = [
      featureTab(other),
      featureTab(leaf),
      { kind: 'review-board', id: 'board', label: 'Review', feature: child },
      { kind: 'agent', id: 'agent', label: 'Agent', feature: leaf, agentId: 'a', attachmentId: 'attachment' },
      { kind: 'pr-review-tracker', id: 'tracker', label: 'Tracker', feature: root, prs: [] },
      sessionTab(session({ id: 's1', featureId: leaf.id })),
    ];
    expect(removeFeatureWorkspaceTabs({
      tabs, activeId: 's1', splitId: 'agent',
    }, root.id, [leaf, child, root])).toEqual({
      tabs: [featureTab(other)], activeId: 'feature:other', splitId: null,
    });
  });

  it('prunes deleted PRs from surviving trackers without closing the parent', () => {
    const parent = feature({ id: 'parent' });
    const tracker: WorkspaceTab = {
      kind: 'pr-review-tracker', id: 'tracker', label: 'Bulk Review · Feature',
      feature: parent,
      prs: [
        { featureId: 'removed', number: 1, title: 'One' },
        { featureId: 'kept', number: 2, title: 'Two' },
      ],
    };
    const state = { tabs: [tracker], activeId: tracker.id, splitId: null };
    const removed = removeFeatureWorkspaceTabs(state, 'removed');
    expect(removed.tabs).toEqual([{ ...tracker, prs: [tracker.prs[1]] }]);
    expect(removed.activeId).toBe(tracker.id);
    expect(reconcileWorkspaceTabsState(state, {
      features: new Map([
        [parent.id, parent],
        ['kept', feature({ id: 'kept', parentFeatureId: parent.id })],
      ]),
    })).toEqual(removed);
  });

  it('resolves subtree IDs from the newest placements and tolerates malformed cycles', () => {
    expect([...featureSubtreeIds('root', [
      feature({ id: 'child', parentFeatureId: 'root' }),
      feature({ id: 'root', parentFeatureId: 'leaf' }),
      feature({ id: 'leaf', parentFeatureId: 'root' }),
      feature({ id: 'child', parentFeatureId: 'elsewhere' }),
    ])]).toEqual(['root', 'leaf']);
  });

  it('refreshes tracker membership and titles from feature placement and actual PR metadata', () => {
    const parent = feature({ id: 'parent' });
    const existing = feature({ id: 'existing', name: 'PR #999: Not the actual title', parentFeatureId: parent.id });
    const imported = feature({ id: 'imported', name: 'Another display name', parentFeatureId: parent.id });
    const ordinary = feature({ id: 'ordinary', name: 'PR #100: Not a PR', parentFeatureId: parent.id });
    const moved = feature({ id: 'moved', parentFeatureId: 'another-parent' });
    const tracker: WorkspaceTab = {
      kind: 'pr-review-tracker', id: 'tracker', label: 'Bulk Review · Feature', feature: parent,
      prs: [
        { featureId: 'existing', number: 1, title: 'Old PR title' },
        { featureId: 'moved', number: 3, title: 'Moved PR' },
      ],
    };
    const state = { tabs: [tracker], activeId: tracker.id, splitId: null };
    const features = new Map([parent, existing, imported, ordinary, moved].map((f) => [f.id, f]));
    const next = reconcileWorkspaceTabsState(state, {
      features,
      prReviews: new Map([
        ['existing', { pull: { number: 1, title: 'Actual updated title', url: '' } }],
        ['imported', { pull: { number: 2, title: 'Actual imported title', url: '' } }],
        ['ordinary', null],
      ]),
    });
    expect(next.tabs[0]).toMatchObject({
      prs: [
        { featureId: 'existing', number: 1, title: 'Actual updated title' },
        { featureId: 'imported', number: 2, title: 'Actual imported title' },
      ],
    });
    expect(reconcileWorkspaceTabsState(state, { features }).tabs[0]).toMatchObject({
      prs: [{ featureId: 'existing', number: 1, title: 'Old PR title' }],
    });
  });

  it('matches deleted entity payloads, not overlapping tab IDs or kinds', () => {
    const f = feature({ id: 'same' });
    const r = repo({ id: 'same' });
    const featureView = { ...featureTab(f), id: 'same' };
    const sessionView = sessionTab(session({ id: 'same' }));
    sessionView.id = 'persisted-session-alias';
    const repoView: WorkspaceTab = { kind: 'repo', id: 'repo-view', label: r.name, repo: r };
    const agentView: WorkspaceTab = {
      kind: 'agent', id: 'agent-view', label: 'Agent', feature: f,
      agentId: 'a', attachmentId: 'same',
    };
    const state = {
      tabs: [featureView, sessionView, repoView, agentView],
      activeId: sessionView.id, splitId: repoView.id,
    };
    expect(removeSessionWorkspaceTabs(state, 'same').tabs).toEqual([featureView, repoView, agentView]);
    expect(removeRepoWorkspaceTabs(state, 'same').tabs).toEqual([featureView, sessionView, agentView]);
    expect(removeRepoWorkspaceTabs(state, 'same').splitId).toBeNull();
    expect(removeAgentWorkspaceTabs(state, 'same').tabs).toEqual([featureView, sessionView, repoView]);
  });

  it('closes every alias for a session while retaining unrelated active and split tabs', () => {
    const active = featureTab(feature({ id: 'active' }));
    const split = featureTab(feature({ id: 'split' }));
    const deleted = sessionTab(session({ id: 'deleted' }));
    const state = {
      tabs: [active, deleted, split, { ...deleted, id: 'legacy-session' }],
      activeId: active.id, splitId: split.id,
    };
    expect(removeSessionWorkspaceTabs(state, 'deleted')).toEqual({
      tabs: [active, split], activeId: active.id, splitId: split.id,
    });
  });

  it('removes matching agent aliases and legacy boards but preserves other attachments', () => {
    const f = feature({ id: 'f1' });
    const agent: WorkspaceTab = {
      kind: 'agent', id: 'agent', label: 'Review', feature: f,
      agentId: 'review-board', attachmentId: 'attachment',
    };
    const alias = { ...agent, id: 'alias', attachmentId: 'review-board:f1' };
    const other = { ...agent, id: 'other', attachmentId: 'another-attachment' };
    const legacy: WorkspaceTab = { kind: 'review-board', id: 'legacy', label: 'Review', feature: f };
    const state = {
      tabs: [agent, alias, legacy, other],
      activeId: agent.id, splitId: alias.id,
    };
    expect(removeAgentWorkspaceTabs(state, 'attachment')).toEqual({
      tabs: [other], activeId: other.id, splitId: null,
    });
    expect(removeAgentWorkspaceTabs({
      tabs: [legacy, featureTab(f)], activeId: legacy.id, splitId: null,
    }, 'attachment', { featureId: f.id, agentId: 'review-board' }).tabs).toEqual([featureTab(f)]);
  });

  it('reconciles detached agents and legacy Review Boards only from authoritative attachment lists', () => {
    const f = feature({ id: 'f1' });
    const agent: WorkspaceTab = {
      kind: 'agent', id: 'agent', label: 'Review Board · Feature', feature: f,
      agentId: 'review-board', attachmentId: 'review-board:f1',
    };
    const legacy: WorkspaceTab = { kind: 'review-board', id: 'legacy', label: 'Review Board · Feature', feature: f };
    const state = { tabs: [agent, legacy, featureTab(f)], activeId: agent.id, splitId: legacy.id };
    expect(reconcileWorkspaceTabsState(state, {
      agentsByFeature: new Map([[f.id, null]]),
    })).toBe(state);
    const attached = {
      attachment: { id: 'real-id', featureId: f.id, agentId: 'review-board' },
      manifest: { allowMultiplePerFeature: false },
    } as AttachedAgent;
    const resolved = reconcileWorkspaceTabsState(state, {
      agentsByFeature: new Map([[f.id, [attached]]]),
    });
    expect(resolved.tabs[0]).toMatchObject({ attachmentId: 'real-id' });
    const removed = reconcileWorkspaceTabsState(resolved, {
      agentsByFeature: new Map([[f.id, []]]),
    });
    expect(removed).toEqual({ tabs: [featureTab(f)], activeId: 'feature:f1', splitId: null });
    // A newly attached instance must not revive a tab for a deleted attachment.
    expect(reconcileWorkspaceTabsState(resolved, {
      agentsByFeature: new Map([[f.id, [{
        ...attached, attachment: { ...attached.attachment, id: 'replacement' },
      }]]]),
    }).tabs.map((tab) => tab.id)).toEqual(['legacy', 'feature:f1']);
  });

  it('opens a tab in the split pane and keeps it distinct from the active tab', () => {
    const s1 = session({ id: 's1' });
    const s2 = session({ id: 's2' });
    let state = emptyWorkspaceTabsState();
    state = openWorkspaceTab(state, sessionTab(s1));
    state = openWorkspaceTab(state, sessionTab(s2));
    // s2 is active; split s1 into the side pane.
    state = setWorkspaceSplit(state, 's1');
    expect(state.activeId).toBe('s2');
    expect(state.splitId).toBe('s1');

    // Splitting the active tab against itself collapses to a single pane.
    expect(setWorkspaceSplit(state, 's2').splitId).toBe(null);
    // Splitting an unknown tab is ignored.
    expect(setWorkspaceSplit(state, 'missing').splitId).toBe(null);
    // Passing null collapses back to a single pane.
    expect(setWorkspaceSplit(state, null).splitId).toBe(null);
  });

  it('clears the split when the split tab is closed or promoted to active', () => {
    const s1 = session({ id: 's1' });
    const s2 = session({ id: 's2' });
    let state = openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(s1));
    state = openWorkspaceTab(state, sessionTab(s2));
    state = setWorkspaceSplit(state, 's1');
    expect(state.splitId).toBe('s1');

    // Closing the side tab collapses the split.
    const closed = closeWorkspaceTab(state, 's1');
    expect(closed.splitId).toBe(null);
    expect(closed.tabs.map((t) => t.id)).toEqual(['s2']);

    // Re-opening the split tab as the active tab also clears the split.
    const promoted = openWorkspaceTab(state, sessionTab(s1));
    expect(promoted.activeId).toBe('s1');
    expect(promoted.splitId).toBe(null);
  });

  it('drops the split when its feature is removed', () => {
    const s1 = session({ id: 's1', featureId: 'f1' });
    const f2 = feature({ id: 'f2', name: 'Two' });
    let state = openWorkspaceTab(emptyWorkspaceTabsState(), featureTab(f2));
    state = openWorkspaceTab(state, sessionTab(s1));
    state = setWorkspaceSplit(state, 'feature:f2');
    expect(state.splitId).toBe('feature:f2');
    const removed = removeFeatureWorkspaceTabs(state, 'f2');
    expect(removed.splitId).toBe(null);
  });

  it('accepts persisted state that predates the split field', () => {
    // Legacy persisted payloads have no splitId; they must still validate and
    // normalize to a single-pane layout.
    const legacy = { tabs: [], activeId: null };
    const normalized = normalizeWorkspaceTabsState(
      legacy as unknown as Parameters<typeof normalizeWorkspaceTabsState>[0],
    );
    expect(normalized.splitId).toBe(null);
  });

  describe('bulk close', () => {
    const a = session({ id: 'a', featureId: 'f1' });
    const b = session({ id: 'b', featureId: 'f1' });
    const c = session({ id: 'c', featureId: 'f1' });
    function threeTabs(): ReturnType<typeof emptyWorkspaceTabsState> {
      let state = openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(a));
      state = openWorkspaceTab(state, sessionTab(b));
      state = openWorkspaceTab(state, sessionTab(c));
      return state;
    }

    it('closes every tab', () => {
      const closed = closeAllWorkspaceTabs(threeTabs());
      expect(closed.tabs).toEqual([]);
      expect(closed.activeId).toBe(null);
      expect(closed.splitId).toBe(null);
    });

    it('closes tabs to the left of the target, keeping it and the right', () => {
      const closed = closeWorkspaceTabsToLeft(threeTabs(), 'b');
      expect(closed.tabs.map((t) => t.id)).toEqual(['b', 'c']);
    });

    it('closes tabs to the right of the target, keeping it and the left', () => {
      const closed = closeWorkspaceTabsToRight(threeTabs(), 'b');
      expect(closed.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    });

    it('is a no-op closing left of the first tab or an unknown tab', () => {
      const state = threeTabs();
      expect(closeWorkspaceTabsToLeft(state, 'a')).toBe(state);
      expect(closeWorkspaceTabsToLeft(state, 'missing')).toBe(state);
    });

    it('is a no-op closing right of the last tab or an unknown tab', () => {
      const state = threeTabs();
      expect(closeWorkspaceTabsToRight(state, 'c')).toBe(state);
      expect(closeWorkspaceTabsToRight(state, 'missing')).toBe(state);
    });

    it('re-points the active tab when the active one is closed', () => {
      let state = threeTabs();
      state = setWorkspaceSplit(state, 'a');
      // Active is 'c' (last opened); closing tabs to its left keeps 'c' active.
      const closedLeft = closeWorkspaceTabsToLeft(state, 'c');
      expect(closedLeft.activeId).toBe('c');
      // Closing to the right of 'a' drops the active 'c'; active falls back to
      // the last surviving tab.
      const closedRight = closeWorkspaceTabsToRight(state, 'a');
      expect(closedRight.tabs.map((t) => t.id)).toEqual(['a']);
      expect(closedRight.activeId).toBe('a');
      expect(closedRight.splitId).toBe(null);
    });
  });
});

describe('persisted and file tabs', () => {
  const s1 = session({ id: 's1', name: 'Fix parser' });
  const fileTab = (path = 'out/deck.html'): WorkspaceTab => ({ kind: 'file', id: fileTabId('s1', path), label: fileTabLabel(path), session: s1, path });

  it('names file tabs per session and path', () => {
    expect(fileTabId('s1', 'out\\deck.html')).toBe('file:s1:out/deck.html');
    expect(fileTabLabel('C:\\out\\deck.html')).toBe('deck.html');
    expect(fileTabLabel('out/dir/')).toBe('dir');
    expect(fileTabLabel('')).toBe('');
  });

  it('validates every persisted tab kind and rejects malformed entries', () => {
    const f = feature({ id: 'f1', summary: 'Done', orderIndex: undefined, parentFeatureId: 'p' });
    const valid = (tab: unknown) => isWorkspaceTabsState({ tabs: [tab], activeId: null });
    expect(valid({ kind: 'review-board', id: 'r', label: 'R', feature: f })).toBe(true);
    expect(valid({ kind: 'pr-review-tracker', id: 't', label: 'T', feature: f, prs: [{ featureId: 'c', number: 1, title: 'x' }] })).toBe(true);
    expect(valid({ kind: 'pr-review-tracker', id: 't', label: 'T', feature: f, prs: [{ featureId: 'c', number: '1', title: 'x' }] })).toBe(false);
    expect(valid({ kind: 'agent', id: 'a', label: 'A', agentId: 'x', attachmentId: 'y', feature: f })).toBe(true);
    expect(valid({ kind: 'agent', id: 'a', label: 'A', agentId: 1, attachmentId: 'y', feature: f })).toBe(false);
    expect(valid({ kind: 'repo', id: 'r', label: 'R', repo: repo({ id: 'r1' }) })).toBe(true);
    expect(valid({ ...sessionTab(session({ id: 's', exitCode: 0, groupId: 'g' })) })).toBe(true);
    expect(valid({ ...sessionTab(session({ id: 's', exitCode: '0' as unknown as number })) })).toBe(false);
    expect(valid(fileTab())).toBe(true);
    expect(valid({ ...fileTab(), mode: 'source' })).toBe(true);
    expect(valid({ ...fileTab(), mode: 'raw' })).toBe(false);
    expect(valid({ kind: 'changes', id: 'c', label: 'C', session: s1, path: null, mode: 'code-graph' })).toBe(true);
    expect(valid({ kind: 'changes', id: 'c', label: 'C', session: s1, path: null, mode: 'toString' })).toBe(false);
    expect(valid({ kind: 'mystery', id: 'm', label: 'M' })).toBe(false);
    expect(valid({ kind: 1, id: 'm', label: 'M' })).toBe(false);
    expect(valid('tab')).toBe(false);
    expect(valid({ kind: 'feature', id: 'f', label: 'F', feature: { ...f, orderIndex: 'x' } })).toBe(false);
  });

  it('returns the same state when nothing needs normalizing and drops duplicates otherwise', () => {
    const state = openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(s1));
    expect(normalizeWorkspaceTabsState(state)).toBe(state);
    const doubled = normalizeWorkspaceTabsState({ ...state, tabs: [...state.tabs, ...state.tabs] });
    expect(doubled.tabs).toHaveLength(1);
  });

  it('activates a file tab beside its console', () => {
    let state = openWorkspaceTab(emptyWorkspaceTabsState(), sessionTab(s1));
    state = openWorkspaceTab(state, fileTab());
    expect(activateWorkspaceTab(state, fileTab().id)).toMatchObject({ activeId: 's1', splitId: fileTab().id });
  });

  it('reconciles file, repo, changes and tracker tabs against partial sources', () => {
    const unnamed = { ...s1, name: '  ' };
    const parent = feature({ id: 'p' });
    const state: ReturnType<typeof emptyWorkspaceTabsState> = {
      tabs: [
        fileTab(), sessionTab(s1, 'Kept label'),
        { kind: 'changes', id: changesTabId('s1'), label: 'Changes · old', session: s1, path: null },
        { kind: 'repo', id: 'repo:r1', label: 'old', repo: repo({ id: 'r1' }) },
        { kind: 'repo', id: 'repo:r2', label: 'gone', repo: repo({ id: 'r2' }) },
        { kind: 'pr-review-tracker', id: 'bulk', label: 'Bulk', feature: parent, prs: [{ featureId: 'c', number: 1, title: 'x' }] },
      ],
      activeId: 's1',
      splitId: null,
    };
    const next = reconcileWorkspaceTabsState(state, {
      sessionsByFeature: new Map([['f1', new Map([['s1', unnamed]])]]),
      repos: new Map([['r1', repo({ id: 'r1', name: 'acme/renamed' })]]),
    });
    expect(next.tabs.map((tab) => tab.label)).toEqual(['deck.html', 'Kept label', 'Changes · old', 'acme/renamed', 'Bulk Review · Feature']);
    expect(next.tabs[0]).toMatchObject({ session: unnamed });
    expect(reconcileWorkspaceTabsState({ ...state, tabs: state.tabs.slice(3, 4) }, {}).tabs[0]?.label).toBe('old');
  });
});
