import { formatAic } from '../../lib/format.js';
import type { UsageTotals } from '../../lib/types.js';

type AicTotals = Pick<UsageTotals, 'nanoAiu' | 'knownNanoAiu' | 'unavailableCharges'>;

/** Charges whose AIC the provider did not report (never counted as zero). */
export const unavailableCharges = (totals: AicTotals): number => totals.unavailableCharges ?? 0;

/** The AIC that is known: the full total, or the known part of a partial total. */
export function knownNanoAiu(totals: AicTotals): number | null {
  return totals.nanoAiu ?? totals.knownNanoAiu ?? null;
}

/** "1.20", "1.20+" when some charges are unavailable, or "Unavailable". */
export function formatKnownAic(totals: AicTotals): string {
  const known = knownNanoAiu(totals);
  return totals.nanoAiu === null && known !== null && unavailableCharges(totals) > 0
    ? `${formatAic(known)}+`
    : formatAic(known);
}
