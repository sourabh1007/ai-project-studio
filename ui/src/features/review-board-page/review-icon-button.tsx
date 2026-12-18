import type { ButtonHTMLAttributes, ReactNode } from 'react';

/**
 * Compact Review Board action: an icon with a tooltip whose accessible name is
 * the action's text label, so the toolbar stays tidy without losing meaning.
 */
export function ReviewIconButton({ label, children, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title' | 'type'> & {
  label: string;
  children: ReactNode;
}) {
  return (
    <button type="button" {...rest} className={['rb-icon-btn', className].filter(Boolean).join(' ')}
      aria-label={label} title={label}>
      {children}
    </button>
  );
}
