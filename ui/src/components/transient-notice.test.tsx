import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_VISIBLE_MS, TransientNotice } from './transient-notice.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('TransientNotice', () => {
  it('leaves on its own after 10 seconds with an exit animation and reports expiry once', () => {
    const onExpire = vi.fn();
    const view = render(<TransientNotice signature="a" onExpire={onExpire}><p>Update ready</p></TransientNotice>);
    advance(NOTICE_VISIBLE_MS - 1);
    expect(view.container.querySelector('.transient-notice')).not.toHaveClass('is-leaving');
    advance(1);
    const notice = view.container.querySelector('.transient-notice')!;
    expect(notice).toHaveClass('is-leaving');
    fireEvent.animationEnd(notice);
    expect(screen.queryByText('Update ready')).not.toBeInTheDocument();
    view.rerender(<TransientNotice signature="a" onExpire={onExpire}><p>Update ready</p></TransientNotice>);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it('finishes the exit without animations and returns when the state changes', () => {
    const view = render(<TransientNotice signature="downloading"><p>Downloading</p></TransientNotice>);
    advance(NOTICE_VISIBLE_MS);
    advance(400);
    expect(screen.queryByText('Downloading')).not.toBeInTheDocument();
    view.rerender(<TransientNotice signature="ready"><p>Ready to install</p></TransientNotice>);
    expect(screen.getByText('Ready to install')).toBeInTheDocument();
  });

  it('pauses while hovered or focused and ignores child animations', () => {
    const view = render(<TransientNotice signature="a"><button>Retry</button></TransientNotice>);
    const notice = view.container.querySelector('.transient-notice')!;
    fireEvent.mouseEnter(notice);
    advance(NOTICE_VISIBLE_MS * 2);
    expect(notice).not.toHaveClass('is-leaving');
    fireEvent.mouseLeave(notice);
    fireEvent.focus(screen.getByRole('button', { name: 'Retry' }));
    advance(NOTICE_VISIBLE_MS * 2);
    expect(notice).not.toHaveClass('is-leaving');
    fireEvent.blur(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.animationEnd(screen.getByRole('button', { name: 'Retry' }));
    advance(NOTICE_VISIBLE_MS);
    expect(notice).toHaveClass('is-leaving');
  });

  it('keeps a blocking state visible when the duration is null', () => {
    render(<TransientNotice signature="stopped" durationMs={null}><p>Service stopped</p></TransientNotice>);
    advance(NOTICE_VISIBLE_MS * 6);
    expect(screen.getByText('Service stopped')).toBeInTheDocument();
  });
});
