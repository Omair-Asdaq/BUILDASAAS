/** Repeated-pattern pair 1, surface a: a falsy value is dropped while building a payload. */

export function buildQuery(entries: readonly [string, unknown][]): string {
  return entries.filter(([, value]) => Boolean(value)).map(([k, v]) => `${k}=${String(v)}`).join('&');
}
