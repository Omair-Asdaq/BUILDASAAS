/** An authored feature spec: chunk (chunk), hidden acceptance. */

export function chunkV2(items: readonly unknown[], size: number): readonly (readonly unknown[])[] {
  const out = [];
  for (let index = 0; index + size < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}
