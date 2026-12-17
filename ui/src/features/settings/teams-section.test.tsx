import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamsSection } from './teams-section.js';
import { SAVED_TEAMS_KEY } from '../../lib/saved-teams.js';

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());
const saved = () => JSON.parse(window.localStorage.getItem(SAVED_TEAMS_KEY) ?? '[]');
function fill(name = 'Core team', members = '@alice, Bob\nalice') {
  fireEvent.change(screen.getByLabelText('Team name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Members'), { target: { value: members } });
}
describe('TeamsSection', () => {
  it('creates, edits and deletes a named team without changing provider membership', () => {
    render(<TeamsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'New team' }));
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(saved()[0]).toMatchObject({ name: 'Core team', members: ['alice', 'Bob'] });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Core team' }));
    fill('Payments', 'charlie');
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(saved()[0]).toMatchObject({ name: 'Payments', members: ['charlie'] });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Payments' }));
    expect(saved()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(saved()).toEqual([]);
    expect(screen.getByText('No saved teams yet.')).toBeInTheDocument();
  });
  it('rejects empty names, missing members, duplicate names and excessive rosters', () => {
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify([{ id: 'existing', name: 'Existing', members: [] }]));
    render(<TeamsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'New team' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a team name');
    fill('Existing', 'alice');
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('already exists');
    fill('New', '');
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('at least one');
    fill('New', Array.from({ length: 201 }, (_, i) => `member${i}`).join('\n'));
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('at most 200');
    expect(saved()).toHaveLength(1);
  });
  it('synchronizes external changes and refuses to save a team deleted in another view', () => {
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify([{ id: 'core', name: 'Core', members: ['alice'] }]));
    render(<TeamsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Core' }));
    window.localStorage.removeItem(SAVED_TEAMS_KEY);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_TEAMS_KEY })); });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('deleted in another view');
    expect(saved()).toEqual([]);
  });
  it('reports failed persistence without claiming success or removing the draft', () => {
    render(<TeamsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'New team' }));
    fill();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('have not been stored');
    expect(screen.getByLabelText('Team name')).toHaveValue('Core team');
    expect(saved()).toEqual([]);
  });
  it('does not overwrite a concurrent edit or silently truncate a roster', () => {
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify([{ id: 'core', name: 'Core', members: ['alice'] }]));
    render(<TeamsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Core' }));
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify([{ id: 'core', name: 'Core', members: ['bob'] }]));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_TEAMS_KEY })); });
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('changed in another view');
    expect(saved()[0].members).toEqual(['bob']);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'New team' }));
    fill('New', 'x'.repeat(161));
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('160 characters');
    expect(saved()).toHaveLength(1);
  });
});

describe('TeamsSection limits and editing', () => {
  it('refuses a new team when another view reached the saved-team limit', () => {
    const teams = (count: number) => JSON.stringify(Array.from({ length: count }, (_, i) => ({ id: `t${i}`, name: `Team ${i}`, members: ['a'] })));
    window.localStorage.setItem(SAVED_TEAMS_KEY, teams(29));
    render(<TeamsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'New team' }));
    window.localStorage.setItem(SAVED_TEAMS_KEY, teams(30));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SAVED_TEAMS_KEY })); });
    fill('Another', 'alice');
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('You can save up to 30 teams');
    expect(saved()).toHaveLength(30);
  });
  it('keeps other teams when one is edited, cancels a delete and closes the editor of a deleted team', () => {
    window.localStorage.setItem(SAVED_TEAMS_KEY, JSON.stringify([
      { id: 'core', name: 'Core', members: ['alice'] }, { id: 'web', name: 'Web', members: ['bob', 'carol'] },
    ]));
    render(<TeamsSection />);
    expect(screen.getByText('2 members')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Core' }));
    fill('Core', 'dave');
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }));
    expect(saved()).toEqual([{ id: 'core', name: 'Core', members: ['dave'] }, { id: 'web', name: 'Web', members: ['bob', 'carol'] }]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Web' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Delete Web confirmation' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Web' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Web' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(screen.queryByLabelText('Team name')).toBeNull();
    expect(saved()).toHaveLength(1);
  });
});