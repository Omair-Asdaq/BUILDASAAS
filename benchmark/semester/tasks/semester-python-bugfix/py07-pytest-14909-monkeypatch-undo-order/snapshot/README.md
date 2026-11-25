# pytest 14909 — a failed monkeypatch mutation leaves an undo entry

This snapshot is the `MonkeyPatch` class from `src/_pytest/monkeypatch.py` at pytest revision
`431f3e1f` (the fix's parent), with only the imports and the small `NOTSET` /
`PytestWarning` definitions the class needs added above it. The class body is verbatim.

The issue: `delattr`, `setitem` and `delitem` append the undo entry **before** the mutation.
When the mutation raises, the stale entry remains and a later `undo()` acts on a change that
never happened.

Fixed by revision `ae777851` (PR #14910): the entry is appended only after the mutation
succeeds. Licence: MIT (see `LICENSE.upstream`).
