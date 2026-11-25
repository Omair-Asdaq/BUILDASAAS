/** The corrected implementation. */

export function sumInclusive(start: number, end: number): number {
  let total = 0;
  for (let n = start; n <= end; n += 1) total += n;
  return total;
}
