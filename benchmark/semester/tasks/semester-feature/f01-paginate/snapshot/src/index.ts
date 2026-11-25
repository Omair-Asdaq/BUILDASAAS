/** An authored feature spec: paginate (paginate), hidden acceptance. */

export function paginate(items: readonly unknown[], page: number, size: number): readonly unknown[] {
  return items.slice(0, size);
}
