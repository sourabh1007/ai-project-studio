import { writePersisted, type KeyValueStore } from './persisted-state.js';
import { normalizeTeamRoster } from './team-roster.js';

export interface SavedTeam {
  id: string;
  name: string;
  members: string[];
}

export const SAVED_TEAMS_KEY = 'prReviewSavedTeams';
export const MAX_SAVED_TEAMS = 30;

export function normalizeSavedTeams(value: unknown): SavedTeam[] {
  if (!Array.isArray(value)) return [];
  const teams: SavedTeam[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(entry.id)
      || typeof entry.name !== 'string' || !entry.name.trim()) continue;
    const name = entry.name.trim().slice(0, 80);
    const key = name.toLowerCase();
    if (ids.has(entry.id) || names.has(key)) continue;
    teams.push({ id: entry.id, name, members: normalizeTeamRoster(entry.members) });
    ids.add(entry.id);
    names.add(key);
    if (teams.length === MAX_SAVED_TEAMS) break;
  }
  return teams;
}

export function loadSavedTeams(store: KeyValueStore): SavedTeam[] {
  try {
    return normalizeSavedTeams(JSON.parse(store.getItem(SAVED_TEAMS_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveTeams(store: KeyValueStore, teams: readonly SavedTeam[]): boolean {
  return writePersisted(store, SAVED_TEAMS_KEY, normalizeSavedTeams(teams));
}
