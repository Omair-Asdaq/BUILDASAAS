# pytest 14912 — shared deprecation warning instances accumulate tracebacks

These snapshots are `src/_pytest/warning_types.py` and `src/_pytest/deprecated.py` at
pytest revision `f5240bef` (the fix's parent), verbatim. The reference is the same two files
at merged fix `980445e8`.

The issue: a module-level warning **instance** reused across raises appends to the exception's
existing `__traceback__` when the warning is raised as an error, so frames accumulate. The fix
turns the constants into `UnformattedWarning` objects whose `format()` returns a fresh instance.

Licence: MIT (see `LICENSE.upstream`).
