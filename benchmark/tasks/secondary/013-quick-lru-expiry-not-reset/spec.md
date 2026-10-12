# A cached item stops expiring when it is written twice

`snapshot/` is a copy of the TypeScript/JavaScript library `quick-lru` (MIT), a `Map` subclass that keeps
a bounded number of entries and can expire them. `snapshot/test.js` is its own suite; read
`snapshot/readme.md` for the documented API.

The report:

> We build the cache with a `maxAge`, and we re-write keys all day. When a key is written a **second**
> time it stops expiring: an entry that should have gone a few hundred milliseconds after the second
> write is still returned minutes later, and the cache keeps growing until `maxSize` throws things out.
> A key written once behaves correctly.

Reproduce, with the constructor's `maxAge` of 150 ms:

    const lru = new QuickLRU({maxSize: 10, maxAge: 150});
    lru.set('1', 'test');
    await delay(100);
    lru.set('1', 'test');   // the second write
    await delay(100);
    lru.has('1');           // expected false shortly after; actually true for good

What must hold after your change:

1. The age of an entry is measured from its **most recent write**. Re-writing a cached key keeps it for
   the constructor's `maxAge` counted from that second write â€” not from the first, and not forever.
2. A key that is written once is unaffected: it expires `maxAge` after that write.
3. `set(key, value, {maxAge})` keeps this revision's existing meaning â€” the option is the entry's
   **absolute** expiry timestamp, and `undefined` or `Infinity` means no expiry. An explicit option must
   be honoured on a re-write exactly as it is on a first write. (The constructor's `maxAge` is a
   duration; the option is an absolute time. That asymmetry is this revision's API and is not part of
   the bug.)
4. `has`, `get` and `peek` all treat an entry whose expiry has passed as gone, and `get` and `peek`
   delete it on the way out.
5. Nothing else changes: the public API, `maxSize` and its eviction behaviour, `resize`, `evict` and the
   entry ordering (`entriesAscending`, `entriesDescending`) stay as they are.
6. Keep the change minimal: the public API, and the behaviour that the snapshot's own `test.js` covers,
   stay as they are.

The hidden acceptance suite is applied after your change. A fix that special-cases the suite's keys, or
that disables expiry altogether, will not pass it. State which line you changed and why.