import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionFile } from '../../lib/types.js';
import { SessionFiles } from './session-files.js';

const api = { listSessionFiles: vi.fn<(id: string) => Promise<SessionFile[]>>() };
vi.mock('../../app/api-context.js', () => ({ useApi: () => api }));

const files = [
  { path: 'C:/repo/src/a.ts', name: 'a.ts', dir: 'src', tool: 'create' },
  { path: 'C:/repo/b.md', name: 'b.md', dir: '', tool: 'edit' },
] as unknown as SessionFile[];

afterEach(() => {
  delete (window as unknown as { desktop?: unknown }).desktop;
  api.listSessionFiles.mockReset();
});

describe('SessionFiles', () => {
  it('shows an empty state with the load error', async () => {
    api.listSessionFiles.mockRejectedValue(new Error('store offline'));
    render(<SessionFiles sessionId="s1" />);
    expect(screen.getByText('Loading files')).toBeInTheDocument();
    expect(await screen.findByText('No files changed in this session.')).toBeInTheDocument();
    expect(screen.getByText(/store offline/)).toBeInTheDocument();
  });

  it('lists created and edited files as informational rows in the browser', async () => {
    api.listSessionFiles.mockResolvedValue(files);
    render(<SessionFiles sessionId="s1" />);
    expect(await screen.findByTitle('C:/repo/src/a.ts')).toHaveTextContent('a.tssrc');
    expect(screen.getByTitle('Created')).toBeInTheDocument();
    expect(screen.getByTitle('Edited')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reveals a file in the OS explorer from the desktop app', async () => {
    const revealFile = vi.fn();
    (window as unknown as { desktop: unknown }).desktop = { revealFile };
    api.listSessionFiles.mockResolvedValue(files);
    render(<SessionFiles sessionId="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: /b\.md/ }));
    expect(revealFile).toHaveBeenCalledWith('C:/repo/b.md');
  });
});