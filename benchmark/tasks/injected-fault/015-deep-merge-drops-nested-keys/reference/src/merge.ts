// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isRecord(value: Json): value is { [key: string]: Json } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merge `patch` over `base`: an object merges with an object, anything else replaces.
 */
export function deepMerge(base: Json, patch: Json): Json {
  if (!isRecord(base) || !isRecord(patch)) {
    return patch;
  }
  const merged: { [key: string]: Json } = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = merged[key];
    merged[key] = current !== undefined && isRecord(current) && isRecord(value) ? deepMerge(current, value) : value;
  }
  return merged;
}
