import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAnimatedPresence } from '../hooks/use-motion.js';
import { createPortal } from 'react-dom';
import { type Command, filterCommands, groupCommands } from '../lib/command-palette.js';
import { attachDialogFocusOwnership } from '../lib/focus-ownership.js';
import { ChevronRightIcon, InfoIcon, PaletteIcon, SearchIcon, SplitViewIcon } from './icons.js';

/** A palette command paired with the action to run when it is chosen. */
export interface PaletteCommand extends Command {
  run: () => void;
  /** Leading icon; falls back to the section's icon. */
  icon?: ReactNode;
}

const SECTION_ICONS: Record<string, ReactNode> = {
  Navigation: <ChevronRightIcon size={14} />,
  Appearance: <PaletteIcon size={14} />,
  View: <SplitViewIcon size={14} />,
  Help: <InfoIcon size={14} />,
};

interface CommandPaletteProps {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}

/**
 * The Ctrl+K command palette overlay. Fuzzy-filters the registry via the pure
 * `filterCommands` helper and is fully keyboard-driven: type to filter,
 * Up/Down to move, Enter to run, Esc to dismiss. Rendered in a portal so it
 * floats above the whole app shell.
 */
export function CommandPalette({ open, commands, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { present, exiting } = useAnimatedPresence(open, '--motion-overlay-duration');

  // Grouped by section for display; `results` is the flattened display order
  // that Up/Down and Enter walk.
  const groups = useMemo(
    () => groupCommands(filterCommands(commands, query)),
    [commands, query],
  );
  const results = useMemo(() => groups.flatMap((group) => group.commands), [groups]);

  // Reset the query and selection each time the palette opens, and focus input.
  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!present) {
      return undefined;
    }
    return attachDialogFocusOwnership(panelRef.current!, {
      initialFocus: inputRef.current,
    });
  }, [present]);

  // Keep the active index within the current result bounds as filtering changes.
  useEffect(() => {
    setActive((prev) => {
      if (results.length === 0) return 0;
      return Math.min(prev, results.length - 1);
    });
  }, [results]);

  // Scroll the active row into view when it changes.
  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [active, results]);

  if (!present) {
    return null;
  }

  const run = (command: PaletteCommand | undefined) => {
    if (!open || !command) return;
    onClose();
    command.run();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((prev) =>
        results.length === 0 ? 0 : (prev + 1) % results.length,
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((prev) =>
        results.length === 0 ? 0 : (prev - 1 + results.length) % results.length,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(results[active]);
    }
  };

  return createPortal(
    <div
      className={`cmdk-overlay${exiting ? ' is-exiting' : ''}`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        className="cmdk-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onKeyDown}
      >
        <div className="cmdk-search">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            className="cmdk-input"
            type="text"
            placeholder="Type a command…"
            value={query}
            aria-label="Command palette search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open && results.length > 0}
            aria-controls={results.length > 0 ? listId : undefined}
            aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
            readOnly={exiting}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
          />
        </div>
        {results.length === 0 ? (
          <div className="cmdk-empty" role="status">No matching commands</div>
        ) : (
          <ul className="cmdk-list" ref={listRef} role="listbox" id={listId} aria-label="Commands">
            {groups.map((group, groupIndex) => {
              const offset = groups.slice(0, groupIndex).reduce((sum, previous) => sum + previous.commands.length, 0);
              const labelId = `${listId}-group-${groupIndex}`;
              return (
                <li key={group.section} role="presentation" className="cmdk-group">
                  <div id={labelId} className="cmdk-group-label" aria-hidden="true">{group.section}</div>
                  <ul role="group" aria-labelledby={labelId} className="cmdk-group-list">
                    {group.commands.map((command, position) => {
                      const index = offset + position;
                      return (
                        <li
                          key={command.id}
                          id={`${listId}-${index}`}
                          data-index={index}
                          role="option"
                          aria-selected={index === active}
                          className={`cmdk-item ${index === active ? 'is-active' : ''}`.trim()}
                          onMouseEnter={() => setActive(index)}
                          onMouseDown={(event) => {
                            event.preventDefault();
                          }}
                          onClick={() => run(command)}
                        >
                          <span className="cmdk-item-icon" aria-hidden="true">
                            {command.icon ?? SECTION_ICONS[group.section] ?? <ChevronRightIcon size={14} />}
                          </span>
                          <span className="cmdk-item-title">{command.title}</span>
                          {command.shortcut ? (
                            <kbd className="cmdk-item-shortcut">{command.shortcut}</kbd>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>,
    document.body,
  );
}
