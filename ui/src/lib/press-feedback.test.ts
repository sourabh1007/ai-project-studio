import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPressFeedback, pressScale, pressTarget, startRipple } from './press-feedback.js';

function button(rect = { left: 10, top: 20, width: 100, height: 40 }): HTMLButtonElement {
  const el = document.createElement('button');
  el.getBoundingClientRect = () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) });
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
  delete document.documentElement.dataset.motion;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pressTarget', () => {
  it('finds the enclosing enabled control and skips disabled or non-elements', () => {
    const el = button();
    const icon = document.createElement('span');
    el.appendChild(icon);
    expect(pressTarget(icon)).toBe(el);
    expect(pressTarget(null)).toBeNull();
    expect(pressTarget(document.body)).toBeNull();
    el.disabled = true;
    expect(pressTarget(icon)).toBeNull();
    const fake = document.createElement('div');
    fake.setAttribute('role', 'button');
    fake.setAttribute('aria-disabled', 'true');
    document.body.appendChild(fake);
    expect(pressTarget(fake)).toBeNull();
  });
});

describe('pressScale', () => {
  it('shrinks by a constant amount and leaves tiny boxes alone', () => {
    expect(pressScale(100, 40)).toBe(0.96);
    expect(pressScale(400, 30)).toBe(0.99);
    expect(pressScale(6, 6)).toBe(1);
  });
});

describe('startRipple', () => {
  it('plays a ripple from the press point and cleans up on animation end', () => {
    const el = button();
    const ripple = startRipple(el, 30, 30)!;
    expect(ripple.className).toBe('press-ripple');
    expect(ripple.style.getPropertyValue('--press-x')).toBe('20px');
    expect(ripple.style.getPropertyValue('--press-y')).toBe('10px');
    expect(el.style.getPropertyValue('--press-scale')).toBe('0.96');
    expect(el.style.position).toBe('relative');
    ripple.dispatchEvent(new Event('animationend'));
    ripple.dispatchEvent(new Event('animationend'));
    expect(el.querySelector('.press-ripple')).toBeNull();
    expect(el.style.position).toBe('');
  });

  it('keeps a positioned control as is and keeps relative while another ripple plays', () => {
    vi.useFakeTimers();
    const el = button();
    const first = startRipple(el, 30, 30)!;
    const second = startRipple(el, 40, 30)!;
    first.dispatchEvent(new Event('animationend'));
    expect(el.style.position).toBe('relative');
    vi.advanceTimersByTime(700);
    expect(second.isConnected).toBe(false);
    expect(el.style.position).toBe('');
    const positioned = button();
    positioned.style.position = 'absolute';
    startRipple(positioned, 15, 25)!.dispatchEvent(new Event('animationend'));
    expect(positioned.style.position).toBe('absolute');
  });

  it('skips the ripple for reduced motion and zero-size controls', () => {
    const el = button();
    document.documentElement.dataset.motion = 'reduced';
    expect(startRipple(el, 1, 1)).toBeNull();
    document.documentElement.dataset.motion = 'off';
    expect(startRipple(el, 1, 1)).toBeNull();
    delete document.documentElement.dataset.motion;
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(startRipple(el, 1, 1)).toBeNull();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(startRipple(button({ left: 0, top: 0, width: 0, height: 0 }), 0, 0)).toBeNull();
    expect(startRipple(button({ left: 0, top: 0, width: 10, height: 0 }), 0, 0)).toBeNull();
    vi.stubGlobal('matchMedia', undefined);
    expect(startRipple(el, 12, 22)).not.toBeNull();
  });
});

describe('installPressFeedback', () => {
  it('ripples on primary pointer presses and Enter/Space on the control itself', () => {
    const uninstall = installPressFeedback();
    const el = button();
    const inner = document.createElement('span');
    el.appendChild(inner);
    const count = () => el.querySelectorAll('.press-ripple').length;
    inner.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 20, clientY: 30 }));
    expect(count()).toBe(1);
    inner.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }));
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    expect(count()).toBe(1);
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
    expect(count()).toBe(3);
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', repeat: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    inner.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    expect(count()).toBe(3);
    uninstall();
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    expect(count()).toBe(3);
  });
});
