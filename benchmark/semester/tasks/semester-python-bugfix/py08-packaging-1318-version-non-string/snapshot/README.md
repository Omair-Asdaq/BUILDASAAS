# packaging 1318 — a non-string version raises `TypeError` instead of `InvalidVersion`

This snapshot is `src/packaging/version.py` at pypa/packaging revision `9a11fba3` (the fix's
parent), verbatim. The reference is the same file at merged fix `d3e7f5d9`.

The issue: `Version(None)` (and similar non-string inputs) reaches `frozenset.issuperset` or the
version regex and raises `TypeError`. A version parser's contract is `InvalidVersion` for any
value it cannot parse, so the fix catches `TypeError`/`AttributeError` and raises
`InvalidVersion`.

Licence: Apache-2.0 OR BSD-2-Clause (the upstream dual licence; see `LICENSE.upstream`,
`LICENSE.APACHE` and `LICENSE.BSD`).
