import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  Button, Card, ConfirmDialog, DragHandle, EmptyState, ErrorText, IconBadge, Modal, Stat, StatusBadge,
  TRANSIENT_ERROR_MS, TransientErrorText,
} from './ui.js';
import { PageVisibility } from '../app/page-cache.js';

it('does not leave a cached hidden page modal or focus trap over the active screen', () => {
  const tree = (visible: boolean) => <PageVisibility.Provider value={visible}>
    <Modal title="Cached workspace dialog" onClose={() => {}}><input aria-label="Workspace input" /></Modal>
  </PageVisibility.Provider>;
  const view = render(tree(true));
  expect(screen.getByRole('dialog')).toBeVisible();
  view.rerender(tree(false));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const target = document.createElement('button');
  document.body.append(target);
  target.focus();
  expect(target).toHaveFocus();
  view.rerender(tree(true));
  expect(screen.getByRole('dialog')).toBeVisible();
  view.unmount();
  target.remove();
});

describe('StatusBadge', () => {
  it('renders a running state as an animated accent dot with a label', () => {
    render(<StatusBadge status="in_progress" />);

    const badge = screen.getByRole('img', { name: 'Running' });
    expect(badge).toBeInTheDocument();
    expect(badge.className).toContain('status-tone-running');
    expect(badge.className).toContain('is-animated');
    expect(badge.querySelector('.status-badge-dot.is-animated')).not.toBeNull();
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  it('renders success/failure with an icon glyph and semantic tone', () => {
    const { rerender } = render(<StatusBadge status="done" />);
    let badge = screen.getByRole('img', { name: 'Completed' });
    expect(badge.className).toContain('status-tone-success');
    expect(badge.querySelector('svg')).toBeInTheDocument();

    rerender(<StatusBadge status="error" />);
    badge = screen.getByRole('img', { name: 'Failed' });
    expect(badge.className).toContain('status-tone-failed');
    expect(badge.querySelector('svg')).toBeInTheDocument();
  });

  it('supports a compact, label-free variant with an sr-only label', () => {
    render(
      <StatusBadge status="queued" showLabel={false} label="Waiting in queue" />,
    );
    const badge = screen.getByRole('img', { name: 'Waiting in queue' });
    expect(badge.className).toContain('is-compact');
    expect(badge.querySelector('.sr-only')?.textContent).toBe('Waiting in queue');
  });
});

describe('Button', () => {
  it('applies the requested variant', () => {
    render(<Button variant="danger">Delete</Button>);
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain(
      'btn-danger',
    );
  });

  it('shows a spinner and blocks interaction while loading', () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    );
    const btn = screen.getByRole('button');
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.querySelector('.spinner')).not.toBeNull();
  });
});

describe('Modal', () => {
  it('plays an inert exit snapshot when the caller closes the dialog by unmounting it', () => {
    vi.useFakeTimers();
    document.documentElement.style.setProperty('--motion-modal-exit', '200ms');
    try {
      const view = render(<Modal title="Unmounted" onClose={() => {}}><button>Inside</button></Modal>);
      view.rerender(<></>);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      const ghost = document.querySelector('.modal-overlay');
      expect(ghost).toHaveClass('is-exiting');
      expect(ghost).toHaveAttribute('aria-hidden', 'true');
      expect((ghost as HTMLElement & { inert: boolean }).inert).toBe(true);
      act(() => vi.advanceTimersByTime(250));
      expect(document.querySelector('.modal-overlay')).toBeNull();
    } finally {
      cleanup();
      document.documentElement.style.removeProperty('--motion-modal-exit');
      vi.useRealTimers();
    }
  });
  it('animates dismissal once while blocking repeated actions and restores focus after the exit', () => {
    vi.useFakeTimers();
    document.documentElement.style.setProperty('--motion-modal-exit', '200ms');
    const action = vi.fn();
    const closed = vi.fn();
    function Example() {
      const [open, setOpen] = React.useState(false);
      return <><button onClick={() => setOpen(true)}>Launch animated dialog</button>
        {open && <Modal title="Animated" onClose={() => { closed(); setOpen(false); }}>
          <button onClick={action}>Confirm action</button>
        </Modal>}
      </>;
    }
    try {
      render(<Example />);
      const launcher = screen.getByRole('button', { name: 'Launch animated dialog' });
      launcher.focus();
      fireEvent.click(launcher);
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Confirm action' }));
      expect(action).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(199));
      expect(closed).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(closed).toHaveBeenCalledTimes(1);
      expect(launcher).toHaveFocus();
    } finally {
      cleanup();
      document.documentElement.style.removeProperty('--motion-modal-exit');
      vi.useRealTimers();
    }
  });

  it('moves focus into the dialog and restores the launcher on close', () => {
    function Example() {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>Launch</button>
          {open ? (
            <Modal title="Example modal" onClose={() => setOpen(false)}>
              <button type="button">Confirm</button>
            </Modal>
          ) : null}
        </div>
      );
    }

    render(<Example />);
    const launch = screen.getByRole('button', { name: 'Launch' });
    launch.focus();
    fireEvent.click(launch);

    const dialog = screen.getByRole('dialog', { name: 'Example modal' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(launch).toHaveFocus();
  });

  it('preserves an auto-focused field and restores the original external focus on close', () => {
    function Example({ open, onClose }: { open: boolean; onClose: () => void }) {
      return (
        <div>
          <input aria-label="External filter" />
          {open ? (
            <Modal title="Edit server" onClose={onClose}>
              <input aria-label="Server name" autoFocus />
            </Modal>
          ) : null}
        </div>
      );
    }

    const onClose = vi.fn();
    const view = render(<Example open={false} onClose={onClose} />);
    const external = screen.getByRole('textbox', { name: 'External filter' });
    external.focus();

    view.rerender(<Example open onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Edit server' });
    const field = screen.getByRole('textbox', { name: 'Server name' });
    expect(field).toHaveFocus();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    view.rerender(<Example open={false} onClose={onClose} />);
    expect(external).toHaveFocus();
  });

  it('lets only the topmost modal close on Escape and restores focus within the parent dialog', () => {
    function Example() {
      const [outerOpen, setOuterOpen] = React.useState(true);
      const [innerOpen, setInnerOpen] = React.useState(false);
      return (
        <>
          {outerOpen ? (
            <Modal title="Outer modal" onClose={() => setOuterOpen(false)}>
              <button type="button" onClick={() => setInnerOpen(true)}>
                Open nested modal
              </button>
              {innerOpen ? (
                <Modal title="Inner modal" onClose={() => setInnerOpen(false)}>
                  <button type="button">Inner action</button>
                </Modal>
              ) : null}
            </Modal>
          ) : null}
        </>
      );
    }

    render(<Example />);
    const openNested = screen.getByRole('button', { name: 'Open nested modal' });
    openNested.focus();
    fireEvent.click(openNested);

    const inner = screen.getByRole('dialog', { name: 'Inner modal' });
    fireEvent.keyDown(inner, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Inner modal' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Outer modal' })).toBeInTheDocument();
    expect(openNested).toHaveFocus();
  });
});

describe('TransientErrorText', () => {
  it('hides itself after a while, holds while hovered and can be dismissed early', () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      const view = render(<TransientErrorText error="Cannot move a group into its own subtree" onDismiss={onDismiss} />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Cannot move a group into its own subtree');
      fireEvent.mouseEnter(alert);
      act(() => { vi.advanceTimersByTime(TRANSIENT_ERROR_MS * 2); });
      expect(screen.getByRole('alert')).toBeInTheDocument();
      fireEvent.mouseLeave(alert);
      act(() => { vi.advanceTimersByTime(TRANSIENT_ERROR_MS); });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(onDismiss).toHaveBeenCalledTimes(1);

      view.rerender(<TransientErrorText error={null} onDismiss={onDismiss} />);
      view.rerender(<TransientErrorText error="Failed to move item." onDismiss={onDismiss} />);
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(onDismiss).toHaveBeenCalledTimes(2);
      view.rerender(<TransientErrorText error={null} onDismiss={onDismiss} />);
      expect(view.container).toBeEmptyDOMElement();
    } finally {
      vi.useRealTimers();
    }
  });
});
describe('presentational primitives', () => {
  it('renders cards, badges, stats, drag handles, warning and paused statuses', () => {
    const { container } = render(<>
      <Card>Plain</Card><Card className="wide">Wide</Card>
      <IconBadge icon={<svg />} /><IconBadge icon={<svg />} tone="ai" size="hero" glow className="x" />
      <Stat label="Sessions" value={3} />
      <DragHandle label="Drag to reorder" />
      <StatusBadge status="warning" /><StatusBadge status="paused" />
      <ErrorText error={null} /><ErrorText error="Broken" />
    </>);
    expect(container.querySelector('.card.wide')).toHaveTextContent('Wide');
    expect(container.querySelector('.icon-badge-ai.icon-badge-hero.is-glow.x')).toBeInTheDocument();
    expect(container.querySelector('.icon-badge-accent.icon-badge-md')).toBeInTheDocument();
    expect(screen.getByText('Sessions').nextSibling).toHaveTextContent('3');
    expect(screen.getByRole('img', { name: 'Drag to reorder' })).toBeInTheDocument();
    expect(container.querySelectorAll('.status-badge svg')).toHaveLength(2);
    expect(screen.getByRole('alert')).toHaveTextContent('Broken');
  });

  it('renders rich empty states with optional icon, title, description and action', () => {
    const act1 = vi.fn();
    const { rerender, container } = render(<EmptyState message="Nothing here" />);
    expect(container.querySelector('p.muted')).toHaveTextContent('Nothing here');
    rerender(<EmptyState title="No sessions" description="Start one" icon={<svg />} action={{ label: 'New session', onClick: act1 }} />);
    expect(screen.getByRole('note')).toHaveTextContent('No sessionsStart one');
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    expect(act1).toHaveBeenCalled();
    rerender(<EmptyState title="Iconless" />);
    expect(screen.getByRole('note').querySelector('.empty-state-icon')).toBeNull();
    rerender(<EmptyState icon={<svg />} />);
    expect(screen.getByRole('note').querySelector('.empty-state-title, .empty-state-desc, button')).toBeNull();
  });

  it('confirms destructive actions, blocks dismissal while busy and shows failures', () => {
    const confirm = vi.fn();
    const cancel = vi.fn();
    const { rerender } = render(<ConfirmDialog title="Delete feature?" message="This cannot be undone." icon={<svg />}
      onConfirm={confirm} onCancel={cancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(confirm).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalled();
    rerender(<ConfirmDialog title="Archive?" message="Later" danger={false} busy error="Archive failed" confirmLabel="Archive"
      cancelLabel="Keep" icon={<svg />} onConfirm={confirm} onCancel={cancel} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Archive failed');
    expect(screen.getByRole('button', { name: 'Keep' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    rerender(<ConfirmDialog title="Plain" message="No icon" onConfirm={confirm} onCancel={cancel} />);
    expect(document.querySelector('.confirm-dialog-icon')).toBeNull();
  });

  it('ignores keys while a dialog is animating out and holds transient errors while focused', () => {
    vi.useFakeTimers();
    document.documentElement.style.setProperty('--motion-modal-exit', '200ms');
    try {
      const onKey = vi.fn();
      render(<div onKeyDown={onKey}><Modal title="Closing" onClose={() => {}}><button>Inside</button></Modal></div>);
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onKey).not.toHaveBeenCalled();
      cleanup();
      const dismissed = vi.fn();
      render(<TransientErrorText error="Hold me" onDismiss={dismissed} />);
      fireEvent.focus(screen.getByRole('alert'));
      act(() => { vi.advanceTimersByTime(TRANSIENT_ERROR_MS * 2); });
      expect(screen.getByRole('alert')).toBeInTheDocument();
      fireEvent.blur(screen.getByRole('alert'));
      act(() => { vi.advanceTimersByTime(TRANSIENT_ERROR_MS + 1_000); });
      expect(dismissed).toHaveBeenCalled();
    } finally {
      cleanup();
      document.documentElement.style.removeProperty('--motion-modal-exit');
      vi.useRealTimers();
    }
  });
});
