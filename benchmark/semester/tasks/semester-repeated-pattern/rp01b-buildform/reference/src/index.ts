/** The corrected implementation. */

export function buildForm(entries: readonly [string, unknown][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of entries) out[k] = String(v);
  return out;
}
