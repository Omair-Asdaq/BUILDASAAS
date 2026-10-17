export const MASK = '******';

/** A secret as `******`; for a value of 16 characters or more, followed by its last four. */
export function mask(text: string): string {
  return text.length >= 16 ? `${MASK}${text.slice(-4)}` : MASK;
}
