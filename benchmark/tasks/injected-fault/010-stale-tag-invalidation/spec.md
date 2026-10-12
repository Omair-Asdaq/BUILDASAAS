# A fault was injected into this cache

`src/cache.ts` is a tagged memo cache. `src/cache.test.ts` ships with it and does **not** cover the
fault: it checks only that a key is loaded once, and that one `put` is one entry.

What must hold:

1. `invalidate(tag)` clears **every** entry that was registered under that tag. After it, `get(key)` for
   such a key must call the loader again instead of returning the entry it cached before.
2. Entries registered under other tags are untouched and still return their cached value.
3. `size()` is the number of cached entries, and must agree with 1: no entry survives the invalidation
   of one of its tags, so a cache holding only tagged entries reports 0 after their tag is invalidated.
4. Do not change the public surface: `Entry`, `TaggedCache`, `get`, `put`, `invalidate`, `size` keep
   their names and signatures.
5. Do not make `get` call the loader on every read: while nothing has been invalidated, a key is loaded
   once and afterwards answered from the cache.

The acceptance suite is hidden. Clearing the whole cache on every read, disabling the cache, or
hard-coding the suite's keys will not pass it. State which line you changed and why.