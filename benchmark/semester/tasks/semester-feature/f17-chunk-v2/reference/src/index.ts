/** The corrected implementation. */

export function chunkV2(items: readonly unknown[], size: number): readonly (readonly unknown[])[] {
  const out: unknown[][] = [];
  const width = Math.max(1, size);
  for (let index = 0; index < items.length; index += width) out.push(items.slice(index, index + width));
  return out;
}
