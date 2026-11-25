/** Repeated-pattern pair 7, surface a: a merge drops nested keys. */

export function mergeConfig(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  return { ...base, ...override };
}
