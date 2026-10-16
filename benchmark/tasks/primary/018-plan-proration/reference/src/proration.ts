// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface PlanChange {
  oldPriceMinor: number;
  newPriceMinor: number;
  periodDays: number;
  daysUsed: number;
}

const halfUp = (value: number): number => Math.floor(value + 0.5 + 1e-9);

export function prorationCharge(change: PlanChange): number {
  for (const field of ['oldPriceMinor', 'newPriceMinor', 'periodDays', 'daysUsed'] as const) {
    if (!Number.isInteger(change[field])) {
      throw new RangeError(`${field} must be an integer`);
    }
  }
  if (change.oldPriceMinor < 0) {
    throw new RangeError('oldPriceMinor must be at least 0');
  }
  if (change.newPriceMinor < 0) {
    throw new RangeError('newPriceMinor must be at least 0');
  }
  if (change.periodDays < 1) {
    throw new RangeError('periodDays must be at least 1');
  }
  if (change.daysUsed < 0 || change.daysUsed > change.periodDays) {
    throw new RangeError('daysUsed must be within the period');
  }
  const remaining = change.periodDays - change.daysUsed;
  const credit = halfUp((change.oldPriceMinor * remaining) / change.periodDays);
  const charge = halfUp((change.newPriceMinor * remaining) / change.periodDays);
  return charge - credit;
}
