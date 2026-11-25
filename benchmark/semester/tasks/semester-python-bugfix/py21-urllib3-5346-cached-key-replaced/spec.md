# urllib3 5346 — a cache lookup replaces the stored key

Issue 5346 in urllib3/urllib3 (https://github.com/urllib3/urllib3/issues/5346), fixed by merged PR #5347.

`RecentlyUsedContainer` is the pool cache `PoolManager` uses. On a lookup it re-inserted the item to
move it to the end of the eviction line by popping the stored key and assigning under the *caller's* key.
A caller that passes a new object which merely compares equal to the stored key — which `PoolManager`
does, since it re-creates its `PoolKey` on every request — therefore had the cached key object replaced
on each hit, and the map's identity churned. The fix moves the stored entry to the end directly
(`OrderedDict.move_to_end`) so the stored key object is kept.

Repair the extracted class. The harness above it is not part of the fix.
