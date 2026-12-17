import { useCallback, useEffect, useState } from 'react';
import { loadSavedTeams, normalizeSavedTeams, saveTeams, SAVED_TEAMS_KEY, type SavedTeam } from '../lib/saved-teams.js';

const CHANGED = 'studio:saved-teams-changed';

function readTeams(): SavedTeam[] {
  try { return loadSavedTeams(window.localStorage); } catch { return []; }
}

export function useSavedTeams() {
  const [teams, setTeams] = useState(readTeams);
  useEffect(() => {
    const refresh = () => setTeams(readTeams());
    const storage = (event: StorageEvent) => { if (!event.key || event.key === SAVED_TEAMS_KEY) refresh(); };
    window.addEventListener(CHANGED, refresh);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(CHANGED, refresh);
      window.removeEventListener('storage', storage);
    };
  }, []);
  const save = useCallback((value: SavedTeam[]) => {
    const next = normalizeSavedTeams(value);
    try {
      if (!saveTeams(window.localStorage, next)) return false;
    } catch { return false; }
    setTeams(next);
    window.dispatchEvent(new Event(CHANGED));
    return true;
  }, []);
  return { teams, save };
}
