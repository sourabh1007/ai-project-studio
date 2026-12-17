import { useId, useState } from 'react';
import { Button, ErrorText } from '../../components/ui.js';
import { useSavedTeams } from '../../hooks/use-saved-teams.js';
import { MAX_SAVED_TEAMS, type SavedTeam } from '../../lib/saved-teams.js';
import { MAX_TEAM_MEMBERS, normalizeTeamRoster } from '../../lib/team-roster.js';

export function TeamsSection() {
  const { teams, save } = useSavedTeams();
  const [editing, setEditing] = useState<SavedTeam | null>(null);
  const [name, setName] = useState('');
  const [members, setMembers] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const edit = (team: SavedTeam) => {
    setEditing(team);
    setName(team.name);
    setMembers(team.members.join('\n'));
    setError(null);
  };
  const persist = (next: SavedTeam[]) => {
    if (!save(next)) { setError('Teams could not be saved on this device. Your changes have not been stored.'); return false; }
    setError(null);
    return true;
  };
  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) { setError('Enter a team name.'); return; }
    if (editing!.id && !teams.some((team) => team.id === editing!.id)) {
      setError('This team was deleted in another view. Cancel and create a new team.'); return;
    }
    if (editing!.id && JSON.stringify(teams.find((team) => team.id === editing!.id)) !== JSON.stringify(editing)) {
      setError('This team changed in another view. Cancel and reopen it before saving.'); return;
    }
    if (!editing!.id && teams.length >= MAX_SAVED_TEAMS) {
      setError(`You can save up to ${MAX_SAVED_TEAMS} teams. Delete a team first.`); return;
    }
    if (teams.some((team) => team.id !== editing!.id && team.name.toLowerCase() === trimmed.toLowerCase())) {
      setError('A team with that name already exists.'); return;
    }
    const entries = members.split(/[,\n]/).map((member) => member.trim().replace(/^@/, '')).filter(Boolean);
    if (entries.some((entry) => entry.length > 160)) {
      setError('Use at most 160 characters for each member.'); return;
    }
    if (new Set(entries.map((member) => member.toLowerCase())).size > MAX_TEAM_MEMBERS) {
      setError(`Use at most ${MAX_TEAM_MEMBERS} members.`); return;
    }
    const roster = normalizeTeamRoster(entries);
    if (!roster.length) { setError('Add at least one git username or author name.'); return; }
    const team = { id: editing!.id || crypto.randomUUID(), name: trimmed, members: roster };
    const next = editing!.id ? teams.map((entry) => entry.id === team.id ? team : entry) : [...teams, team];
    if (persist(next)) setEditing(null);
  };
  return <section className="teams-settings" aria-label="Saved teams">
    <p className="page-subtitle">Save named teams for PR reviews, then choose a whole team or one member in the PR picker. Teams are local to this IDE profile; they do not change GitHub or Azure DevOps membership or permissions.</p>
    <div className="teams-list">
      {teams.map((team) => <div className="teams-list-row" key={team.id}>
        <div><strong>{team.name}</strong><span>{team.members.length} member{team.members.length === 1 ? '' : 's'}</span></div>
        <Button variant="ghost" onClick={() => edit(team)} ariaLabel={`Edit ${team.name}`}>Edit</Button>
        <Button variant="ghost" onClick={() => setDeleting(team.id)} ariaLabel={`Delete ${team.name}`}>Delete</Button>
        {deleting === team.id && <div className="teams-delete" role="group" aria-label={`Delete ${team.name} confirmation`}>
          <p>Delete this saved team? Accounts, provider membership and imported PRs will not be changed.</p>
          <Button variant="danger" onClick={() => {
            if (persist(teams.filter((entry) => entry.id !== team.id))) {
              setDeleting(null);
              if (editing?.id === team.id) setEditing(null);
            }
          }}>Confirm delete</Button>
          <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
        </div>}
      </div>)}
      {!teams.length && !editing && <p className="muted">No saved teams yet.</p>}
    </div>
    {editing ? <form className="teams-editor" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <label htmlFor={`${id}-name`}>Team name</label>
      <input id={`${id}-name`} className="input" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
      <label htmlFor={`${id}-members`}>Members</label>
      <textarea id={`${id}-members`} className="input" value={members} rows={4} maxLength={32_000} aria-describedby={`${id}-help`}
        onChange={(event) => setMembers(event.target.value)} />
      <p id={`${id}-help`} className="field-hint">One git username or exact PR author name per line, or separate entries with commas. Matching ignores case. Up to {MAX_TEAM_MEMBERS} members, 160 characters each.</p>
      <div className="teams-editor-actions"><Button type="submit">Save team</Button><Button variant="ghost" onClick={() => { setEditing(null); setError(null); }}>Cancel</Button></div>
    </form> : <Button variant="secondary" disabled={teams.length >= MAX_SAVED_TEAMS}
      onClick={() => edit({ id: '', name: '', members: [] })}>New team</Button>}
    <ErrorText error={error} />
  </section>;
}
