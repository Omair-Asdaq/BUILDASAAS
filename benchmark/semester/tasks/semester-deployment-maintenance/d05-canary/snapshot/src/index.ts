/** A deployment/maintenance task: canary (canaryPercent). */

export function canaryPercent(step: number, steps: readonly number[]): number {
  return steps[step] ?? 100;
}
