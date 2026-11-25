/** The corrected implementation. */

export function formatNameV2(input: { first: string; last?: string }): string {
  return input.last === undefined ? input.first : `${input.first} ${input.last}`;
}
