/** The corrected implementation. */

export function summariseV3(values: readonly number[], limit: number): { count: number; total: number } {
  const window = values.slice(0, Math.max(0, limit));
  return { count: window.length, total: window.reduce((sum, value) => sum + value, 0) };
}
