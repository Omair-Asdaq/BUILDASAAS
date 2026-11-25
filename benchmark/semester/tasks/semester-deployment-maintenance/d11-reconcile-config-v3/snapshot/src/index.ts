/** A deployment/maintenance task: reconcile config (reconcile). */

export function reconcileV3(desired: Record<string, string>, actual: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(desired)) if (actual[key] === undefined) out[key] = value;
  return out;
}
