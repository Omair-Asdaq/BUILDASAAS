/** The corrected implementation. */

export function buildQuery(entries: readonly [string, unknown][]): string {
  return entries.map(([k, v]) => `${k}=${String(v)}`).join('&');
}
