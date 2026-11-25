/** Repeated-pattern pair 1, surface b: a falsy value is dropped while building a payload. */

export function buildForm(entries: readonly [string, unknown][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of entries) if (v) out[k] = String(v);
  return out;
}
