/** The corrected implementation. */

export function backoffSteps(maxRetries: number): readonly number[] {
  return Array.from({ length: maxRetries + 1 }, (_, i) => 100 * 2 ** i);
}
