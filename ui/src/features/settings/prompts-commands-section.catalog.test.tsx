import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import { PromptsCommandsSection } from './prompts-commands-section.js';

vi.mock('./prompts-catalog.js', () => ({
  PROMPT_CATALOG: [{
    id: 'cli', title: 'CLI commands', description: 'Commands sent to the CLI.', fields: [],
    readOnly: [{ id: 'cli-login', label: 'CLI login', description: 'Signs the CLI in.', text: '/login', command: true }],
  }],
}));

it('labels documented CLI commands as commands rather than read-only prompts', async () => {
  const api = { getConfig: vi.fn().mockResolvedValue({ namespaces: [], defaults: {}, current: {}, overrides: {} }) };
  render(<ApiProvider value={api as unknown as ApiClient}><PromptsCommandsSection embedded /></ApiProvider>);
  expect(await screen.findByText('CLI login')).toBeInTheDocument();
  expect(screen.getByText('Command')).toBeInTheDocument();
  expect(screen.queryByText('Read-only')).toBeNull();
});