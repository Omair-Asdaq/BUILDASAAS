/** A deployment/maintenance task: drift report (driftReport). */

export function driftReportV2(desired: Record<string, unknown>, actual: Record<string, unknown>): readonly string[] {
  return Object.keys(desired).filter((key) => actual[key] === undefined);
}
