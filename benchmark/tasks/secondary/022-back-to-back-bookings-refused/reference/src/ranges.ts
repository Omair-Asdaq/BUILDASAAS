// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
/**
 * A half-open time range in minutes since midnight: it includes `start` and excludes `end`.
 */
export interface Range {
  start: number;
  end: number;
}

export function isValidRange(range: Range): boolean {
  return Number.isInteger(range.start) && Number.isInteger(range.end) && range.start < range.end;
}

/** Whether two ranges share at least one minute. */
export function overlaps(a: Range, b: Range): boolean {
  return a.start < b.end && b.start < a.end;
}

export function formatRange(range: Range): string {
  const clock = (minutes: number): string =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  return `${clock(range.start)}-${clock(range.end)}`;
}
