/** The corrected implementation. */

export function canaryPercentV2(step: number, steps: readonly number[]): number {
  return step < 0 ? 0 : steps[Math.min(step, steps.length)] ?? 100;
}
