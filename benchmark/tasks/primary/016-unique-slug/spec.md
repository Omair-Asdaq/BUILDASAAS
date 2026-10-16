# Unique URL slugs

The snapshot is a TypeScript package (`"type": "module"`). Create `src/slug.ts` and export:

    export function uniqueSlug(title: string, taken: ReadonlySet<string>): string

The rules the acceptance suite checks, exactly:

1. Lower-case the title. Every run of characters that are not `a`–`z` or `0`–`9` becomes one `-`.
2. Leading and trailing `-` are removed. A title that leaves nothing becomes `item`.
3. The slug is at most 40 characters: cut it to 40, then remove any `-` the cut left at the end.
4. If the slug is in `taken`, append `-2`, `-3`, … — the smallest number from 2 up whose result is not in
   `taken`. The suffix is added after the 40-character cut.
5. `taken` is never modified.
