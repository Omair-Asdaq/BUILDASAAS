// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Bracket {
  upToCents: number | null;
  ratePercent: number;
}

export function incomeTax(incomeCents: number, brackets: readonly Bracket[]): number {
  if (!Number.isInteger(incomeCents) || incomeCents < 0) {
    throw new RangeError(`income must be an integer of at least 0 (got ${String(incomeCents)})`);
  }
  if (brackets.length === 0) {
    throw new RangeError('at least one bracket is needed');
  }
  let previous = 0;
  brackets.forEach((bracket, index) => {
    const last = index === brackets.length - 1;
    if (!(bracket.ratePercent >= 0 && bracket.ratePercent <= 100)) {
      throw new RangeError(`bracket ${String(index + 1)}: the rate must be from 0 to 100`);
    }
    if (last !== (bracket.upToCents === null)) {
      throw new RangeError('only the last bracket, and always the last, has no upper limit');
    }
    if (bracket.upToCents !== null) {
      if (!Number.isInteger(bracket.upToCents) || bracket.upToCents <= previous) {
        throw new RangeError(`bracket ${String(index + 1)}: limits must be integers that strictly increase`);
      }
      previous = bracket.upToCents;
    }
  });
  let tax = 0;
  let lower = 0;
  for (const bracket of brackets) {
    const upper = bracket.upToCents ?? Number.POSITIVE_INFINITY;
    const part = Math.max(0, Math.min(incomeCents, upper) - lower);
    tax += Math.round((part * bracket.ratePercent) / 100);
    if (bracket.upToCents === null) {
      break;
    }
    lower = bracket.upToCents;
  }
  return tax;
}
