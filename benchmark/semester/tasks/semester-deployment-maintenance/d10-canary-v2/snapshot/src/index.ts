/** A deployment/maintenance task: canary (canaryPercent). */

export function canaryPercentV2(step: number, steps: readonly number[]): number {
  return steps[step] ?? 100;
}
