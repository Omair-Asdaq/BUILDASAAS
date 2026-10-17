export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const DAY = 86_400_000;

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

/** `2026-03-14`: the UTC day of a time. */
export function dayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}
