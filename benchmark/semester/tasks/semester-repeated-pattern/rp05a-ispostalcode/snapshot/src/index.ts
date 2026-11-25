/** Repeated-pattern pair 5, surface a: a validator accepts a prefix. */

export function isPostalCode(value: string): boolean {
  return /^[0-9]{5}/.test(value);
}
