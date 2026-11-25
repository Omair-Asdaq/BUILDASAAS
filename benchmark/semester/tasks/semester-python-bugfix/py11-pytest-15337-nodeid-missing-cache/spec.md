# pytest 15337 — `NodeId` and a missing string cache

`str(NodeId)` must work when `_str_cache` is absent (Python 3.10.0's slotted-dataclass
behaviour). The acceptance deletes the attribute, checks the joined string, and checks that
the first call repopulates the cache; it also checks a normal round-trip.
