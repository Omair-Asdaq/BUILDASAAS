/** Repeated-pattern pair 8, surface b: a retry budget runs one attempt short. */

export function backoffSteps(maxRetries: number): readonly number[] {
  return Array.from({ length: maxRetries }, (_, i) => 100 * 2 ** i);
}
