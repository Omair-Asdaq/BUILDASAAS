/** An injected logic off by one fault in working code; the hidden suite catches it. */

export function summariseV4(values: readonly number[], limit: number): { count: number; total: number } {
  const window = values.slice(0, Math.max(0, limit - 1));
  return { count: window.length, total: window.reduce((sum, value) => sum + value, 0) };
}
