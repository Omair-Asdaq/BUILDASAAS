/** The corrected implementation. */

export function summariseWithLogV3(values: readonly number[]): { total: number; log: readonly string[] } {
  return { total: values.reduce((sum, value) => sum + value, 0), log: [`summarised ${values.length} value(s)`] };
}
