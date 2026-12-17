import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginDragFx, endDragFx } from './drag-fx.js';

afterEach(() => vi.useRealTimers());

describe('drag fx', () => {
  it('ignores targets that are not elements', () => {
    expect(() => beginDragFx(null)).not.toThrow();
    expect(() => endDragFx(window)).not.toThrow();
  });

  it('picks a row up and settles it when dropped on a target', () => {
    vi.useFakeTimers();
    const row = document.createElement('div');
    row.classList.add('drag-cancel');
    beginDragFx(row);
    expect([...row.classList]).toEqual(['is-dragging']);
    endDragFx(row, { dataTransfer: { dropEffect: 'move' } as DataTransfer });
    expect([...row.classList]).toEqual(['drag-dropped']);
    row.dispatchEvent(new Event('animationend'));
    expect(row.classList).toHaveLength(0);
  });

  it('springs a row back when the drag is canceled, clearing it after a timeout', () => {
    vi.useFakeTimers();
    const row = document.createElement('div');
    beginDragFx(row);
    endDragFx(row, { dataTransfer: { dropEffect: 'none' } as DataTransfer });
    expect(row.classList.contains('drag-cancel')).toBe(true);
    vi.advanceTimersByTime(600);
    expect(row.classList).toHaveLength(0);
    endDragFx(row);
    expect(row.classList.contains('drag-cancel')).toBe(true);
  });
});