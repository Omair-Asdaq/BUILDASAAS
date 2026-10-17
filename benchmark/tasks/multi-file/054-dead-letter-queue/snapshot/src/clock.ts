export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

export const systemClock: Clock = { now: () => Date.now() };

export class ManualClock implements Clock {
  private current: number;

  constructor(start = 0) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`a clock only moves forward, not by ${String(ms)}`);
    }
    this.current += ms;
  }
}

const UNITS: readonly (readonly [string, number])[] = [
  ['h', HOUR],
  ['m', MINUTE],
  ['s', SECOND],
];

/** `1m30s`, `1h`, `0s`; `250ms` for anything not in whole seconds. */
export function formatDuration(ms: number): string {
  if (ms % SECOND !== 0) {
    return `${String(ms)}ms`;
  }
  const parts: string[] = [];
  let rest = ms;
  for (const [unit, size] of UNITS) {
    const count = Math.floor(rest / size);
    if (count > 0) {
      parts.push(`${String(count)}${unit}`);
    }
    rest -= count * size;
  }
  return parts.length === 0 ? '0s' : parts.join('');
}
