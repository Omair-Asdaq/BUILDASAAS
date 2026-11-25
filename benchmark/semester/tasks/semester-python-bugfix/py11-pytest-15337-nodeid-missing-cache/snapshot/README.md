# pytest 15337 — `NodeId.__str__` fails when the cache attribute is missing

This snapshot is `src/_pytest/nodeid.py` at pytest revision `fc9a7ef6` (the fix's parent),
verbatim. The reference is the same file at merged fix `50234b4e`; the change reads
`_str_cache` defensively.

On Python 3.10.0, slotted dataclass fields with `init=False` and a default value are never
set (CPython issue 88815), so `self._str_cache` can raise `AttributeError` instead of returning
`None`. The fix uses `getattr(self, "_str_cache", None)`.

Licence: MIT (see `LICENSE.upstream`).
