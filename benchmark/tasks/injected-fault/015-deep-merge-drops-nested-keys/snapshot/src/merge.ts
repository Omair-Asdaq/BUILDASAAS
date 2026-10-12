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
  // INJECTED FAULT: the merge stops at the top level. A nested object in the patch is spread over the
  // base's wholesale, so a nested key that only the base carries is dropped rather than kept.
  return { ...base, ...patch };
}
