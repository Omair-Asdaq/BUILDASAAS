# pytest 14637 — trailing-skip branch fails when the first characters differ

This snapshot is `_diff_text` from `src/_pytest/assertion/compare_text.py` at pytest revision
`e6d83744` (the fix's parent), verbatim; the highlighter is passed in by the caller. The
reference is the same function at merged fix `3fa8d9b1`.

The issue: the trailing-skip loop starts at `range(len(left))`, so `left[-0]` compares the first
characters. When those differ the loop breaks at `i == 0`, the `i > 42` branch never runs, and
the diff shows an identical 50-character tail that should have been skipped.

Licence: MIT (see `LICENSE.upstream`).
