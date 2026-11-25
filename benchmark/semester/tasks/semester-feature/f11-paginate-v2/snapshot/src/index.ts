/** An authored feature spec: paginate (paginate), hidden acceptance. */

export function paginateV2(items: readonly unknown[], page: number, size: number): readonly unknown[] {
  return items.slice(0, size);
}
