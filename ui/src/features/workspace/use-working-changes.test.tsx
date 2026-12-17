import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TestsToggle } from './tests-toggle.js';
import { errorText, useWorkingChanges } from './use-working-changes.js';

const api = { getWorkingChanges: vi.fn() };
vi.mock('../../app/api-context.js', () => ({ useApi: () => api }));

describe('errorText', () => {
  it('describes errors and other thrown values', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText('offline')).toBe('offline');
  });
});

describe('useWorkingChanges', () => {
  it('ignores a load that settles after the view unmounts', async () => {
    let settle!: { resolve: (value: unknown) => void; reject: (cause: unknown) => void };
    api.getWorkingChanges.mockImplementation(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
    const first = renderHook(() => useWorkingChanges('s1', { active: true, scanUntracked: false }));
    first.unmount();
    settle.resolve({ files: [] });
    const second = renderHook(() => useWorkingChanges('s1', { active: true, scanUntracked: true }));
    second.unmount();
    settle.reject(new Error('late'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.getWorkingChanges).toHaveBeenCalledTimes(2);
    expect(second.result.current).toMatchObject({ loading: true, error: null, data: null });
  });
});

describe('TestsToggle', () => {
  it('describes hidden tests only when some are excluded', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TestsToggle include={false} onChange={onChange} hidden={0} />);
    const toggle = screen.getByRole('switch', { name: 'Tests' });
    expect(toggle).toHaveAttribute('title', 'Show test files and test projects');
    rerender(<TestsToggle include={false} onChange={onChange} hidden={2} />);
    expect(screen.getByRole('switch', { name: 'Tests, 2 hidden' })).toHaveAttribute('title', 'Show test files and test projects (2 hidden)');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});