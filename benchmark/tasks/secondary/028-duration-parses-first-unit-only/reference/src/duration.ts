// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 } as const;
export type Unit = keyof typeof UNIT_MS;

const ORDER: readonly Unit[] = ['d', 'h', 'm', 's', 'ms'];

/** Milliseconds from text such as `1h30m`, `250ms` or `1d 2h`: groups from the largest unit down. */
export function parseDuration(text: string): number {
  const trimmed = text.trim();
  const group = /(\d+)(ms|d|h|m|s)\s*/y;
  let index = 0;
  let total = 0;
  let previous = -1;
  while (index < trimmed.length) {
    group.lastIndex = index;
    const match = group.exec(trimmed);
    if (match === null) {
      throw new RangeError(`not a duration: ${text}`);
    }
    const unit = match[2] as Unit;
    const rank = ORDER.indexOf(unit);
    if (rank <= previous) {
      throw new RangeError(`not a duration: ${text}`);
    }
    previous = rank;
    total += Number(match[1]) * UNIT_MS[unit];
    index = group.lastIndex;
  }
  if (previous === -1) {
    throw new RangeError(`not a duration: ${text}`);
  }
  return total;
}

/** The inverse of `parseDuration`: largest units first, zero parts left out, `0ms` for zero. */
export function formatDuration(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0) {
    throw new RangeError(`not a duration: ${String(ms)}`);
  }
  if (ms === 0) {
    return '0ms';
  }
  let rest = ms;
  const parts: string[] = [];
  for (const unit of ['d', 'h', 'm', 's', 'ms'] as const) {
    const count = Math.floor(rest / UNIT_MS[unit]);
    if (count > 0) {
      parts.push(`${String(count)}${unit}`);
      rest -= count * UNIT_MS[unit];
    }
  }
  return parts.join('');
}
