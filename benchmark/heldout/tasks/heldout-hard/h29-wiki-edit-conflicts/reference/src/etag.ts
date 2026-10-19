/** A version's ETag: its number in double quotes, a strong validator. */
export function etagOf(version: number): string {
  return `"${String(version)}"`;
}

/**
 * The version an `if-match` header names: `undefined` when there is none, so the write is unconditional as it was
 * before versions; `null` for a header that names no version, which no page matches.
 */
export function versionFrom(ifMatch: string | undefined): number | null | undefined {
  if (ifMatch === undefined) {
    return undefined;
  }
  const match = /^"([1-9][0-9]*)"$/.exec(ifMatch.trim());
  return match === null ? null : Number(match[1]);
}
