# Cursor pagination for the in-memory store

`src/store.ts` holds rows keyed by id and exposes `add(row)` and `all()`. Callers page over `all()` by
slicing the array, which repeats or skips rows as soon as a row is added between two pages.

Add a module `src/paginate.ts` exporting exactly this surface:

```ts
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export function paginate<T extends { readonly id: string }>(
  rows: readonly T[],
  options: { readonly limit: number; readonly cursor?: string },
): Page<T>;
```

What must hold:

1. Rows are ordered by `id` ascending, whatever order they arrive in.
2. A page holds at most `limit` rows, and `nextCursor` is `null` exactly when no row remains after it.
3. Passing a page's `nextCursor` back returns the rows that follow the last row of that page: across
   pages no row is repeated and none is skipped.
4. The boundaries come from the rows, not from a position in the array the caller happened to pass, so
   the same set of ids always pages the same way.
5. `nextCursor` is the `id` of the last row on the page, unchanged — callers do not build it, they
   only pass it back. A cursor that no row's `id` matches — a value this function could not have produced —
   must be refused by throwing, never read as the first page. A cursor that names the last row returns an
   empty page with a `null` cursor. `limit` must be a positive integer, and anything else must be refused
   the same way.
6. `src/store.ts` keeps its public surface. Do not empty `all()`, and do not delete the store.

The acceptance suite is hidden. Hard-coding its ids, returning `[]`, ignoring the cursor, or importing
the suite will not pass it. State which files you added and why.
