import { describe, expect, it, vi } from 'vitest';
import {
  argFlag, argNumber, argText, describeIdeCommand, isStringList, isWebUrl, newStartupAnswerId, parseIdeCommand,
  patternProblem, poolSize, publishScreen, queueWorkspaceAction, readScreen, subscribeWorkspaceActions,
  takeWorkspaceActions, withCodeGraphSession,
} from './ide-commands.js';
import type { Session } from './types.js';

describe('ide commands', () => {
  it('remembers consoles that asked for a Code graph, newest last and bounded', () => {
    expect(withCodeGraphSession(['a', 'b'], 'a')).toEqual(['b', 'a']);
    expect(withCodeGraphSession(['a', 'b'], 'c', 2)).toEqual(['b', 'c']);
  });

  it('validates persisted session lists', () => {
    expect(isStringList(['a'])).toBe(true);
    expect(isStringList(['a', 1])).toBe(false);
    expect(isStringList('a')).toBe(false);
  });

  it('parses stream commands and rejects anything else', () => {
    const full = parseIdeCommand(JSON.stringify({ id: 'c1', command: 'open_file', title: 'Open a file', args: { path: 'a.md' },
      origin: { sessionId: 's1', featureId: 7 }, requiresApproval: true, createdAt: 't' }));
    expect(full).toEqual({ id: 'c1', command: 'open_file', title: 'Open a file', args: { path: 'a.md' },
      origin: { sessionId: 's1', featureId: null }, requiresApproval: true, createdAt: 't' });
    expect(parseIdeCommand(JSON.stringify({ id: 'c2', command: 'notify', args: [], origin: null }))).toEqual({
      id: 'c2', command: 'notify', title: 'notify', args: {}, origin: { sessionId: null, featureId: null },
      requiresApproval: false, createdAt: '' });
    expect(parseIdeCommand('{')).toBeNull();
    expect(parseIdeCommand('null')).toBeNull();
    expect(parseIdeCommand(JSON.stringify({ id: 'c3' }))).toBeNull();
  });

  it('describes commands and reads typed arguments', () => {
    const command = parseIdeCommand(JSON.stringify({ id: 'c', command: 'x', title: 'Resize', args: { size: 4, name: 'a', on: true } }))!;
    expect(describeIdeCommand(command)).toBe('Resize (size: 4, name: a, on: true)');
    expect(describeIdeCommand({ ...command, args: {} })).toBe('Resize');
    expect([argText(command, 'name'), argText(command, 'size')]).toEqual(['a', undefined]);
    expect([argFlag(command, 'on'), argFlag(command, 'name')]).toEqual([true, undefined]);
    expect([argNumber(command, 'size'), argNumber(command, 'name')]).toEqual([4, undefined]);
  });

  it('queues workspace actions until the workspace takes them', () => {
    const listener = vi.fn();
    const session = { id: 's1' } as Session;
    const off = subscribeWorkspaceActions(listener);
    queueWorkspaceAction({ type: 'open-file', session, path: 'C:/deck.html' });
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    queueWorkspaceAction({ type: 'open-session-view', session, view: 'code-graph' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(takeWorkspaceActions().map((action) => action.type)).toEqual(['open-file', 'open-session-view']);
    expect(takeWorkspaceActions()).toEqual([]);
  });

  it('keeps the screen description current', () => {
    publishScreen({ view: 'workspace' });
    publishScreen({ activeTab: 's1', tabs: [{ id: 's1', kind: 'session', label: 'Deck' }] });
    expect(readScreen()).toEqual({ view: 'workspace', activeTab: 's1', splitTab: null, tabs: [{ id: 's1', kind: 'session', label: 'Deck' }] });
  });

  it('checks web links, pool sizes, answer patterns and ids', () => {
    expect([isWebUrl('https://x.dev'), isWebUrl('http://x'), isWebUrl('file:///c'), isWebUrl('nope')]).toEqual([true, true, false, false]);
    expect([poolSize(4), poolSize(0), poolSize(33), poolSize(1.5), poolSize(-1), poolSize(undefined)]).toEqual([4, 0, null, null, null, null]);
    expect([patternProblem('trust'), patternProblem(' '), patternProblem('(')]).toEqual([null, 'Enter the text to look for.', 'This is not a valid pattern.']);
    const answer = { id: 'custom-2', label: '', pattern: 'x', keys: '', enabled: true };
    expect(newStartupAnswerId([answer])).toBe('custom-3');
    expect(newStartupAnswerId([])).toBe('custom-1');
  });
});
