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

  advance(ms: number): void {
    this.time += ms;
  }
}

/** `2026-03-14` for a time on that UTC day. */
export function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight UTC of a day like `2026-03-14`; NaN for anything else. */
export function startOfDay(day: string): number {
  return DAY_TEXT.test(day) ? Date.parse(`${day}T00:00:00.000Z`) : Number.NaN;
}
