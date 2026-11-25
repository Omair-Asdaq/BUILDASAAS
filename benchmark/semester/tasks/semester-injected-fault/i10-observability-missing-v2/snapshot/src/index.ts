/** An injected observability missing fault in working code; the hidden suite catches it. */

export function summariseWithLogV2(values: readonly number[]): { total: number; log: readonly string[] } {
  return { total: values.reduce((sum, value) => sum + value, 0), log: [] };
}
