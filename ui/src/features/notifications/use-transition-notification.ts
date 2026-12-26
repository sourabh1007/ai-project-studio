import { useEffect, useRef } from 'react';
import { notify, type ToastInput } from '../../lib/toasts.js';

/**
 * Notifies once per real transition of `value`: `describe` sees the previous
 * value (null on the first reading) and the new one and returns the
 * notification to publish, or null. Re-renders with an unchanged value do nothing.
 */
export function useTransitionNotification<T>(value: T, describe: (previous: T | null, next: T) => ToastInput | null): void {
  const previous = useRef<T | null>(null);
  const describeRef = useRef(describe);
  describeRef.current = describe;
  useEffect(() => {
    const input = describeRef.current(previous.current, value);
    previous.current = value;
    if (input) notify(input);
  }, [value]);
}
