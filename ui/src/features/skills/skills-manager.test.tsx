import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import { ApiError, type ApiClient } from '../../lib/api.js';
import type { Skill } from '../../lib/types.js';
import { SkillsManager } from './skills-manager.js';

const cosmos: Skill = {
  id: 'cosmos-auth', name: 'Cosmos DB: Authentication and trust boundaries', kind: 'instruction',
  instructions: 'Our edited authorization checklist.', removalInstructions: '', recommendedScope: 'feature', createdAt: '',
};
const general: Skill = { ...cosmos, id: 'general', name: 'General review' };

describe('Cosmos DB Skills library section', () => {
  it('groups relevant IDE checklists separately while retaining editable instructions and per-card actions', async () => {
    const api = {
      listSkills: vi.fn().mockResolvedValue([cosmos, general]),
      updateSkill: vi.fn().mockResolvedValue(cosmos),
      deleteSkill: vi.fn().mockResolvedValue(undefined),
    };
    render(<ApiProvider value={api as unknown as ApiClient}><SkillsManager /></ApiProvider>);
    const section = await screen.findByRole('region', { name: 'Cosmos DB IDE skills' });
    expect(within(section).getByText(cosmos.instructions)).toBeVisible();
    expect(within(section).queryByText(general.name)).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Other IDE skills' })).getByText(general.name)).toBeVisible();
    expect(within(section).getByRole('button', { name: `Download ${cosmos.name}` })).toBeEnabled();
    fireEvent.click(within(section).getByRole('button', { name: `Edit ${cosmos.name}` }));
    expect(screen.getByLabelText('Instructions')).toHaveValue(cosmos.instructions);
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Verify denied and allowed callers.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updateSkill).toHaveBeenCalledWith(cosmos.id,
      expect.objectContaining({ instructions: 'Verify denied and allowed callers.' })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: `Delete ${cosmos.name}` }));
    await waitFor(() => expect(api.deleteSkill).toHaveBeenCalledWith(cosmos.id));
  });
});

describe('Skills library management', () => {
  const file = (content: string) => Object.assign(new File([content], 'skills.json', { type: 'application/json' }), { text: async () => content });
  function mount(overrides: Record<string, unknown> = {}) {
    const api = {
      listSkills: vi.fn().mockResolvedValue([general]),
      createSkill: vi.fn().mockResolvedValue(general),
      updateSkill: vi.fn().mockResolvedValue(general),
      deleteSkill: vi.fn().mockResolvedValue(undefined),
      exportSkill: vi.fn().mockResolvedValue({ name: 'General review' }),
      exportSkills: vi.fn().mockResolvedValue([{ name: 'General review' }]),
      importSkill: vi.fn().mockResolvedValue(general),
      ...overrides,
    };
    const view = render(<ApiProvider value={api as unknown as ApiClient}><SkillsManager /></ApiProvider>);
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    return { api, view, input };
  }

  it('creates skills from the empty state and the header, and cancels dialogs', async () => {
    const { api } = mount({ listSkills: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([general]) });
    expect(await screen.findByText('No skills yet')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'New skill' }).at(-1)!);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New skill' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'New skill' })[0]!);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getAllByRole('button', { name: 'New skill' })[0]!);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'TDD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
    await waitFor(() => expect(api.createSkill).toHaveBeenCalledWith(expect.objectContaining({ name: 'TDD', kind: 'instruction', recommendedScope: 'any' })));
    expect(await screen.findByText('General review')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit General review' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit skill' })).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit General review' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('downloads one or all skills as JSON', async () => {
    const createObjectURL = vi.fn(() => 'blob:skills');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { api } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Download General review' }));
    await waitFor(() => expect(api.exportSkill).toHaveBeenCalledWith('general'));
    fireEvent.click(screen.getByRole('button', { name: 'Download all' }));
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledTimes(2));
    expect(click).toHaveBeenCalledTimes(2);
    click.mockRestore();
  });

  it('reports delete and load failures and retries loading', async () => {
    const { api } = mount({
      listSkills: vi.fn().mockResolvedValueOnce([general]).mockRejectedValueOnce(new Error('Store offline')).mockResolvedValue([general]),
      deleteSkill: vi.fn().mockRejectedValueOnce(new Error('In use')).mockRejectedValueOnce('locked').mockResolvedValue(undefined),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete General review' }));
    expect(await screen.findByText('In use')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete General review' }));
    expect(await screen.findByText('locked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete General review' }));
    expect(await screen.findByText(/The list is unknown, not empty/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry loading skills/ }));
    await waitFor(() => expect(api.listSkills).toHaveBeenCalledTimes(3));
  });

  it('imports uploaded skills, separates rejected from uncertain outcomes and retries the rest', async () => {
    const importSkill = vi.fn()
      .mockResolvedValueOnce(general)
      .mockRejectedValueOnce(new ApiError(400, 'Invalid skill'))
      .mockResolvedValueOnce(general)
      .mockRejectedValueOnce(new Error('Network dropped'));
    const { input, api } = mount({ importSkill });
    await screen.findByText('General review');
    fireEvent.change(input, { target: { files: [file(JSON.stringify([{ name: 'a' }, { name: 'b' }]))] } });
    expect(await screen.findByText(/1 skill\(s\) imported\. Invalid skill The rejected and unattempted skills can be retried\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry 1 remaining skill(s)' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Retry 1 remaining/ })).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('2 skill(s) imported in this batch.');
    fireEvent.change(input, { target: { files: [file(JSON.stringify({ name: 'c' }))] } });
    expect(await screen.findByText(/The last skill may have been imported/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 outcome(s) remain unconfirmed');
    fireEvent.change(input, { target: { files: [file(JSON.stringify({ name: 'c' }))] } });
    await waitFor(() => expect(importSkill).toHaveBeenCalledTimes(4));
    fireEvent.change(input, { target: { files: [file('not json')] } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [Object.assign(new File(['x'], 'x.json'), { text: () => Promise.reject('unreadable') })] } });
    expect(await screen.findByText('unreadable')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [] } });
    expect(api.importSkill).toHaveBeenCalledTimes(4);
  });

  it('ignores another upload while one is running and reports non-error import failures', async () => {
    let finish!: () => void;
    const importSkill = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { input } = mount({ importSkill });
    await screen.findByText('General review');
    fireEvent.change(input, { target: { files: [file(JSON.stringify({ name: 'x' }))] } });
    await waitFor(() => expect(importSkill).toHaveBeenCalledOnce());
    fireEvent.change(input, { target: { files: [file(JSON.stringify({ name: 'y' }))] } });
    await act(async () => { finish(); });
    expect(importSkill).toHaveBeenCalledOnce();
    importSkill.mockImplementationOnce(() => Promise.reject('boom'));
    fireEvent.change(input, { target: { files: [file(JSON.stringify({ name: 'z' }))] } });
    expect(await screen.findByText(/0 skill\(s\) imported\. boom/)).toBeInTheDocument();
  });

  it('opens the file picker from Upload', async () => {
    const { input } = mount();
    const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    expect(click).toHaveBeenCalledOnce();
  });
});
