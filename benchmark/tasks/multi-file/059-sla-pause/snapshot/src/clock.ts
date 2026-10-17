export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export interface Clock {
  now(): number;
}

export class ManualClock implements Clock {
  private time: number;

  constructor(start: number) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  set(time: number): void {
    this.time = time;
  }

  advance(ms: number): void {
    this.time += ms;
  }
}

/** A UTC time from `2026-03-16T09:00`. */
export function at(text: string): number {
  return Date.parse(`${text}:00.000Z`);
}

/** Midnight UTC of a time's day. */
export function startOfUtcDay(time: number): number {
  return Math.floor(time / DAY) * DAY;
}

/** `2026-03-16` for a time on that UTC day. */
export function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
