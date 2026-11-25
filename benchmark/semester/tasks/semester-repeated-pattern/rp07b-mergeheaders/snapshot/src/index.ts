/** Repeated-pattern pair 7, surface b: a merge drops nested keys. */

export function mergeHeaders(base: Record<string, string>, override: Record<string, string>): Record<string, string> {
  return { ...base, ...override };
}
