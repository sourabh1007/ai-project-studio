import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDownIcon } from './icons.js';
import { useAnimatedPresence } from '../hooks/use-motion.js';

export interface RichSelectGroup<T extends string> {
  label?: string;
  options: readonly T[];
}

/**
 * A compact dropdown whose options can show a live sample (a font rendered in
 * itself, a colour scheme's swatches). Follows the ARIA listbox pattern: the
 * trigger owns the popup, arrows/Home/End move, Enter/Space select, Escape and
 * outside clicks close without changing the value.
 */
export function RichSelect<T extends string>({
  label,
  value,
  groups,
  onChange,
  optionLabel,
  renderOption,
}: {
  label: string;
  value: T;
  groups: ReadonlyArray<RichSelectGroup<T>>;
  onChange: (value: T) => void;
  optionLabel: (value: T) => string;
  renderOption: (value: T) => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const options = groups.flatMap((group) => group.options);
  const [active, setActive] = useState(() => Math.max(0, options.indexOf(value)));
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const presence = useAnimatedPresence(open, '--motion-popup-exit');

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    listRef.current?.focus();
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, id]);

  const show = () => {
    setActive(Math.max(0, options.indexOf(value)));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  const choose = (option: T) => {
    onChange(option);
    close();
  };
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = options.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: last,
    };
    if (event.key in moves) {
      event.preventDefault();
      setActive(moves[event.key]!);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(options[active]!);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  let index = -1;
  return (
    <div className="rich-select" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="rich-select-trigger"
        aria-label={`${label}: ${optionLabel(value)}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            show();
          }
        }}
      >
        <span className="rich-select-value">{renderOption(value)}</span>
        <ChevronDownIcon size={14} />
      </button>
      {presence.present && (
        <div
          ref={listRef}
          id={`${id}-list`}
          className={`rich-select-list${presence.exiting ? ' is-exiting' : ''}`}
          aria-hidden={presence.exiting || undefined}
          role="listbox"
          aria-label={label}
          tabIndex={-1}
          aria-activedescendant={`${id}-option-${active}`}
          onKeyDown={presence.exiting ? undefined : onListKey}
        >
          {groups.map((group, groupIndex) => (
            <div key={group.label ?? groupIndex} role="group" aria-label={group.label}>
              {group.label && <div className="rich-select-group" aria-hidden="true">{group.label}</div>}
              {group.options.map((option) => {
                index += 1;
                const optionIndex = index;
                return (
                  <div
                    key={option}
                    id={`${id}-option-${optionIndex}`}
                    role="option"
                    aria-selected={option === value}
                    aria-label={optionLabel(option)}
                    className={`rich-select-option${optionIndex === active ? ' is-active' : ''}${option === value ? ' is-selected' : ''}`}
                    onPointerEnter={() => setActive(optionIndex)}
                    onClick={() => choose(option)}
                  >
                    {renderOption(option)}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
