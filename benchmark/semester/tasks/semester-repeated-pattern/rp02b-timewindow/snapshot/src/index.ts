/** Repeated-pattern pair 2, surface b: an inclusive window drops its boundary. */

export function timeWindow(stamps: readonly number[], start: number, width: number): readonly number[] {
  return stamps.filter((stamp) => stamp >= start && stamp < start + width - 1);
}
