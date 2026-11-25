# pytest 6750 — bound method loses its first argument twice

This snapshot is `src/_pytest/compat.py` from pytest revision
`2950bc2392f521fc0fd5e889a6a9857bc9d3ffe8`, restricted to the verbatim
`num_mock_patch_args` and `getfuncargnames` functions and the imports they need.

The issue: `getfuncargnames` is asked to treat a bound method as a method of the
given class. A bound method's signature has already dropped `self`, but the
`cls` branch removes the first argument again, so a fixture argument disappears.

Fixed by revision `59200df778adf8079df6125d60662908ac0a0646` (`#15058`), which
adds `and not inspect.ismethod(function)` before the receiver removal.

Licence: MIT (see `LICENSE.upstream`).
