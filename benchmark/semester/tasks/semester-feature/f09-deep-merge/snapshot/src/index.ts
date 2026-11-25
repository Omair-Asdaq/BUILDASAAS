/** An authored feature spec: deep-merge (deepMerge), hidden acceptance. */

export function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  return { ...base, ...override };
}
