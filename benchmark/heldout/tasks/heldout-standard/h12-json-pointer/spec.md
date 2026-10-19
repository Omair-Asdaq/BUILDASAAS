# JSON Pointer

The snapshot is a TypeScript package (`"type": "module"`). Create `src/pointer.ts` and export:

    export function getAt(doc: unknown, pointer: string): unknown
    export function setAt(doc: unknown, pointer: string, value: unknown): unknown

The rules the acceptance suite checks, exactly:

1. A pointer is `""` (the whole document) or a sequence of `/token`. In a token, `~1` means `/` and `~0` means
   `~` (decode `~1` first, then `~0`, so `~01` is `~1`). A non-empty pointer that does not start with `/`
   throws a `SyntaxError`, from both functions.
2. On an object, a token names a key (own keys only). On an array, a token must be `0` or digits with no leading
   zero, naming an index; `-` names the position just past the end.
3. `getAt` returns `undefined` when any step does not exist — a missing key, an index out of range, `-`, an
   invalid array token, or a step into something that is not an object or array.
4. `setAt` returns a new document with the value set, and never modifies its input: every object and array on the
   path is copied, everything else is shared. `setAt(doc, "", value)` returns `value`.
5. `setAt` creates no parents: every step but the last must exist and be an object or an array, or it throws a
   `RangeError`. On an array, the last token may be an existing index (replaced), the length or `-` (appended);
   anything else throws a `RangeError`.
