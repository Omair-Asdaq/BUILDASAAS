export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const MINUTE = 60_000;

export const systemClock: Clock = { now: () => Date.now() };

/** A clock that moves only when told to: every test drives time through one. */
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

  set(time: number): void {
    if (time < this.current) {
      throw new RangeError(`a clock only moves forward: ${String(time)} is before ${String(this.current)}`);
    }
    this.current = time;
  }
}

export function iso(time: number): string {
  return new Date(time).toISOString();
}
