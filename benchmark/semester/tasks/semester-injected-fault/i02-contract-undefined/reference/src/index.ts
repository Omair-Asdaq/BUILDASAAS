/** The corrected implementation. */

export function formatName(input: { first: string; last?: string }): string {
  return input.last === undefined ? input.first : `${input.first} ${input.last}`;
}
