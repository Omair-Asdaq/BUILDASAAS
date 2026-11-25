/** The corrected implementation. */

export function mergeConfig(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  return deepMerge(base, override);
  
  function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...a };
    for (const [k, v] of Object.entries(b)) {
      const current = out[k];
      out[k] = v !== null && typeof v === 'object' && current !== null && typeof current === 'object' ? deepMerge(current as Record<string, unknown>, v as Record<string, unknown>) : v;
    }
    return out;
  }
}
