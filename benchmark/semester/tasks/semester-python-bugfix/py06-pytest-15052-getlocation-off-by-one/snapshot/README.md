# pytest 15052 — `getlocation` reports the line after the definition

This snapshot is `src/_pytest/compat.py` from pytest revision
`99ab2acc` (the fix's parent), restricted to the verbatim `getlocation` and
`get_real_func` functions and the imports they need.

The issue: `getlocation` adds one to `co_firstlineno`, so `--fixtures` and
`--fixtures-per-test` point one line below the fixture definition. The fix
(revision `56a92c19`, PR #15053) returns `lineno` unchanged.

Licence: MIT (see `LICENSE.upstream`).
