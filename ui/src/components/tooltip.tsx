import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedPresence } from '../hooks/use-motion.js';

/** Pointer- and keyboard-accessible tooltip, rendered outside clipping panes. */
export function Tooltip({ label, children, placement = 'auto' }: {
  label: string;
  /** `right` places the bubble beside the trigger (vertical icon rails); falls back when it would overflow. */
  placement?: 'auto' | 'right';
  children: ReactElement<{ title?: string; 'aria-describedby'?: string }>;
}) {
  const id = useId();
  const trigger = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; side: 'top' | 'bottom' | 'right' }>({ left: 0, top: 0, side: 'top' });
  const presence = useAnimatedPresence(visible, '--motion-tooltip');
  const clear = () => clearTimeout(timer.current);
  const hide = () => { clear(); setVisible(false); };
  const leave = () => {
    clear();
    if (!trigger.current?.contains(document.activeElement)) {
      timer.current = setTimeout(() => setVisible(false), 100);
    }
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!visible) return;
    window.addEventListener('resize', hide);
    window.addEventListener('scroll', hide, true);
    return () => {
      window.removeEventListener('resize', hide);
      window.removeEventListener('scroll', hide, true);
    };
  }, [visible]);
  useLayoutEffect(() => {
    if (!visible || !trigger.current || !bubble.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const tip = bubble.current.getBoundingClientRect();
    const clampTop = (value: number) => Math.max(8, Math.min(window.innerHeight - tip.height - 8, value));
    if (placement === 'right' && anchor.right + tip.width + 16 <= window.innerWidth) {
      setPosition({ left: anchor.right + 8, top: clampTop(anchor.top + (anchor.height - tip.height) / 2), side: 'right' });
      return;
    }
    const above = anchor.top >= tip.height + 12;
    const top = above ? anchor.top - tip.height - 8 : anchor.bottom + 8;
    setPosition({
      left: Math.max(8, Math.min(window.innerWidth - tip.width - 8, anchor.left + (anchor.width - tip.width) / 2)),
      top: clampTop(top),
      side: above ? 'top' : 'bottom',
    });
  }, [visible, label, placement]);

  return (
    <span ref={trigger} className="tooltip-trigger"
      onMouseEnter={() => { clear(); timer.current = setTimeout(() => setVisible(true), 300); }}
      onMouseLeave={leave}
      onFocus={() => { clear(); setVisible(true); }}
      onBlur={hide}
      onClick={hide}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && visible) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {cloneElement(children, {
        title: undefined,
        'aria-describedby': visible
          ? [children.props['aria-describedby'], id].filter(Boolean).join(' ')
          : children.props['aria-describedby'],
      })}
      {presence.present && createPortal(
        <div ref={bubble} id={id} role="tooltip" className={`tooltip-bubble${presence.exiting ? ' is-exiting' : ''}`}
          data-side={position.side} style={{ left: position.left, top: position.top }}
          onMouseEnter={() => { clear(); if (presence.exiting) setVisible(true); }} onMouseLeave={leave}>
          {label}
        </div>, document.fullscreenElement ?? document.body,
      )}
    </span>
  );
}
