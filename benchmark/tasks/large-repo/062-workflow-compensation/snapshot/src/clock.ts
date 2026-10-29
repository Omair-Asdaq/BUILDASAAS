/** Where the engine reads the time. Every delay is measured on it; nothing sleeps. */
export interface Clock {
  now(): number;
}

export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }
}

/** A clock that moves only when told to: tests and replays use it. */
export class ManualClock implements Clock {
  constructor(private time = 0) {}

  now(): number {
    return this.time;
  }

  advance(ms: number): number {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new Error(`cannot move a clock by ${ms} ms`);
    }
    this.time += ms;
    return this.time;
  }

  set(time: number): void {
    if (time < this.time) {
      throw new Error('a clock never goes back');
    }
    this.time = time;
  }
}

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
