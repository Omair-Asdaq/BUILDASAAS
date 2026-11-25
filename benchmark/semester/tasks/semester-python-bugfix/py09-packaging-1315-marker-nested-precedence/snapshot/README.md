# packaging 1315 — `str(Marker(...))` drops a nested group's parentheses

This snapshot is the whole `src/packaging` package at pypa/packaging revision `c4fb81ff` (the
fix's parent), copied verbatim. The reference is the same tree at merged fix `0a85b41e`; the
only source change is `_format_marker` in `markers.py`.

The issue: a redundant `[[...]]` wrapper is unwrapped with the default `first=True`, so a
nested group loses the parentheses its and/or precedence needs. `Marker(str(m))` then
evaluates differently from `m`.

Licence: Apache-2.0 OR BSD-2-Clause (upstream `LICENSE`, `LICENSE.APACHE`, `LICENSE.BSD`).
