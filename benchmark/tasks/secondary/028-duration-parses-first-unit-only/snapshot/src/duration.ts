const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 } as const;
export type Unit = keyof typeof UNIT_MS;

/** Milliseconds from text such as `1h30m`, `250ms` or `2d`. */
export function parseDuration(text: string): number {
  const match = /^(\d+)(ms|s|m|h|d)/.exec(text.trim());
  if (match === null) {
    throw new RangeError(`not a duration: ${text}`);
  }
  return Number(match[1]) * UNIT_MS[match[2] as Unit];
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
