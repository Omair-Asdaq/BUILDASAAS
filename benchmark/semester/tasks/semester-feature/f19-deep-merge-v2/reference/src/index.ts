/** The corrected implementation. */

export function deepMergeV2(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = out[key];
    out[key] = value !== null && typeof value === 'object' && !Array.isArray(value) && current !== null && typeof current === 'object' && !Array.isArray(current) ? deepMergeV2(current as Record<string, unknown>, value as Record<string, unknown>) : value;
  }
  return out;
}
