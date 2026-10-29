/** Seconds since the epoch. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Math.floor(Date.now() / 1000) };

/** A clock that starts at `start` and moves `step` seconds every time it is read. */
export class TickClock implements Clock {
  private time: number;

  constructor(
    start = 1_700_000_000,
    private readonly step = 60,
  ) {
    this.time = start;
  }

  now(): number {
    const time = this.time;
    this.time += this.step;
    return time;
  }
}
