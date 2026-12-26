import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NetworkCenter } from './network-center.js';

function renderCenter(open = true) {
  const onClose = vi.fn();
  const view = render(<NetworkCenter open={open} onClose={onClose} />);
  return { ...view, onClose };
}

function results() {
  return document.querySelector('.netcenter-results') as HTMLElement;
}

describe('NetworkCenter', () => {
  it('renders nothing while closed', () => {
    renderCenter(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows a focused dialog listing every integration grouped by provider', () => {
    renderCenter();
    const dialog = screen.getByRole('dialog', { name: 'Network Activity Center' });
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveTextContent('8 integrations · 6 authenticated · 6 sensitive.');
    expect(within(results()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent))
      .toEqual(['GitHub', 'Azure DevOps', 'GitHub Copilot', 'Microsoft', 'MCP servers']);
    const azure = screen.getByText('List repositories and pull requests in configured Azure DevOps orgs.').closest('li')!;
    expect(within(azure).getByText('Authenticated')).toBeInTheDocument();
    expect(within(azure).getByText('Configurable')).toBeInTheDocument();
    expect(within(azure).getByText('vssps.dev.azure.com')).toBeInTheDocument();
    const bootstrap = screen.getByText('One-time download of the agency CLI toolchain installer.').closest('li')!;
    expect(within(bootstrap).getByText('No sensitive data')).toBeInTheDocument();
    expect(within(bootstrap).queryByText('Authenticated')).not.toBeInTheDocument();
    expect(within(bootstrap).queryByText('Configurable')).not.toBeInTheDocument();
  });

  it('traps Tab inside the dialog and restores focus to its opener on close', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const view = render(<NetworkCenter open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Network Activity Center' });
    expect(dialog).toHaveFocus();
    const focusables = dialog.querySelectorAll<HTMLElement>('button, input, select');
    focusables[focusables.length - 1].focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(focusables[0]).toHaveFocus();
    view.rerender(<NetworkCenter open={false} onClose={vi.fn()} />);
    expect(opener).toHaveFocus();
    opener.remove();
  });
  it('filters by search, category, sensitivity and authentication, with an empty state', () => {
    renderCenter();
    const categoryGroup = screen.getByRole('group', { name: 'Category' });
    const sensitivityGroup = screen.getByRole('group', { name: 'Sensitivity' });

    fireEvent.click(within(categoryGroup).getByRole('button', { name: 'Tooling' }));
    expect(within(categoryGroup).getByRole('button', { name: 'Tooling' })).toHaveClass('is-active');
    expect(within(categoryGroup).getByRole('button', { name: 'All' })).not.toHaveClass('is-active');
    expect(within(results()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Microsoft']);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Authenticated only' }));
    expect(screen.getByText('No integrations match these filters.')).toBeInTheDocument();

    fireEvent.click(within(categoryGroup).getByRole('button', { name: 'All' }));
    fireEvent.click(within(sensitivityGroup).getByRole('button', { name: 'Low sensitivity' }));
    expect(within(sensitivityGroup).getByRole('button', { name: 'Low sensitivity' })).toHaveClass('is-active');
    expect(within(results()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['MCP servers']);

    fireEvent.click(within(sensitivityGroup).getByRole('button', { name: 'Any sensitivity' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Authenticated only' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'device' } });
    expect(within(results()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['GitHub']);
    expect(screen.getByText('Sign in with the GitHub device-authorization flow.')).toBeInTheDocument();
  });

  it('closes from the close button, Escape and a backdrop click only', () => {
    const { onClose } = renderCenter();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.mouseDown(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
