/** The corrected implementation. */

export function retryDelayV2(attempt: number): number {
  return Math.min(100 * 2 ** Math.max(0, attempt - 1), 5000);
}
