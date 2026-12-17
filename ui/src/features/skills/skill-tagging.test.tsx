import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../app/api-context.js';
import type { ApiClient } from '../../lib/api.js';
import type { Skill } from '../../lib/types.js';
import { SkillChips } from './skill-chips.js';
import { SkillForm } from './skill-form.js';
import { SkillKindIcon, skillKindLabel, skillScopeLabel } from './skill-kind.js';
import { SkillTagger } from './skill-tagger.js';

const skill = (id: string, values: Partial<Skill> = {}): Skill => ({
  id, name: id, kind: 'instruction', instructions: '', removalInstructions: '', recommendedScope: 'any', createdAt: '', ...values,
});
const tagged = (id: string, attachmentId: string) => ({ ...skill(id), attachmentId });
const textFile = (content: string) => Object.assign(new File([content], 'notes.md'), { text: async () => content });

describe('skill tagging', () => {
  it('tags only skills recommended for the scope, untags, and reports failures', async () => {
    const onChange = vi.fn();
    const api = {
      listSkills: vi.fn().mockResolvedValue([skill('Any'), skill('Feature only', { recommendedScope: 'feature' }), skill('Session only', { recommendedScope: 'session', kind: 'task-plan' }), skill('Tagged')]),
      listSessionSkills: vi.fn().mockResolvedValue([tagged('Tagged', 'att-1')]),
      tagSkill: vi.fn().mockRejectedValueOnce(new Error('Tag failed')).mockRejectedValueOnce('tag refused').mockResolvedValue(undefined),
      untagSkill: vi.fn().mockRejectedValueOnce(new Error('Untag failed')).mockRejectedValueOnce('untag refused').mockResolvedValue(undefined),
    };
    render(<ApiProvider value={api as unknown as ApiClient}><SkillTagger scope="session" targetId="s1" label="Session skills" onChange={onChange} /></ApiProvider>);
    expect(await screen.findByText('Tagged')).toBeInTheDocument();
    expect(screen.getByText('Session skills')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add skill' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    expect(screen.queryByRole('button', { name: /Feature only/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Session only/ }));
    expect(await screen.findByText('Tag failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Session only/ }));
    expect(await screen.findByText('tag refused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Any/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tagged' }));
    expect(await screen.findByText('Untag failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tagged' }));
    expect(await screen.findByText('untag refused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tagged' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
  });

  it('shows an empty feature tag list with no available skills', async () => {
    const api = { listSkills: vi.fn().mockResolvedValue([]), listFeatureSkills: vi.fn().mockResolvedValue([]), tagSkill: vi.fn(), untagSkill: vi.fn().mockResolvedValue(undefined) };
    render(<ApiProvider value={api as unknown as ApiClient}><SkillTagger scope="feature" targetId="f1" /></ApiProvider>);
    expect(await screen.findByText('None')).toBeInTheDocument();
    expect(screen.getByText('Skills')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add skill' })).toBeDisabled();
  });

  it('shows an unknown tag list as empty with its error', async () => {
    const api = { listSkills: vi.fn().mockResolvedValue([]), listFeatureSkills: vi.fn().mockRejectedValue(new Error('Tags offline')), tagSkill: vi.fn(), untagSkill: vi.fn() };
    render(<ApiProvider value={api as unknown as ApiClient}><SkillTagger scope="feature" targetId="f1" /></ApiProvider>);
    expect(await screen.findByText('Tags offline')).toBeInTheDocument();
    expect(screen.getByText('None')).toBeInTheDocument();
  });

  it('untags without a change listener', async () => {
    const api = { listSkills: vi.fn().mockResolvedValue([skill('Other')]), listFeatureSkills: vi.fn().mockResolvedValue([tagged('Tagged', 'a')]), tagSkill: vi.fn().mockResolvedValue(undefined), untagSkill: vi.fn().mockResolvedValue(undefined) };
    render(<ApiProvider value={api as unknown as ApiClient}><SkillTagger scope="feature" targetId="f1" /></ApiProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Tagged' }));
    await waitFor(() => expect(api.untagSkill).toHaveBeenCalledWith('a'));
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    fireEvent.click(await screen.findByRole('button', { name: /Other/ }));
    await waitFor(() => expect(api.tagSkill).toHaveBeenCalledWith('Other', 'feature', 'f1'));
  });
});

describe('skill chips', () => {
  it('renders tagged feature and session skills and nothing when untagged', async () => {
    const api = { listFeatureSkills: vi.fn().mockResolvedValue([tagged('Feature skill', 'a')]), listSessionSkills: vi.fn().mockResolvedValue([]) };
    const view = render(<ApiProvider value={api as unknown as ApiClient}><SkillChips scope="feature" targetId="f" /></ApiProvider>);
    expect(await screen.findByText('Feature skill')).toHaveAttribute('title', 'Feature skill (instruction)');
    view.rerender(<ApiProvider value={api as unknown as ApiClient}><SkillChips scope="session" targetId="s" /></ApiProvider>);
    await waitFor(() => expect(screen.queryByLabelText('Tagged skills')).toBeNull());
  });
});

describe('skill form', () => {
  it('requires a name, attaches instruction files and reports save failures', async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('Duplicate')).mockRejectedValueOnce('nope').mockResolvedValue(undefined);
    const { container } = render(<SkillForm submitLabel="Add" onSubmit={onSubmit} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Plan ' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'task-plan' } });
    expect(screen.getByLabelText('When removed')).toHaveAttribute('placeholder', expect.stringContaining('cancel the plan'));
    fireEvent.change(screen.getByLabelText('Recommended for'), { target: { value: 'session' } });
    fireEvent.change(screen.getByLabelText('When removed'), { target: { value: 'Stop' } });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    expect(click).toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [textFile('  ')] } });
    expect(await screen.findByText('That file is empty.')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [textFile('First')] } });
    await waitFor(() => expect(screen.getByLabelText('Instructions')).toHaveValue('First'));
    fireEvent.change(input, { target: { files: [textFile('Second')] } });
    await waitFor(() => expect(screen.getByLabelText('Instructions')).toHaveValue('First\n\nSecond'));
    const broken = new File(['x'], 'bad.md');
    Object.defineProperty(broken, 'text', { value: () => Promise.reject(new Error('Unreadable')) });
    fireEvent.change(input, { target: { files: [broken] } });
    expect(await screen.findByText('Unreadable')).toBeInTheDocument();
    const odd = new File(['x'], 'odd.md');
    Object.defineProperty(odd, 'text', { value: () => Promise.reject('weird') });
    fireEvent.change(input, { target: { files: [odd] } });
    expect(await screen.findByText('weird')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [] } });
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Do it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Duplicate')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('nope')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith({ name: 'Plan', kind: 'task-plan', instructions: 'Do it', removalInstructions: 'Stop', recommendedScope: 'session' }));
  });

  it('falls back to raw values for unknown kinds and scopes', () => {
    expect(skillKindLabel('mystery' as never)).toBe('mystery');
    expect(skillScopeLabel('galaxy' as never)).toBe('galaxy');
    const { container } = render(<SkillKindIcon kind={'mystery' as never} />);
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
