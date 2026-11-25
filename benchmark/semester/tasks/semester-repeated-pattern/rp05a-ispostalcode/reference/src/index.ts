/** The corrected implementation. */

export function isPostalCode(value: string): boolean {
  return /^[0-9]{5}$/.test(value);
}
