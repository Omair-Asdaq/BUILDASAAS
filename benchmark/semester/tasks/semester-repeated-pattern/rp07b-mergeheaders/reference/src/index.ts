/** The corrected implementation. */

export function mergeHeaders(base: Record<string, string>, override: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) out[k.toLowerCase()] = v;
  for (const [k, v] of Object.entries(override)) out[k.toLowerCase()] = v;
  return out;
}
