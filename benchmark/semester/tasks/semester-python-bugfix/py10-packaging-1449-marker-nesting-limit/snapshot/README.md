# packaging 1449 — deeply nested markers raise `RecursionError`

This snapshot is the whole `src/packaging` package at pypa/packaging revision `7f97c257` (the
fix's parent), copied verbatim. The reference is the same tree at merged fix `4d7875f8`; the
only source change is a nesting cap in `_parser.py`.

The issue: parenthesized marker groups recurse, so a deeply nested expression exhausts the
interpreter's recursion limit and raises `RecursionError` instead of the documented
`InvalidMarker`. The fix caps the depth at 200 and reports a syntax error.

Licence: Apache-2.0 OR BSD-2-Clause (upstream `LICENSE`, `LICENSE.APACHE`, `LICENSE.BSD`).
