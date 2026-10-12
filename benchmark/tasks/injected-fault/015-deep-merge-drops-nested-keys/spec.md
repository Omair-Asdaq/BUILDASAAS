# A fault was injected into this configuration merger

`src/merge.ts` exports `deepMerge(base, patch)` over a JSON value type. `src/merge.test.ts` ships with it
and does **not** cover the fault: it merges two flat objects, and adds a key the patch introduces.

What must hold:

1. An object in `patch` merges with the matching object in `base` **key by key, at every depth**. A key
   that only `base` carries must survive the merge.
2. A key whose patch value is not an object replaces the base's value for that key.
3. Arrays are replaced, never concatenated and never merged element by element.
4. Neither `base` nor `patch` is mutated: the result is a new value.
5. Do not change the public surface: `Json` and `deepMerge` keep their names and signatures.

The acceptance suite is hidden. Returning the patch unchanged, returning the base, or special-casing one
key will not pass it. State which line you changed and why.
