/** The corrected implementation. */

export function timeWindow(stamps: readonly number[], start: number, width: number): readonly number[] {
  return stamps.filter((stamp) => stamp >= start && stamp < start + width);
}
