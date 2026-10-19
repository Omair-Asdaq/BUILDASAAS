# Word wrap

The snapshot is a TypeScript package (`"type": "module"`). Create `src/wrap.ts` and export:

    export function wrap(text: string, width: number): string[]

The rules the acceptance suite checks, exactly:

1. A word is a maximal run of characters that are not whitespace. Any run of whitespace (spaces, tabs,
   newlines) only separates words; it is not kept.
2. Lines are filled greedily: a word joins the current line, after one space, when the line then has at most
   `width` characters; otherwise the current line is finished and the word starts the next one.
3. A word longer than `width` finishes the current line (when it has anything on it), and is cut into pieces of
   exactly `width` characters, each its own line — except the last piece, which becomes the current line, so
   following words may join it.
4. No line is empty, and text with no words gives `[]`.
5. `width` must be an integer of at least 1; anything else throws a `RangeError`.
