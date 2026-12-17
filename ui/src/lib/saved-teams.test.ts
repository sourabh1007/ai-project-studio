import { describe, expect, it, vi } from 'vitest';
import { loadSavedTeams, MAX_SAVED_TEAMS, normalizeSavedTeams, saveTeams, SAVED_TEAMS_KEY } from './saved-teams.js';

describe('saved teams', () => {
  it('validates names and IDs, normalizes rosters and removes duplicate teams', () => {
    expect(normalizeSavedTeams({})).toEqual([]);
    expect(normalizeSavedTeams([
      null, {}, { id: 7 }, { id: 'bad space' }, { id: 'ok', name: 7 }, { id: 'ok', name: ' ' },
      { id: 'a', name: ' Core ', members: ['bob', 'ALICE', 'alice'] },
      { id: 'a', name: 'Duplicate ID' }, { id: 'b', name: 'core' },
      { id: 'c', name: 'x'.repeat(100), members: false },
    ])).toEqual([
      { id: 'a', name: 'Core', members: ['ALICE', 'bob'] },
      { id: 'c', name: 'x'.repeat(80), members: [] },
    ]);
    expect(normalizeSavedTeams(Array.from({ length: 40 }, (_, i) => ({ id: `${i}`, name: `Team ${i}` })))).toHaveLength(MAX_SAVED_TEAMS);
  });
  it('loads absent, valid, malformed and inaccessible storage safely, and reports write failures', () => {
    const store = { getItem: vi.fn().mockReturnValue(null), setItem: vi.fn(), removeItem: vi.fn() };
    expect(loadSavedTeams(store)).toEqual([]);
    store.getItem.mockReturnValue('[{"id":"a","name":"Core","members":["alice"]}]');
    const teams = loadSavedTeams(store);
    expect(teams[0].members).toEqual(['alice']);
    expect(saveTeams(store, teams)).toBe(true);
    expect(store.setItem).toHaveBeenCalledWith(SAVED_TEAMS_KEY, JSON.stringify(teams));
    store.getItem.mockReturnValue('{');
    expect(loadSavedTeams(store)).toEqual([]);
    store.getItem.mockImplementation(() => { throw new Error('blocked'); });
    store.setItem.mockImplementation(() => { throw new Error('full'); });
    expect(loadSavedTeams(store)).toEqual([]);
    expect(saveTeams(store, teams)).toBe(false);
  });
});
