export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;

export const systemClock: Clock = { now: () => Date.now() };

/** A clock that moves only when told to. */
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
