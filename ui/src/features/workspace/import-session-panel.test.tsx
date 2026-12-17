import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImportableSession, Session } from '../../lib/types.js';
import { ImportSessionPanel } from './import-session-panel.js';

const api = {
  listImportableSessions: vi.fn<() => Promise<ImportableSession[]>>(),
  importSession: vi.fn<(featureId: string, input: { provider: string; externalId: string }) => Promise<Session>>(),
};
vi.mock('../../app/api-context.js', () => ({ useApi: () => api }));

function past(overrides: Partial<ImportableSession> & { externalId: string; title: string }): ImportableSession {
  return {
    provider: 'agency', cwd: null, repository: null, branch: null, model: null, messageCount: 2,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', ...overrides,
  };
}

const sessions = [
  past({ externalId: 'e1', title: 'Fix parser', repository: 'acme/app', branch: 'main', model: 'gpt-5' }),
  past({ externalId: 'e2', title: 'Write docs', repository: 'acme/docs' }),
  past({ externalId: 'e3', title: 'Scratch', provider: 'claude' }),
];

afterEach(() => vi.clearAllMocks());

function renderPanel() {
  const onImported = vi.fn();
  const onCancel = vi.fn();
  render(<ImportSessionPanel featureId="f1" onImported={onImported} onCancel={onCancel} />);
  return { onImported, onCancel };
}

describe('ImportSessionPanel', () => {
  it('lists past sessions with their metadata and filters them', async () => {
    api.listImportableSessions.mockResolvedValue(sessions);
    const { onCancel } = renderPanel();
    expect(screen.getByText('Loading sessions')).toBeInTheDocument();
    expect(await screen.findByText('acme/app·main')).toBeInTheDocument();
    expect(screen.getByText('acme/docs')).toBeInTheDocument();
    expect(screen.getAllByText('2 msg')).toHaveLength(3);
    const filter = screen.getByRole('textbox', { name: 'Filter importable sessions' });
    fireEvent.change(filter, { target: { value: ' CLAUDE ' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.change(filter, { target: { value: 'nothing-matches' } });
    expect(screen.getByText('No importable sessions found.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('imports the chosen session, locking other rows while busy', async () => {
    api.listImportableSessions.mockResolvedValue(sessions);
    let resolve!: (session: Session) => void;
    api.importSession.mockReturnValue(new Promise((r) => { resolve = r; }));
    const { onImported } = renderPanel();
    fireEvent.click(await screen.findByTitle('Import “Fix parser”'));
    expect(screen.getByText('Importing…')).toBeInTheDocument();
    expect(screen.getByTitle('Import “Write docs”')).toBeDisabled();
    expect(api.importSession).toHaveBeenCalledWith('f1', { provider: 'agency', externalId: 'e1' });
    resolve({ id: 's9' } as Session);
    await waitFor(() => expect(onImported).toHaveBeenCalledWith({ id: 's9' }));
    expect(screen.queryByText('Importing…')).toBeNull();
  });

  it('reports import and listing failures', async () => {
    api.listImportableSessions.mockResolvedValue(sessions);
    api.importSession.mockRejectedValueOnce(new Error('already imported')).mockRejectedValueOnce('denied');
    renderPanel();
    fireEvent.click(await screen.findByTitle('Import “Scratch”'));
    expect(await screen.findByRole('alert')).toHaveTextContent('already imported');
    fireEvent.click(screen.getByTitle('Import “Scratch”'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('denied'));
  });

  it('shows a listing error with an empty state', async () => {
    api.listImportableSessions.mockRejectedValue(new Error('store unavailable'));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent('store unavailable');
    expect(screen.getByText('No importable sessions found.')).toBeInTheDocument();
  });
});