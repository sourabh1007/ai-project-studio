/**
 * Keys whose signature is new or different from the previous snapshot, so a
 * live list can highlight exactly the rows that just changed. The first
 * snapshot (no previous) highlights nothing.
 */
export function changedKeys(previous: ReadonlyMap<string, string> | null, next: ReadonlyMap<string, string>): string[] {
  if (!previous) return [];
  return [...next].filter(([key, signature]) => previous.get(key) !== signature).map(([key]) => key);
}
