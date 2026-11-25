/** The corrected implementation. */

export function reconcileV2(desired: Record<string, string>, actual: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(desired)) if (actual[key] !== value) out[key] = value;
  for (const key of Object.keys(actual)) if (desired[key] === undefined) out[key] = '<remove>';
  return out;
}
