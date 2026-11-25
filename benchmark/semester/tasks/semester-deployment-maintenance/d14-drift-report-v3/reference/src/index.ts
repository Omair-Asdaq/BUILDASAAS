/** The corrected implementation. */

export function driftReportV3(desired: Record<string, unknown>, actual: Record<string, unknown>): readonly string[] {
  return [...new Set([...Object.keys(desired), ...Object.keys(actual)])].filter((key) => JSON.stringify(desired[key]) !== JSON.stringify(actual[key])).sort();
}
