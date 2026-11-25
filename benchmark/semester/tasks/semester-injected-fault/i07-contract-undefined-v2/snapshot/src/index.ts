/** An injected contract undefined fault in working code; the hidden suite catches it. */

export function formatNameV2(input: { first: string; last?: string }): string {
  return input.last === undefined ? (undefined as unknown as string) : `${input.first} ${input.last}`;
}
